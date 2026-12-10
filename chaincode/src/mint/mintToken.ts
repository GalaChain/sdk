/*
 * Copyright (c) Gala Games Inc. All rights reserved.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
import {
  AllowanceType,
  AuthorizedOnBehalf,
  MintTokenDto,
  TokenAllowance,
  TokenClass,
  TokenClassKey,
  TokenClassKeyProperties,
  TokenInstance,
  TokenInstanceKey,
  TokenMintFulfillment,
  TokenMintStatus,
  UserAlias
} from "@gala-chain/api";
import { ChainCallDTO } from "@gala-chain/api";
import { BigNumber } from "bignumber.js";

import { checkAllowances, ensureQuantityCanBeMinted, fetchAllowances, useAllowances } from "../allowances";
import { fetchOrCreateBalance } from "../balances";
import { resolveActingUser } from "../services";
import { InvalidDecimalError } from "../token/TokenError";
import { GalaChainContext } from "../types/GalaChainContext";
import { ObjectNotFoundError, getObjectByKey, objectExists, putChainObject } from "../utils";
import {
  InsufficientMintAllowanceError,
  NftInstanceAlreadyExistsError,
  NftMaxMintError,
  UseAllowancesFailedError
} from "./MintError";
import { readMintSupply } from "./fetchMintSupply";
import { writeMintRequest } from "./writeMintRequest";

export interface MintTokenParams {
  tokenClassKey: TokenClassKey;
  owner: UserAlias;
  quantity: BigNumber;
  authorizedOnBehalf: AuthorizedOnBehalf | undefined;
  knownTotalSupply?: BigNumber | undefined;
  // When a caller has just granted the allowance to redeem, it can pass that grant here so this
  // mint spends exactly that allowance instead of fetching and possibly consuming an older one.
  applicableAllowances?: TokenAllowance[] | undefined;
}

export function parseMintTokenParams(plain: Record<string, unknown>): MintTokenParams {
  const tokenClassKey = ChainCallDTO.deserialize(
    TokenClassKey,
    plain.tokenClassKey as Record<string, unknown>
  );
  const quantity =
    plain.quantity instanceof BigNumber ? plain.quantity : new BigNumber(plain.quantity as string | number);
  const knownTotalSupply =
    plain.knownTotalSupply === undefined
      ? undefined
      : plain.knownTotalSupply instanceof BigNumber
        ? plain.knownTotalSupply
        : new BigNumber(plain.knownTotalSupply as string | number);

  return {
    tokenClassKey,
    owner: plain.owner as MintTokenParams["owner"],
    quantity,
    authorizedOnBehalf: plain.authorizedOnBehalf as MintTokenParams["authorizedOnBehalf"],
    knownTotalSupply
  };
}

// Two mints of the same token class sharing one context could otherwise read the same supply
// and reserve the same NFT instance numbers before either writes. Keep a per-context chain of
// pending mints per token class so same-class mints run one after another within a context.
const contextMintChains = new WeakMap<GalaChainContext, Map<string, Promise<unknown>>>();

function runSequentiallyPerTokenClass<T>(
  ctx: GalaChainContext,
  lockKey: string,
  fn: () => Promise<T>
): Promise<T> {
  let chains = contextMintChains.get(ctx);
  if (chains === undefined) {
    chains = new Map();
    contextMintChains.set(ctx, chains);
  }

  const previous = chains.get(lockKey) ?? Promise.resolve();
  const result = previous.then(fn, fn);

  // Keep the chain going even if a mint fails, without resurfacing that error to the next caller.
  chains.set(
    lockKey,
    result.then(
      () => undefined,
      () => undefined
    )
  );

  return result;
}

export async function mintToken(
  ctx: GalaChainContext,
  params: MintTokenParams
): Promise<Array<TokenInstanceKey>> {
  const lockKey = TokenClass.getCompositeKeyFromParts(
    TokenClass.INDEX_KEY,
    TokenClass.buildClassKeyList(params.tokenClassKey)
  );

  return runSequentiallyPerTokenClass(ctx, lockKey, () => mintTokenInternal(ctx, params));
}

async function mintTokenInternal(
  ctx: GalaChainContext,
  {
    tokenClassKey,
    owner,
    quantity,
    authorizedOnBehalf,
    knownTotalSupply,
    applicableAllowances
  }: MintTokenParams
): Promise<Array<TokenInstanceKey>> {
  const callingOnBehalf = await resolveActingUser(ctx, authorizedOnBehalf);

  // This will throw an error if it can't be found
  const tokenClass = await getObjectByKey(
    ctx,
    TokenClass,
    TokenClass.getCompositeKeyFromParts(TokenClass.INDEX_KEY, TokenClass.buildClassKeyList(tokenClassKey))
  );

  const decimalPlaces = quantity.decimalPlaces() ?? 0;
  const allowedDecimals = tokenClass.isNonFungible ? 0 : tokenClass.decimals;
  if (decimalPlaces > allowedDecimals) {
    throw new InvalidDecimalError(quantity, allowedDecimals);
  }

  // dto is valid, do chain code specific validation
  // Get allowances
  const fetchAllowancesData = {
    grantedTo: callingOnBehalf,
    collection: tokenClassKey.collection,
    category: tokenClassKey.category,
    type: tokenClassKey.type,
    additionalKey: tokenClassKey.additionalKey,
    instance: TokenInstance.FUNGIBLE_TOKEN_INSTANCE.toString(),
    allowanceType: AllowanceType.Mint
  };

  let applicableAllowanceResponse: TokenAllowance[] =
    applicableAllowances !== undefined
      ? await Promise.all(
          applicableAllowances.map((a) => getObjectByKey(ctx, TokenAllowance, a.getCompositeKey()))
        )
      : await fetchAllowances(ctx, fetchAllowancesData);

  // Filter allowances to only include those granted by current authorities
  applicableAllowanceResponse = applicableAllowanceResponse.filter((allowance) =>
    tokenClass.authorities.includes(allowance.grantedBy)
  );

  const dtoInstanceKey = ChainCallDTO.deserialize<TokenInstanceKey>(TokenInstanceKey, {
    ...tokenClassKey,
    instance: TokenInstance.FUNGIBLE_TOKEN_INSTANCE
  });

  // Check allowances
  const { total, remaining } = await checkAllowances(
    ctx,
    applicableAllowanceResponse,
    dtoInstanceKey,
    AllowanceType.Mint,
    callingOnBehalf
  );

  if (total.isLessThan(quantity)) {
    throw new InsufficientMintAllowanceError(callingOnBehalf, total, quantity, dtoInstanceKey, owner);
  }

  // Start from the larger of the class total and the request records, then add this mint.
  tokenClass.totalSupply = await readMintSupply(ctx, tokenClass);

  // Keep the request checkpoint on the same reconciled baseline. Recording only the request-only
  // total would leave a baseline below a class-leading supply for a migrated class.
  const reconciledSupplyBeforeMint = tokenClass.totalSupply;

  // check that mint is valid based on max supply, max capacity, etc.
  // Pass the known minted supply so the max capacity check reconciles the cumulative
  // issuance as a backstop, instead of comparing only this single mint quantity.
  ensureQuantityCanBeMinted(tokenClass, quantity, tokenClass.totalSupply);

  // if possible, spend allowances
  const allowancesUsed: boolean = await useAllowances(
    ctx,
    new BigNumber(quantity),
    remaining,
    AllowanceType.Mint
  );

  if (!allowancesUsed) {
    throw new UseAllowancesFailedError(quantity, dtoInstanceKey.toStringKey(), owner);
  }

  if (tokenClass.isNonFungible) {
    // For NFTs we have an upper limit
    if (quantity.isGreaterThan(MintTokenDto.MAX_NFT_MINT_SIZE)) {
      throw new NftMaxMintError(quantity);
    }

    /*
     * GalaChainTokenAllowances contain an instance property.
     * for fungible tokens, the instance property on the minted token is less important.
     * for NFTs, the Allowance instance should be the generic 0 instance value.
     * And the newly minted NFT token should be a unique, 1-indexed value.
     */

    const userBalance = await fetchOrCreateBalance(
      ctx,
      owner,
      await TokenClass.buildClassKeyObject(tokenClassKey)
    );

    const mintedNFTs: TokenInstance[] = [];

    // Max supply and max capacity are checking when giving allowances
    // so we are not checking it here when we are using allowances to
    // create new tokens
    for (let i = 0; i < quantity.toNumber(); i += 1) {
      // Update Token Class Total Supply
      tokenClass.totalSupply = tokenClass.totalSupply.plus(1);

      // Create Instance of token
      const nftInfo = new TokenInstance();
      nftInfo.owner = owner;
      nftInfo.collection = tokenClassKey.collection;
      nftInfo.category = tokenClassKey.category;
      nftInfo.type = tokenClassKey.type;
      nftInfo.additionalKey = tokenClassKey.additionalKey;
      nftInfo.instance = tokenClass.totalSupply;
      nftInfo.isNonFungible = true;

      mintedNFTs.push(nftInfo);

      // update balance
      userBalance.addInstance(nftInfo.instance);
    }

    // An existing instance with the same number would be overwritten. Fail instead.
    for (const nft of mintedNFTs) {
      if (await objectExists(ctx, nft.getCompositeKey())) {
        throw new NftInstanceAlreadyExistsError(TokenInstance.buildInstanceKeyList(nft).join("|"));
      }
    }

    // save instances
    await Promise.all(mintedNFTs.map((nft) => putChainObject(ctx, nft)));

    await putChainObject(ctx, userBalance);
    await putChainObject(ctx, tokenClass);

    const returnKeys: Array<TokenInstanceKey> = [];

    for (const nftInfo of mintedNFTs) {
      returnKeys.push(await TokenInstance.buildInstanceKeyObject(nftInfo));
    }

    await updateTotalSupply(ctx, {
      tokenClassKey,
      callingUser: callingOnBehalf,
      owner,
      quantity,
      knownTotalSupply: knownTotalSupply ?? reconciledSupplyBeforeMint
    });

    return returnKeys;
  } else {
    // Update the balance of the target user, or create it.
    const userBalance = await fetchOrCreateBalance(ctx, owner, tokenClassKey);

    userBalance.addQuantity(quantity);

    // Write the balance to the chain
    await putChainObject(ctx, userBalance);

    tokenClass.totalSupply = tokenClass.totalSupply.plus(quantity);

    await putChainObject(ctx, tokenClass);

    await updateTotalSupply(ctx, {
      tokenClassKey,
      callingUser: callingOnBehalf,
      owner,
      quantity,
      knownTotalSupply: knownTotalSupply ?? reconciledSupplyBeforeMint
    });

    return [dtoInstanceKey];
  }
}

export interface UpdateTokenSupplyParams {
  tokenClassKey: TokenClassKeyProperties;
  callingUser: UserAlias;
  owner: UserAlias;
  quantity: BigNumber;
  knownTotalSupply?: BigNumber | undefined;
}
// for backwards-compatibility with high throughput total supply data structures
export async function updateTotalSupply(
  ctx: GalaChainContext,
  { tokenClassKey, callingUser, owner, quantity, knownTotalSupply }: UpdateTokenSupplyParams
): Promise<void> {
  const mintRequest = await writeMintRequest(ctx, {
    tokenClassKey,
    callingUser,
    owner,
    quantity,
    knownTotalSupply
  });

  const mintFulfillmentEntry: TokenMintFulfillment = mintRequest.fulfill(quantity);

  // A second mint for the same owner in this transaction uses the same key. Add its quantity.
  const pending = await findMintFulfillment(ctx, mintFulfillmentEntry.getCompositeKey());

  if (pending !== undefined) {
    mintFulfillmentEntry.quantity = pending.quantity.plus(quantity);
    mintFulfillmentEntry.state = mintFulfillmentEntry.quantity.isLessThan(mintRequest.quantity)
      ? TokenMintStatus.PartiallyMinted
      : TokenMintStatus.Minted;
  }

  await putChainObject(ctx, mintFulfillmentEntry);
}

async function findMintFulfillment(
  ctx: GalaChainContext,
  key: string
): Promise<TokenMintFulfillment | undefined> {
  return getObjectByKey(ctx, TokenMintFulfillment, key).catch((e) => {
    if (e instanceof ObjectNotFoundError) {
      return undefined;
    }
    throw e;
  });
}

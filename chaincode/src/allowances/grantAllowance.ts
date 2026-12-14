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
  AllowanceKey,
  AllowanceType,
  ChainObject,
  ConflictError,
  GrantAllowanceDto,
  GrantAllowanceQuantity,
  TokenAllowance,
  TokenBalance,
  TokenClaim,
  TokenClass,
  TokenInstance,
  TokenInstanceKey,
  TokenInstanceQueryKey,
  TokenMintAllowance,
  TokenMintAllowanceRequest,
  TokenMintStatus,
  TokenNotInBalanceError,
  createValidChainObject,
  createValidRangedChainObject
} from "@gala-chain/api";
import { BigNumber } from "bignumber.js";
import { instanceToPlain } from "class-transformer";

import { fetchBalances } from "../balances";
import {
  ensureLatestMintAllowanceGrant,
  fetchMintAllowanceSupply,
  fetchMintAllowanceSupplyAtTxTime
} from "../mint/fetchMintAllowanceSupply";
import { readMintSupply } from "../mint/fetchMintSupply";
import { resolveUserAlias } from "../services";
import { fetchTokenInstance } from "../token";
import {
  InvalidDecimalError,
  NftInstanceAllowanceMismatchError,
  NotATokenAuthorityError
} from "../token/TokenError";
import { GalaChainContext } from "../types/GalaChainContext";
import {
  ObjectNotFoundError,
  getObjectByKey,
  getObjectsByPartialCompositeKey,
  getRangedObjectByKey,
  inverseEpoch,
  inverseTime,
  putChainObject,
  putRangedChainObject
} from "../utils";
import {
  BalanceNotFoundError,
  DuplicateAllowanceError,
  DuplicateUserError,
  GrantAllowanceFailedError,
  GrantAllowancePartialKeyExpansionLimitExceededError,
  InvalidTokenOwnerError,
  MintCapacityExceededError,
  TotalSupplyExceededError
} from "./AllowanceError";
import { isAllowanceExpired } from "./checkAllowances";
import { refreshAllowances } from "./refreshAllowances";

// this determines how many balances is enough to warrant optimization of allowance fetch
// const BALANCE_COUNT_THRESHOLD = 50;

async function grantAllowanceByPartialKey(
  ctx: GalaChainContext,
  tokenInstance: TokenInstanceQueryKey,
  allowanceType: AllowanceType,
  quantities: Array<GrantAllowanceQuantity>,
  uses: BigNumber,
  expires: number
): Promise<TokenAllowance[]> {
  const tokenBalances = await fetchBalances(ctx, {
    owner: await resolveUserAlias(ctx, ctx.callingUser),
    ...tokenInstance
  });

  const tokenAllowances: Array<TokenAllowance> = [];
  const failedAllowances: Array<{ message: string; payload: Record<string, unknown> }> = [];

  const fetchAllowanceOps: Promise<TokenAllowance[]>[] = [];

  // A partial key expands over every recipient, matching balance and NFT instance. Bound
  // the resulting pair count here, before any lookup or write work is scheduled for it.
  let expandedPairs = 0;

  for (const { user: grantedToUser } of quantities) {
    for (const balance of tokenBalances) {
      if (balance.containsAnyNftInstanceId()) {
        for (const balanceInstance of balance.getNftInstanceIds()) {
          expandedPairs++;
          if (expandedPairs > GrantAllowanceDto.MAX_AGGREGATE_EXPANSION) {
            throw new GrantAllowancePartialKeyExpansionLimitExceededError();
          }

          const allowanceQueryParamsForBalance = [
            grantedToUser,
            balance.collection,
            balance.category,
            balance.type,
            balance.additionalKey,
            balanceInstance.toFixed(),
            allowanceType.toString(),
            ctx.callingUser // grantedBy ChainKey#7
          ];

          fetchAllowanceOps.push(
            getObjectsByPartialCompositeKey(
              ctx,
              TokenAllowance.INDEX_KEY,
              allowanceQueryParamsForBalance,
              TokenAllowance
            )
          );
        }
      } else {
        expandedPairs++;
        if (expandedPairs > GrantAllowanceDto.MAX_AGGREGATE_EXPANSION) {
          throw new GrantAllowancePartialKeyExpansionLimitExceededError();
        }

        // no instanceIds on balance, assume fungible TokenClass
        const allowanceQueryParamsForBalance = [
          grantedToUser,
          balance.collection,
          balance.category,
          balance.type,
          balance.additionalKey,
          TokenInstance.FUNGIBLE_TOKEN_INSTANCE.toString(),
          allowanceType.toString(),
          ctx.callingUser // grantedBy ChainKey#7
        ];

        fetchAllowanceOps.push(
          getObjectsByPartialCompositeKey(
            ctx,
            TokenAllowance.INDEX_KEY,
            allowanceQueryParamsForBalance,
            TokenAllowance
          )
        );
      }
    }
  }

  // execute and aggregate fetch operations
  for (const op of fetchAllowanceOps) {
    await op
      .then((fetched) => {
        tokenAllowances.push(...fetched);
      })
      .catch((e) => {
        failedAllowances.push(e);
      });
  }

  // Only still-useable historical allowances count as existing coverage. An exhausted
  // row cannot be restored by changing its uses or expiry, so it must not suppress a
  // fresh grant, and refreshing expired or exhausted rows must not revive their
  // residual quantity. Recipient/instance pairs without a useable row get a fresh grant.
  const useableAllowances = tokenAllowances.filter((allowance) => allowanceIsUseable(ctx, allowance));

  //refresh existing allowances
  await refreshAllowances(
    ctx,
    useableAllowances.map((allowance) => {
      const allowKey = new AllowanceKey();
      allowKey.grantedTo = allowance.grantedTo;
      allowKey.collection = allowance.collection;
      allowKey.category = allowance.category;
      allowKey.type = allowance.type;
      allowKey.additionalKey = allowance.additionalKey;
      allowKey.instance = allowance.instance;
      allowKey.allowanceType = allowance.allowanceType;
      allowKey.grantedBy = allowance.grantedBy;
      allowKey.created = allowance.created;
      return {
        allowanceKey: allowKey,
        uses,
        expires
      };
    })
  );

  const grantAllowanceOps: Promise<TokenAllowance[]>[] = [];

  tokenBalances.forEach((tokenBalance) => {
    if (tokenBalance.containsAnyNftInstanceId()) {
      // construct a GrantAllowance call per instance / nft
      const allowanceInstanceKeys = tokenBalance.getNftInstanceIds().map((instanceId) => {
        const allowanceTokenInstanceKey = new TokenInstanceQueryKey();
        allowanceTokenInstanceKey.collection = tokenBalance.collection;
        allowanceTokenInstanceKey.category = tokenBalance.category;
        allowanceTokenInstanceKey.type = tokenBalance.type;
        allowanceTokenInstanceKey.additionalKey = tokenBalance.additionalKey;
        allowanceTokenInstanceKey.instance = instanceId;
        return allowanceTokenInstanceKey;
      });

      allowanceInstanceKeys.forEach((allowanceKey) => {
        const remaining = quantities.filter(
          (quantity) =>
            useableAllowances.findIndex(
              (allowance) =>
                allowance.grantedTo === quantity.user &&
                allowance.collection === allowanceKey.collection &&
                allowance.category === allowanceKey.category &&
                allowance.type === allowanceKey.type &&
                allowance.additionalKey === allowanceKey.additionalKey &&
                allowanceKey.instance &&
                allowance.instance.isEqualTo(allowanceKey.instance)
            ) < 0
        );
        if (remaining.length === 0) {
          return;
        }
        const params = {
          tokenInstance: allowanceKey,
          allowanceType,
          quantities: remaining,
          uses,
          expires
        };
        grantAllowanceOps.push(grantAllowance(ctx, params));
      });
    } else {
      // no-op; Partial Allowances don't support or really make sense for Fungible Tokens,
      // which are the primary case of empty instanceIds array.
      // it would be better to verify with the isNonFungible property.
      // However, this property is not present on the TokenBalance class, and looking up
      // every TokenClass for partial allowance grants would be a lot of reads which could
      // contribute to conflicts.
      ctx.logger.info(
        `Skipping GrantAllowanceByPartialKey for tokenBalance with no instanceIds. ` +
          `${JSON.stringify(tokenBalance)}`
      );
    }
  });

  const grantedAllowances: TokenAllowance[] = [];
  for (const op of grantAllowanceOps) {
    await op
      .then((granted) => {
        // throw new Error(`granted ${granted[0].getCompositeKey()}`)

        grantedAllowances.push(...granted);
      })
      .catch((e) => {
        failedAllowances.push(e);
      });
  }

  if (failedAllowances.length > 0) {
    throw new GrantAllowanceFailedError(failedAllowances);
  }

  return grantedAllowances;
}

/**
 * @description
 *
 * Calculate whether or not the requested quantity exceeds the maximum
 * capacity or supply for the given `TokenClass`.
 *
 * @param tokenClass
 * @param quantity
 * @param totalKnownMintAllowanceCount
 * @param totalKnownBurnsCount
 * @returns boolean
 */
export function ensureQuantityCanBeMinted(
  tokenClass: TokenClass,
  quantity: BigNumber,
  totalKnownMintAllowanceCount?: BigNumber,
  totalKnownBurnsCount?: BigNumber
): boolean {
  // maxSupply is a lifetime cap on gross minted supply: burns do not free room to mint more.
  // Grant and mint therefore run the same gross check of stored supply plus the new quantity
  // against maxSupply.
  // todo: remove if applicable when totalSupply is fully deprecated
  // temporary hotfix for supporting maxSupply in the legacy MintToken function
  if (
    tokenClass.totalSupply &&
    tokenClass.totalSupply.isGreaterThan("0") &&
    tokenClass.maxSupply.isGreaterThan(0) &&
    tokenClass.totalSupply.plus(quantity).isGreaterThan(tokenClass.maxSupply)
  ) {
    throw new TotalSupplyExceededError(tokenClass.getCompositeKey(), tokenClass.maxSupply, quantity);
  }

  // todo: totalMintAllowance not being accounted for here in original MintToken implementation.
  // Transitioning to the experimental (as of 2023-03) high-throughput-mint implementation is anticipated to resolve this.
  // currently, using the original MintToken implementation will always end up setting totalKnownMintAllowanceCount to zero,
  // leaving open the possibility of exceeding the maxSupply defined in a token class.
  if (!totalKnownMintAllowanceCount) {
    totalKnownMintAllowanceCount = new BigNumber("0");
  }

  // totalKnownBurnsCount is accepted for backward compatibility but no longer affects the cap,
  // because maxSupply is a lifetime cap on gross minted supply and burns do not free room.
  if (!totalKnownBurnsCount) {
    totalKnownBurnsCount = new BigNumber("0");
  }

  // If there is a maxCapacity, then total mint allowance cannot exceed that
  if (
    tokenClass.maxCapacity &&
    tokenClass.maxCapacity.isGreaterThan(new BigNumber(0)) &&
    totalKnownMintAllowanceCount.plus(quantity).isGreaterThan(tokenClass.maxCapacity)
  ) {
    throw new MintCapacityExceededError(tokenClass.getCompositeKey(), tokenClass.maxCapacity, quantity);
  }

  // If there is a maxSupply, then total mint allowance cannot exceed that
  if (
    tokenClass.maxSupply &&
    tokenClass.maxSupply.isGreaterThan(new BigNumber(0)) &&
    totalKnownMintAllowanceCount.plus(quantity).isGreaterThan(tokenClass.maxSupply)
  ) {
    throw new TotalSupplyExceededError(tokenClass.getCompositeKey(), tokenClass.maxSupply, quantity);
  }

  return true;
}

export interface GrantAllowanceParams {
  tokenInstance: TokenInstanceQueryKey;
  allowanceType: AllowanceType;
  quantities: Array<GrantAllowanceQuantity>;
  uses: BigNumber;
  expires: number;
}

async function putAllowancesOnChain(
  ctx: GalaChainContext,
  { allowanceType, quantities, uses, expires }: Omit<GrantAllowanceParams, "tokenInstance">,
  instanceKey: TokenInstanceKey,
  tokenClass: TokenClass
): Promise<TokenAllowance[]> {
  const returnArray: TokenAllowance[] = [];
  for (let index = 0; index < quantities.length; index++) {
    const decimalPlaces = quantities[index].quantity.decimalPlaces() ?? 0;
    if (decimalPlaces > tokenClass.decimals) {
      throw new InvalidDecimalError(quantities[index].quantity, tokenClass.decimals);
    }

    if (
      tokenClass.isNonFungible &&
      allowanceType !== AllowanceType.Mint &&
      !quantities[index].quantity.isEqualTo(1)
    ) {
      throw new Error(
        `Quantity for non-fungible token allowance must be 1 (got ${quantities[index].quantity.toFixed()})`
      );
    }

    const grantedTo = quantities[index].user;

    const newAllowance = await createValidChainObject(TokenAllowance, {
      collection: instanceKey.collection,
      category: instanceKey.category,
      type: instanceKey.type,
      additionalKey: instanceKey.additionalKey,
      instance: instanceKey.instance,
      quantity: quantities[index].quantity,
      uses,
      expires,
      allowanceType: allowanceType,
      grantedBy: ctx.callingUser,
      created: ctx.txUnixTime,
      grantedTo
    });

    if (quantities[index].quantity.isFinite()) {
      newAllowance.quantitySpent = new BigNumber(0);
    }

    // Keep a use counter whenever either the quantity or the use count is finite, so each
    // consumption is recorded and a finite use count is enforced even when the quantity is unlimited.
    if (quantities[index].quantity.isFinite() || uses.isFinite()) {
      newAllowance.usesSpent = new BigNumber(0);
    }

    if (allowanceType !== AllowanceType.Mint) {
      // Validate instance
      await newAllowance.validateOrReject();
    }

    if (allowanceType === AllowanceType.Lock) {
      await preventDuplicateAllowance(ctx, newAllowance);
    }

    // Allowances granted in one transaction share the same created time, so a repeated grant lands
    // on the same key. A still-useable allowance there is rejected; an exhausted or expired one is
    // merged into instead of overwritten, so earlier claim records at that key are kept.
    const allowanceToPut = await resolveAllowanceOverwrite(ctx, newAllowance);

    await putChainObject(ctx, allowanceToPut);
    // todo: this code appears to be writing an un-modified tokenClass on every mint allowance grant...?
    // I don't see code that increments the totalSupply, totalMintAllowanceSupply, etc.
    // can it just be removed as we migrate to TokenMintAllowanceRequest for knownMintAllowanceRequest totals?
    // if (allowanceType === AllowanceType.Mint) {
    //   await putChainObject(ctx, tokenClass);
    // }
    returnArray.push(allowanceToPut);
  }

  return returnArray;
}

// todo: when grantAllowance is deprecated for Mints, move this function to ../mint module
export async function putMintAllowanceRequestsOnChain(
  ctx: GalaChainContext,
  { quantities, uses, expires }: Omit<GrantAllowanceParams, "tokenInstance">,
  tokenClass: TokenClass,
  knownMintAllowanceSupply: BigNumber
) {
  const mintAllowanceQtyEntries: TokenMintAllowanceRequest[] = [];

  const epochKey = inverseEpoch(ctx, 0);
  const timeKey = inverseTime(ctx, 0);

  for (let index = 0; index < quantities.length; index++) {
    const decimalPlaces = quantities[index].quantity.decimalPlaces() ?? 0;
    if (decimalPlaces > tokenClass.decimals) {
      throw new InvalidDecimalError(quantities[index].quantity, tokenClass.decimals);
    }

    const grantedTo = quantities[index].user;

    // Invariant: every request written here for the same class in one transaction records the
    // same reconciled baseline, computed once before this loop. Supply reconstruction relies on
    // grants that share a created time carrying one baseline, so do not recompute it per grant.
    // Ledger entry for new mint allowance qty
    const mintAllowanceEntry = await createValidRangedChainObject(TokenMintAllowanceRequest, {
      id: "-", // hack to avoid compilation error
      collection: tokenClass.collection,
      category: tokenClass.category,
      type: tokenClass.type,
      additionalKey: tokenClass.additionalKey,
      timeKey: timeKey,
      totalKnownMintAllowancesCount: knownMintAllowanceSupply,
      grantedBy: ctx.callingUser,
      grantedTo: grantedTo,
      created: ctx.txUnixTime,
      quantity: quantities[index].quantity,
      uses: uses,
      expires: expires,
      state: TokenMintStatus.Unknown,
      epoch: epochKey
    });

    mintAllowanceEntry.id = mintAllowanceEntry.requestId();

    // Grants from the same issuer to the same user in one transaction share this key.
    // Add the quantity to the record already written, so the allowance supply counts every grant.
    const pending = await getRangedObjectByKey(
      ctx,
      TokenMintAllowanceRequest,
      mintAllowanceEntry.getRangedKey()
    ).catch((e) => {
      if (e instanceof ObjectNotFoundError) {
        return undefined;
      }
      throw e;
    });

    if (pending !== undefined) {
      pending.quantity = pending.quantity.plus(mintAllowanceEntry.quantity);
      await putRangedChainObject(ctx, pending);
      mintAllowanceQtyEntries.push(pending);
      continue;
    }

    await putRangedChainObject(ctx, mintAllowanceEntry);

    mintAllowanceQtyEntries.push(mintAllowanceEntry);
  }

  return mintAllowanceQtyEntries;
}

export interface PutMintAllowancesOnChainParams {
  mintAllowanceRequests: Array<TokenMintAllowanceRequest>;
}
// todo: when grantAllowance is deprecated for Mints, move this function to ../mint module
export async function putMintAllowancesOnChain(
  ctx: GalaChainContext,
  { mintAllowanceRequests }: PutMintAllowancesOnChainParams,
  tokenClass: TokenClass,
  knownMintAllowanceSupply: BigNumber
) {
  const mintAllowanceEntries: TokenMintAllowance[] = [];

  for (const mintAllowanceRequest of mintAllowanceRequests) {
    const decimalPlaces = mintAllowanceRequest.quantity.decimalPlaces() ?? 0;
    if (decimalPlaces > tokenClass.decimals) {
      throw new InvalidDecimalError(mintAllowanceRequest.quantity, tokenClass.decimals);
    }

    const grantedTo = mintAllowanceRequest.grantedTo;

    // Ledger entry for new mint allowance chain object for tracking quantity
    const mintAllowanceEntry = await createValidChainObject(TokenMintAllowance, {
      collection: tokenClass.collection,
      category: tokenClass.category,
      type: tokenClass.type,
      additionalKey: tokenClass.additionalKey,
      totalKnownMintAllowancesAtRequest: knownMintAllowanceSupply,
      grantedBy: ctx.callingUser,
      grantedTo: grantedTo,
      created: ctx.txUnixTime,
      quantity: mintAllowanceRequest.quantity,
      reqId: mintAllowanceRequest.requestId()
    });

    await putChainObject(ctx, mintAllowanceEntry);

    mintAllowanceEntries.push(mintAllowanceEntry);
  }

  return mintAllowanceEntries;
}

/**
 * @description
 *
 * Grant one or more allowances to one or more users with the specified quantities, uses,
 * and expiration timestamp. `TokenAllowance` entries granted on-chain will
 * always set the `grantedBy` field to the calling user.
 *
 * Supports open-ended token instance query (refer to: `TokenInstanceQueryKey`).
 *
 * Ensure that the user identities specified in the quantities array are unique.
 *
 * @param ctx
 * @param GrantAllowanceParams
 * @returns Promise<TokenAllowance[]>
 */
export async function grantAllowance(
  ctx: GalaChainContext,
  {
    tokenInstance: tokenInstanceQueryKey,
    allowanceType,
    quantities: quantityRefs,
    uses,
    expires
  }: GrantAllowanceParams
): Promise<TokenAllowance[]> {
  // This can be batched by passing multiple people

  // Resolve each recipient to its canonical alias so the stored allowance, its
  // lookups and later spending paths all use the same key, instead of a literal
  // reference that those paths never reach.
  const quantities: GrantAllowanceQuantity[] = [];
  for (const quantity of quantityRefs) {
    quantities.push(
      Object.assign(new GrantAllowanceQuantity(), quantity, {
        user: await resolveUserAlias(ctx, quantity.user)
      })
    );
  }

  if (new Set(quantities.map((i) => i.user)).size !== quantities.length) {
    throw new DuplicateUserError(quantities.map((q) => q.user));
  }

  if (!tokenInstanceQueryKey.isCompleteKey()) {
    return grantAllowanceByPartialKey(ctx, tokenInstanceQueryKey, allowanceType, quantities, uses, expires);
  }

  const instanceKey = tokenInstanceQueryKey.toCompleteKey();

  // This will throw an error if it can't be found
  const keyList = TokenClass.buildClassKeyList(instanceKey);

  const compositeKey = ChainObject.getCompositeKeyFromParts(TokenClass.INDEX_KEY, keyList);
  const tokenClass: TokenClass = await getObjectByKey(ctx, TokenClass, compositeKey);
  const totalQuantity = quantities.reduce((a, b) => a.plus(b.quantity), new BigNumber(0));

  // If the action is to give mint allowance then only the token authorities can do that.
  // Otherwise, use normal permission checks
  if (allowanceType === AllowanceType.Mint) {
    // Check if the caller is an authority on the token
    if (!tokenClass.authorities.includes(ctx.callingUser)) {
      throw new NotATokenAuthorityError(
        ctx.callingUser,
        tokenClass.getCompositeKey(),
        tokenClass.authorities
      );
    }

    // Mint allowances are always redeemed at the fungible instance, for both fungible and
    // non-fungible classes: the actual NFT instance is not known until mint time. Reject any
    // other instance instead of granting into a namespace redemption will never query.
    if (!instanceKey.instance.isEqualTo(TokenInstance.FUNGIBLE_TOKEN_INSTANCE)) {
      throw new NftInstanceAllowanceMismatchError(instanceKey.instance, AllowanceType.Mint);
    }

    // fetch known amounts
    // legacy grantAllowance does not account for high throughput concurrency.
    // a value of 1 here is the smallest value we can use that will offset enough to let us write a
    // TokenMintRequest while reading prior requests to get the current known supply.
    // we expect MVCC conflicts in this case when multiple legacy grant mint allowance requests happen in the same block
    // only one will win, and be correct, subsequent requests in the same block would miss the others and potentially oversupply the token
    // using the legacy grantAllowance for mints and patching in an accurate supply counter can't work, supporting this method has the above tradeoff
    await ensureLatestMintAllowanceGrant(ctx, tokenClass);
    const knownMintAllowanceSupply = await fetchMintAllowanceSupply(ctx, tokenClass, 1);

    // The read above stops before this transaction's time, so it misses grants created at the same
    // time: ones committed by another transaction with the same timestamp, and ones written earlier
    // in this transaction (for example by a previous operation of a batch). Count those for the
    // capacity check, so several grants admitted together cannot promise more than the cap.
    // The baseline stored on the new grant rows stays knownMintAllowanceSupply, which every grant
    // written for this class in this transaction shares.
    const grantedAtTxTime = await fetchMintAllowanceSupplyAtTxTime(ctx, tokenClass);

    // The reconstruction only counts grants recorded since the first request row, so add the
    // historical baseline seeded on the class at creation before checking cumulative capacity,
    // otherwise a positive seeded total is ignored and later grants can exceed it.
    const totalKnownMintAllowanceSupply = tokenClass.totalMintAllowance
      .plus(knownMintAllowanceSupply)
      .plus(grantedAtTxTime);

    // The minted-supply check below reads tokenClass.totalSupply directly. Reconcile it with the
    // mint-request history first, using the same baseline redemption uses, so a grant is not
    // admitted against a stale lower total that redemption would later reject.
    tokenClass.totalSupply = await readMintSupply(ctx, tokenClass);

    ensureQuantityCanBeMinted(tokenClass, totalQuantity, totalKnownMintAllowanceSupply);

    const tokenAllowances = await putAllowancesOnChain(
      ctx,
      { allowanceType, quantities, uses, expires },
      instanceKey,
      tokenClass
    );

    const mintAllowanceRequests = await putMintAllowanceRequestsOnChain(
      ctx,
      { allowanceType, quantities, uses, expires },
      tokenClass,
      knownMintAllowanceSupply
    );

    await putMintAllowancesOnChain(ctx, { mintAllowanceRequests }, tokenClass, knownMintAllowanceSupply);

    return tokenAllowances;
  } /* Non-Mint Allowances */ else {
    const tokenInstance = await fetchTokenInstance(ctx, instanceKey);

    if (
      tokenInstance.isNonFungible &&
      tokenInstance.instance.isEqualTo(TokenInstance.FUNGIBLE_TOKEN_INSTANCE)
    ) {
      throw new NftInstanceAllowanceMismatchError(tokenInstance.instance, allowanceType);
    }

    // Check that the caller owns the token that they are granting an allowance for:
    if (tokenInstance.isNonFungible) {
      // if the token is non-fungible, then we can check owner on tokenInstance
      if (tokenInstance.owner !== ctx.callingUser) {
        throw new InvalidTokenOwnerError(
          ctx.callingUser,
          instanceKey.toStringKey(),
          AllowanceType[allowanceType],
          tokenInstance.owner
        );
      }

      // verify if the token exists in the balance
      const [balance]: (TokenBalance | undefined)[] = await fetchBalances(ctx, {
        ...instanceKey,
        owner: tokenInstance.owner
      });
      const currentInstances = balance?.getNftInstanceIds() ?? [];
      if (!currentInstances.some((i) => i.eq(instanceKey.instance))) {
        throw new TokenNotInBalanceError(tokenInstance.owner, instanceKey, instanceKey.instance);
      }
    }

    return putAllowancesOnChain(ctx, { allowanceType, quantities, uses, expires }, instanceKey, tokenClass);
  }
}

// Claims are keyed by the allowance identity and a sequence that restarts with a new allowance
// row. If an allowance was deleted and is granted again under the same identity (same created
// time), its new claims would overwrite the old ones, so refuse that grant instead.
async function ensureNoClaimHistory(ctx: GalaChainContext, tokenAllowance: TokenAllowance): Promise<void> {
  const claimIdentity = [
    tokenAllowance.grantedTo,
    tokenAllowance.collection,
    tokenAllowance.category,
    tokenAllowance.type,
    tokenAllowance.additionalKey,
    tokenAllowance.instance.toFixed(),
    tokenAllowance.allowanceType.toString(),
    tokenAllowance.grantedBy,
    tokenAllowance.created.toString()
  ];

  for await (const kv of ctx.stub.getCachedStateByPartialCompositeKey(TokenClaim.INDEX_KEY, claimIdentity)) {
    if (kv.value && kv.value.length > 0) {
      throw new ConflictError(
        `Allowance ${tokenAllowance.getCompositeKey()} was used before under the same identity and ` +
          `its claim history is kept. Grant it again in a later transaction.`
      );
    }
  }
}

async function resolveAllowanceOverwrite(
  ctx: GalaChainContext,
  tokenAllowance: TokenAllowance
): Promise<TokenAllowance> {
  const key = tokenAllowance.getCompositeKey();
  const existing = await getObjectByKey(ctx, TokenAllowance, key).catch((e) => {
    if (e instanceof ObjectNotFoundError) {
      return undefined;
    }
    throw e;
  });

  if (existing === undefined) {
    await ensureNoClaimHistory(ctx, tokenAllowance);
    return tokenAllowance;
  }

  if (allowanceIsUseable(ctx, existing)) {
    throw new DuplicateAllowanceError(key, instanceToPlain(tokenAllowance));
  }

  // The existing allowance at this key is exhausted or expired. Merge the new grant into it,
  // like mint allowance requests merge, instead of replacing it, and adopt the new expiry.
  // The existing allowance counts as exhausted once either its uses or its quantity run out,
  // so its unspent remainder must not be restored by the merge. Build the merged totals on top
  // of the spent counters rather than the old totals: quantity = quantitySpent + new quantity
  // and uses = usesSpent + new uses, so only the new grant is available. Keeping quantitySpent
  // and usesSpent also means the next claim continues at usesSpent + 1 and does not reuse an
  // earlier TokenClaim key recorded under this same allowance key.
  const quantitySpent = existing.quantitySpent ?? new BigNumber(0);
  const usesSpent = existing.usesSpent ?? new BigNumber(0);
  existing.quantity = quantitySpent.plus(tokenAllowance.quantity);
  existing.uses = usesSpent.plus(tokenAllowance.uses);
  existing.expires = tokenAllowance.expires;

  return existing;
}

export async function preventDuplicateAllowance(
  ctx: GalaChainContext,
  tokenAllowance: TokenAllowance
): Promise<void> {
  const chainKeys = [
    tokenAllowance.grantedTo,
    tokenAllowance.collection,
    tokenAllowance.category,
    tokenAllowance.type,
    tokenAllowance.additionalKey,
    tokenAllowance.instance.toFixed(),
    tokenAllowance.allowanceType.toString(),
    tokenAllowance.grantedBy
  ];

  const results = await getObjectsByPartialCompositeKey(
    ctx,
    TokenAllowance.INDEX_KEY,
    chainKeys,
    TokenAllowance
  );

  for (const existingAllowance of results) {
    if (allowanceIsUseable(ctx, existingAllowance)) {
      const payload = instanceToPlain(tokenAllowance);

      throw new DuplicateAllowanceError(chainKeys.join(ChainObject.ID_SPLIT_CHAR), payload);
    }
  }
}

export function allowanceIsUseable(ctx: GalaChainContext, tokenAllowance: TokenAllowance): boolean {
  if (isAllowanceExpired(ctx, tokenAllowance)) {
    return false;
  }

  if (!tokenAllowance.uses.isGreaterThan(0)) {
    return false;
  }

  if (tokenAllowance.usesSpent === undefined && tokenAllowance.quantitySpent === undefined) {
    return true;
  }

  if (
    tokenAllowance.usesSpent?.isGreaterThanOrEqualTo(tokenAllowance.uses) ||
    tokenAllowance.quantitySpent?.isGreaterThanOrEqualTo(tokenAllowance.quantity)
  ) {
    return false;
  }

  return true;
}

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
  BurnTokenQuantity,
  ChainError,
  ChainObject,
  ErrorCode,
  TokenAllowance,
  TokenBurn,
  TokenBurnCounter,
  TokenClass,
  TokenInstanceKey,
  UserAlias,
  ValidationFailedError,
  createValidChainObject,
  createValidRangedChainObject
} from "@gala-chain/api";
import { BigNumber } from "bignumber.js";
import { instanceToInstance, plainToInstance } from "class-transformer";

import { checkAllowances, fetchAllowances, useAllowances } from "../allowances";
import { fetchOrCreateBalance } from "../balances";
import { resolveActingUser } from "../services";
import { InvalidDecimalError, fetchTokenInstance } from "../token";
import { GalaChainContext } from "../types";
import {
  deleteChainObject,
  getObjectByKey,
  getRangedObjectByKey,
  inverseEpoch,
  inverseTime,
  putChainObject,
  putRangedChainObject
} from "../utils";
import { InsufficientBurnAllowanceError, UseAllowancesFailedError } from "./BurnError";
import { fetchKnownBurnCount } from "./fetchBurns";

export interface BurnsTokensParams {
  owner: UserAlias;
  toBurn: BurnTokenQuantity[];
  /**
   * @deprecated since 2.3.2. It is recommended to use `authorizedOnBehalf` instead.
   */
  preValidated?: boolean;
  authorizedOnBehalf?: AuthorizedOnBehalf;
}

/**
 * @description
 *
 * Burn a quantity of tokens described by one or more `TokenInstanceKey`s
 * belonging to a single owner.
 *
 * @remarks
 *
 * The optional `preValidated?` boolean is intended for use internally by
 * other chaincode contract methods that have already validated
 * identities, allowances, and authorization to burn.
 *
 * For example, a
 * burning bridge may need to burn tokens while executing `bridgeTokenOut`
 * actions.
 *
 * @param ctx
 * @param param1
 * @returns
 */
export async function burnTokens(
  ctx: GalaChainContext,
  {
    owner,
    toBurn,
    // NOTE: flag used so burnAndMint and bridgeTokenOut can bypass allowance check.
    // This suggests we might want to refactor burnAndMint, but this was outside the scope of burn allowances
    preValidated,
    authorizedOnBehalf
  }: BurnsTokensParams
): Promise<TokenBurn[]> {
  const callingOnBehalf = await resolveActingUser(ctx, authorizedOnBehalf);

  const burnResponses: Array<TokenBurn> = [];

  // Reconstruction of a class's known burn count relies on every counter written for that class
  // in one transaction recording one shared baseline. Compute each class baseline once here and
  // reuse it for every burn of that class, rather than recomputing it per counter.
  const knownBurnsCountByClass = new Map<string, BigNumber>();

  const burnQuantitiesSummedByInstance = aggregateBurnQuantities(toBurn);

  for (const tokenQuantity of burnQuantitiesSummedByInstance) {
    const tokenInstance = await fetchTokenInstance(ctx, tokenQuantity.tokenInstanceKey);

    // A zero fungible burn changes nothing, but its counter would join the class's burn
    // history at an unchanged baseline, growing what every later reconstruction must read.
    if (!tokenInstance.isNonFungible && tokenQuantity.quantity.isZero()) {
      continue;
    }

    const tokenInstanceClassKey = await TokenClass.buildClassKeyObject(tokenInstance);
    const tokenClass = await getObjectByKey(
      ctx,
      TokenClass,
      TokenClass.getCompositeKeyFromParts(
        TokenClass.INDEX_KEY,
        TokenClass.buildClassKeyList(tokenInstanceClassKey)
      )
    );

    let applicableAllowanceResponse: TokenAllowance[] = [];
    // if user is not the owner, check allowances:
    if (!preValidated && callingOnBehalf !== owner) {
      // Get allowances
      const fetchAllowancesData = {
        grantedTo: callingOnBehalf,
        collection: tokenInstanceClassKey.collection,
        category: tokenInstanceClassKey.category,
        type: tokenInstanceClassKey.type,
        additionalKey: tokenInstanceClassKey.additionalKey,
        instance: tokenInstance.instance.toFixed(),
        allowanceType: AllowanceType.Burn,
        grantedBy: owner
      };

      applicableAllowanceResponse = await fetchAllowances(ctx, fetchAllowancesData);

      // Check allowances
      const { total, remaining } = await checkAllowances(
        ctx,
        applicableAllowanceResponse,
        tokenQuantity.tokenInstanceKey,
        AllowanceType.Burn,
        callingOnBehalf
      );

      if (total.isLessThan(tokenQuantity.quantity)) {
        throw new InsufficientBurnAllowanceError(
          callingOnBehalf,
          total,
          tokenQuantity.quantity,
          tokenQuantity.tokenInstanceKey,
          owner
        );
      }

      // if possible, spend allowances
      const allowancesUsed: boolean = await useAllowances(
        ctx,
        new BigNumber(tokenQuantity.quantity),
        remaining,
        AllowanceType.Burn
      );

      if (!allowancesUsed) {
        throw new UseAllowancesFailedError(
          tokenQuantity.quantity,
          tokenQuantity.tokenInstanceKey.toStringKey(),
          owner
        );
      }
    }
    if (tokenInstance.isNonFungible && !tokenQuantity.quantity.isEqualTo(1)) {
      const quantity = tokenQuantity.quantity.toFixed();
      const tokenInstanceKey = TokenInstanceKey.nftKey(tokenInstance, tokenInstance.instance).toStringKey();
      const message = `NFT quantity of ${tokenInstanceKey} must equal 1, but got ${quantity}`;
      throw new ValidationFailedError(message, { tokenInstanceKey, quantity });
    }

    const decimalPlaces = tokenQuantity.quantity.decimalPlaces() ?? 0;
    if (decimalPlaces > tokenClass.decimals) {
      throw new InvalidDecimalError(tokenQuantity.quantity, tokenClass.decimals);
    }

    const userBalance = await fetchOrCreateBalance(ctx, owner, tokenInstanceClassKey);

    if (tokenInstance.isNonFungible) {
      userBalance.removeInstance(tokenInstance.instance, ctx.txUnixTime, "burn");
    } else {
      userBalance.subtractQuantity(tokenQuantity.quantity, ctx.txUnixTime, tokenClass.quantityLimit, "burn");
    }

    const newBurn = await incrementOrCreateTokenBurnForTx(
      ctx,
      owner,
      tokenQuantity.tokenInstanceKey,
      tokenQuantity.quantity
    );

    const burnCounterClassKey = ChainObject.getStringKeyFromParts([
      tokenInstanceClassKey.collection,
      tokenInstanceClassKey.category,
      tokenInstanceClassKey.type,
      tokenInstanceClassKey.additionalKey
    ]);

    let totalKnownBurnsCount = knownBurnsCountByClass.get(burnCounterClassKey);
    if (totalKnownBurnsCount === undefined) {
      totalKnownBurnsCount = await fetchKnownBurnCount(ctx, {
        collection: tokenInstanceClassKey.collection,
        category: tokenInstanceClassKey.category,
        type: tokenInstanceClassKey.type,
        additionalKey: tokenInstanceClassKey.additionalKey
      });
      knownBurnsCountByClass.set(burnCounterClassKey, totalKnownBurnsCount);
    }

    const newBurnCounter = await incrementOrCreateTokenBurnCounterForTx(
      ctx,
      owner,
      tokenQuantity.tokenInstanceKey,
      tokenQuantity.quantity,
      totalKnownBurnsCount
    );

    await putChainObject(ctx, userBalance);
    await putChainObject(ctx, newBurn);
    await putRangedChainObject(ctx, newBurnCounter);

    if (tokenInstance.isNonFungible) {
      // A burned NFT no longer has a balance entry; delete its instance record too, so
      // lookups stop reporting the pre-burn owner as if the instance were still held.
      await deleteChainObject(ctx, tokenInstance);
    }

    burnResponses.push(newBurn);
  }

  return burnResponses;
}

/**
 * @description
 *
 * Iterate through the provided array of `BurnTokenQuantity` objects, identifying any
 * duplicates by `tokenInstanceKey`. If more than one `BurnTokenQuantity` exist for a
 * given `tokenInstanceKey` combination, sum them together. The output array should have
 * at most one value per unique `tokenInstanceKey`.
 *
 * @param requests: BurnTokenQuantity[]
 * @returns BurnTokenQuantity[]
 */
function burnAggregationKey(
  collection: string,
  category: string,
  type: string,
  additionalKey: string,
  instance: string
): string {
  return [collection, category, type, additionalKey, instance]
    .map((part) => `${part.length}:${part}`)
    .join("|");
}

export function aggregateBurnQuantities(requests: BurnTokenQuantity[]): BurnTokenQuantity[] {
  const summedQuantities: BurnTokenQuantity[] = [];
  const hash = {};

  for (let i = 0; i < requests.length; i++) {
    const { collection, category, type, additionalKey, instance } = requests[i].tokenInstanceKey;

    const key = burnAggregationKey(collection, category, type, additionalKey, instance.toString());

    hash[key] = hash[key] ?? summedQuantities.length;

    const tokenIndex = hash[key];

    if (summedQuantities[tokenIndex] === undefined) {
      summedQuantities[tokenIndex] = instanceToInstance(requests[i]);
    } else {
      summedQuantities[tokenIndex].quantity = summedQuantities[tokenIndex].quantity.plus(
        requests[i].quantity
      );
    }
  }

  return summedQuantities;
}

/**
 * @description
 *
 * If the `TokenBurn` can be read, increment the quantity.
 * Otherwise, create a new `TokenBurn` with the quantity set to the provided value.
 *
 * @remarks
 * The ChainKey design of `TokenBurn` objects ensures uniqueness by
 * burnedBy, tokenInstanceKey properties, and a created timestamp.
 * Generally if a `TokenBurn` is read twice in the same transaction it means
 * two `burnQuantities` were provided to `burnTokens` for the same token instance,
 * or two separate functions burned the same token (e.g. a fee and a chaincode main method execution.)
 */
export async function incrementOrCreateTokenBurnForTx(
  ctx: GalaChainContext,
  burnedBy: UserAlias,
  { collection, category, type, additionalKey, instance }: TokenInstanceKey,
  quantity: BigNumber
): Promise<TokenBurn> {
  const instanceKey: TokenInstanceKey = plainToInstance(TokenInstanceKey, {
    collection,
    category,
    type,
    additionalKey,
    instance
  });

  const newBurn = await createValidChainObject(TokenBurn, {
    burnedBy,
    collection,
    category,
    type,
    additionalKey,
    instance,
    created: ctx.txUnixTime,
    quantity
  });

  const burnKey = newBurn.getCompositeKey();

  const response: TokenBurn | undefined = await getObjectByKey(ctx, TokenBurn, burnKey)
    .then((cachedBurn) => {
      cachedBurn.quantity = cachedBurn.quantity.plus(quantity);
      return cachedBurn;
    })
    .catch((e) => ChainError.recover(e, ErrorCode.NOT_FOUND, newBurn));

  return response;
}

/**
 * @description
 *
 * If the `TokenBurnCounter` can be read, increment the quantity.
 * Otherwise, create a new `TokenBurnCounter` with the quantity set to the provided value.
 *
 * @remarks
 * The ChainKey design of `TokenBurnCounter` ranged objects ensures uniqueness by
 * tokenInstanceKey properties, burnedBy, and a timeKey derived from the transaction timestamp.
 * Generally if a `TokenBurnCounter` is read twice in the same transaction it means
 * two `burnQuantities` were provided to `burnTokens` for the same token instance,
 * or two separate functions burned the same token (e.g. a fee and a chaincode main method execution.)
 *
 * The `totalKnownBurnsCount` baseline is computed once per class per transaction by the caller
 * and passed in, so every counter written for a class in one transaction records the same
 * baseline that supply reconstruction relies on.
 */
export async function incrementOrCreateTokenBurnCounterForTx(
  ctx: GalaChainContext,
  burnedBy: UserAlias,
  { collection, category, type, additionalKey, instance }: TokenInstanceKey,
  quantity: BigNumber,
  totalKnownBurnsCount: BigNumber
): Promise<TokenBurnCounter> {
  const referenceId = ChainObject.getStringKeyFromParts([
    burnedBy,
    collection,
    category,
    type,
    additionalKey,
    instance.toString(),
    `${ctx.txUnixTime}`
  ]);

  const timeKey: string = inverseTime(ctx, 0);
  const epoch: string = inverseEpoch(ctx, 0);

  const burnCounter = await createValidRangedChainObject(TokenBurnCounter, {
    collection,
    category,
    type,
    additionalKey,
    timeKey,
    burnedBy,
    instance,
    totalKnownBurnsCount,
    created: ctx.txUnixTime,
    quantity,
    referenceId,
    epoch
  });

  const burnCounterKey = burnCounter.getRangedKey();

  const response = await getRangedObjectByKey(ctx, TokenBurnCounter, burnCounterKey)
    .then((cachedBurnCounter) => {
      cachedBurnCounter.quantity = cachedBurnCounter.quantity.plus(quantity);
      return cachedBurnCounter;
    })
    .catch((e) => ChainError.recover(e, ErrorCode.NOT_FOUND, burnCounter));

  return response;
}

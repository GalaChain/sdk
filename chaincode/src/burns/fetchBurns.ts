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
  ChainObject,
  FetchBurnsDto,
  ForbiddenError,
  RangedChainObject,
  TokenBurn,
  TokenBurnCounter,
  ValidationFailedError
} from "@gala-chain/api";
import BigNumber from "bignumber.js";

import { resolveUserAlias } from "../services";
import { GalaChainContext } from "../types";
import {
  TOTAL_RESULTS_LIMIT,
  getObjectsByPartialCompositeKeyWithPagination,
  inverseKeyLength,
  inverseTime,
  lookbackTimeOffset,
  lookbackTxCount,
  takeUntilUndefined
} from "../utils";

export interface FetchBurnParams {
  collection?: string;
  category?: string;
  type?: string;
  additionalKey?: string;
  instance?: string;
  created?: number;
  burnedBy: string;
  limit?: number;
}

/**
 * @description
 *
 * Query `TokenBurn` entries from on-chain World State using the provided
 * filtering parameters.
 *
 * Results will be sorted by ascending creation date (oldest first).
 *
 * Reads at most `limit` entries, so a broad query never materializes the
 * entire matching history in a single call. If the query matches more than
 * `limit` entries, the call fails rather than silently returning a partial
 * page; narrow the query or raise `limit` (up to `FetchBurnsDto.MAX_LIMIT`).
 * The limit defaults to `FetchBurnsDto.DEFAULT_LIMIT`. Refer to the
 * `TokenBurn` class definition, and use `@ChainKeys` of
 * increasing specificity to limit queries.
 *
 * The `@ChainKeys` that make up the World State composite key are ordered,
 * and cannot be skipped when making partial composite key queries.
 * Be advised that broad queries can lead
 * to performance issues for large result sets.
 *
 * @param ctx
 * @param data
 * @returns
 */
export async function fetchBurns(ctx: GalaChainContext, data: FetchBurnParams): Promise<TokenBurn[]> {
  if (data.limit !== undefined && data.limit > FetchBurnsDto.MAX_LIMIT) {
    throw new ValidationFailedError(
      `${FetchBurnsDto.MAX_LIMIT} is the maximum number of results ` +
        `per page permitted by this contract method, received request for ${data.limit} results.`
    );
  }
  const pageLimit = data.limit ?? FetchBurnsDto.DEFAULT_LIMIT;

  // Resolve the owner reference the same way the burn writer does, so queries by
  // an equivalent reference form select the same history that was written.
  const burnedBy = await resolveUserAlias(ctx, data.burnedBy);

  const queryParams: string[] = takeUntilUndefined(
    burnedBy,
    data.collection,
    data.category,
    data.type,
    data.additionalKey,
    data.instance,
    data.created?.toString()
  );

  // Read one entry past the limit so we can detect that the query matches more
  // than permitted without materializing the entire history.
  const { results } = await getObjectsByPartialCompositeKeyWithPagination(
    ctx,
    TokenBurn.INDEX_KEY,
    queryParams,
    TokenBurn,
    undefined,
    pageLimit + 1
  );

  // Fail rather than silently returning only part of the matching history. The
  // caller must narrow the query or raise limit (up to the permitted maximum).
  if (results.length > pageLimit) {
    throw new ValidationFailedError(
      `The query matches more than ${pageLimit} burns. ` +
        `Narrow the query or raise limit (up to ${FetchBurnsDto.MAX_LIMIT}).`
    );
  }

  // Sort the items ascending by date
  results.sort((a: TokenBurn, b: TokenBurn): number => (a.created < b.created ? -1 : 1));

  return results;
}

export interface FetchBurnCounterParams {
  collection: string;
  category: string;
  type: string;
  additionalKey: string;
}

/**
 * @experimental
 *
 * @description
 *
 * Execute a `getStateByRange` query of `TokenBurnCounter` entries.
 *
 * The start key will be offset by the configured `lookbackTimeOffset`
 * (derived from the `blockTimeout`) environment variable, using an inverted
 * time stamp.
 *
 * New entries are expected to be composed with a simple key
 * generated based on the inversion of the current `ctx.txUnixTime`.
 *
 * The intent is to avoid reading new entries written in the same
 * block, by choosing a start key that begins a range which
 * will not include new writes.
 *
 * @remarks
 *
 * Unlike many other fetch queries, `fetchKnownBurnCount`
 * iterate over entries extended from the `RangedChainObject`.
 * `RangedChainObject` types do not support composite key queries.
 *
 * @param ctx
 * @param token
 * @returns
 */
export async function fetchKnownBurnCount(
  ctx: GalaChainContext,
  token: FetchBurnCounterParams
): Promise<BigNumber> {
  const startTimeOffset = inverseTime(ctx, lookbackTimeOffset);
  const keyLen = inverseKeyLength;

  const startKey = ChainObject.joinKeyParts([
    TokenBurnCounter.INDEX_KEY,
    token.collection,
    token.category,
    token.type,
    token.additionalKey,
    startTimeOffset,
    "".padStart(keyLen, "0")
  ]);

  const endKey = ChainObject.joinKeyParts([
    TokenBurnCounter.INDEX_KEY,
    token.collection,
    token.category,
    token.type,
    token.additionalKey,
    "".padStart(keyLen, "z"),
    "".padStart(keyLen, "z")
  ]);

  const iterator = ctx.stub.getStateByRange(startKey, endKey);

  let seekingFirstResult = true;
  let resultsCount = 0;
  const minResults = lookbackTxCount;

  const previousRequests: TokenBurnCounter[] = [];

  try {
    for await (const kv of iterator) {
      if (kv.value) {
        const stringResult = Buffer.from(kv.value).toString("utf8");
        const entry = RangedChainObject.deserialize(TokenBurnCounter, stringResult);

        // Inverted time keys read most recent first, so the last entry kept is the oldest.
        const oldest = previousRequests[previousRequests.length - 1];

        if (
          !seekingFirstResult &&
          resultsCount >= minResults &&
          oldest !== undefined &&
          entry.created < oldest.created &&
          entry.totalKnownBurnsCount.isLessThan(oldest.totalKnownBurnsCount)
        ) {
          break;
        }

        // Bound the total work, and fail rather than return a count built from part of the history.
        // The peer stops a range query at TOTAL_RESULTS_LIMIT rows, so running out of rows at that
        // count does not prove the history ended: keep at most one row fewer.
        if (previousRequests.length + 1 >= TOTAL_RESULTS_LIMIT) {
          throw new ForbiddenError(
            `Reached total results limit (${TOTAL_RESULTS_LIMIT}) while reconstructing the known burn count. ` +
              `Burn counters sharing one baseline are not keeping the history bounded for this token class.`,
            { tokenClass: [token.collection, token.category, token.type, token.additionalKey].join("|") }
          );
        }

        seekingFirstResult = false;

        resultsCount++;

        // Collect most recent first:
        //     a) no results yet - empty array, start with zero below.
        //     b) no recent results. continue back toward the beginning of the ledger until we find at least one.
        //     c) recent results. Get all results within two past block spans to cover any missing timestamp gaps from concurrent recent transactions.
        previousRequests.push(entry);
      }
    }
  } catch (e) {
    if (e instanceof ForbiddenError) {
      throw e;
    }
    throw new Error(`Failed to get iterator for getStateByRange with key: ${startKey}, ${iterator}, ${e}`);
  }

  // Counters committed in later blocks carry a higher baseline that already accounts for
  // every earlier counter's quantity. Take the maximum baseline across the window and add
  // only the quantities of counters that share it; lower-baseline counters are already
  // included in the higher baseline.
  let startingKnownBurnsCount: BigNumber = new BigNumber("0");

  if (previousRequests.length > 0) {
    startingKnownBurnsCount = previousRequests.reduce(
      (max, entry) => BigNumber.max(max, entry.totalKnownBurnsCount),
      previousRequests[0].totalKnownBurnsCount
    );
  }

  let updatedKnownBurnsCount: BigNumber = new BigNumber(startingKnownBurnsCount);

  for (const entry of previousRequests) {
    if (entry.totalKnownBurnsCount.isEqualTo(startingKnownBurnsCount)) {
      updatedKnownBurnsCount = updatedKnownBurnsCount.plus(entry.quantity);
    }
  }

  return updatedKnownBurnsCount;
}

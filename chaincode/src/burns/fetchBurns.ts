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
  ConflictError,
  FetchBurnsDto,
  RangedChainObject,
  TokenBurn,
  TokenBurnCounter,
  ValidationFailedError
} from "@gala-chain/api";
import BigNumber from "bignumber.js";

import { resolveUserAlias } from "../services";
import { GalaChainContext } from "../types";
import {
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

        // timeKey is a string padded with leading zeros. BigNumber will parse into an integer.
        // const entryTime = new BigNumber(entry.timeKey);

        // Entries are read most recent first. Once the minimum window is covered,
        // keep reading while the oldest retained entry shares a baseline with
        // still-older entries, which happens when a batch writes many counters
        // against the same pre-batch baseline. Stop only when an older entry
        // reports a strictly lower baseline, because at that boundary the oldest
        // retained entry's baseline already accounts for every older entry and no
        // quantity is dropped.
        if (
          !seekingFirstResult &&
          resultsCount >= minResults &&
          previousRequests.length > 0 &&
          entry.totalKnownBurnsCount.isLessThan(previousRequests[0].totalKnownBurnsCount)
        ) {
          break;
        }

        seekingFirstResult = false;

        resultsCount++;

        // inverted timeKeys read most recent first; using unshift sorts a new array as oldest first.
        // essentially, we rewind the tape and then play it forward.
        // covering the following possible scenarios:
        //     a) no results yet - empty array, start with zero below.
        //     b) no recent results. continue back toward the beginning of the ledger until we find at least one.
        //     c) recent results. Get all results within two past block spans to cover any missing timestamp gaps from concurrent recent transactions.
        previousRequests.unshift(entry);
      }
    }
  } catch (e) {
    throw new Error(`Failed to get iterator for getStateByRange with key: ${startKey}, ${iterator}, ${e}`);
  }

  // Invariant: counters written for one token class in a single transaction share the oldest
  // created time in this window and all record the same baseline (see burnTokens, which computes
  // the baseline once per class per transaction). Use that shared baseline once and add each
  // counter's quantity once below. If counters that share the oldest created time record different
  // baselines the stored data is inconsistent, so fail naming the class rather than taking
  // whichever counter happens to sort first by key.
  const oldestCreated: number | undefined =
    previousRequests.length > 0 ? previousRequests[0].created : undefined;

  const tiedCounters = previousRequests.filter((entry) => entry.created === oldestCreated);

  let startingKnownBurnsCount: BigNumber = new BigNumber("0");

  if (tiedCounters.length > 0) {
    const baseline = tiedCounters[0].totalKnownBurnsCount;

    const differingBaseline = tiedCounters.some((entry) => !entry.totalKnownBurnsCount.isEqualTo(baseline));

    if (differingBaseline) {
      const tokenClassKey = [token.collection, token.category, token.type, token.additionalKey].join("|");

      throw new ConflictError(
        `Burn counters sharing the oldest created time recorded different baselines ` +
          `for token class ${tokenClassKey}.`
      );
    }

    startingKnownBurnsCount = baseline;
  }

  let updatedKnownBurnsCount: BigNumber = new BigNumber(startingKnownBurnsCount);

  for (const entry of previousRequests) {
    updatedKnownBurnsCount = updatedKnownBurnsCount.plus(entry.quantity);
  }

  return updatedKnownBurnsCount;
}

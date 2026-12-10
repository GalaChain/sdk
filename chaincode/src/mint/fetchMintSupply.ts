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
  ForbiddenError,
  RangedChainObject,
  TokenClassKeyProperties,
  TokenMintRequest
} from "@gala-chain/api";
import BigNumber from "bignumber.js";

import { GalaChainContext } from "../types";
import {
  TOTAL_RESULTS_LIMIT,
  inverseKeyLength,
  inverseTime,
  lookbackTimeOffset,
  supplyLookbackWindowMs
} from "../utils";

export async function fetchMintSupply(
  ctx: GalaChainContext,
  tokenClass: TokenClassKeyProperties,
  offsetCurrentTimeMs?: number | undefined
): Promise<BigNumber> {
  // The block timeout times 2 is the default offset, rather than zero, because querying requests from
  // the current time could cause concurrent minting to fail with MVCC_READ_CONFLICTs.
  // Consumers must explicitly override this with a 0 value to read with no offset.
  const startTimeOffset: number = offsetCurrentTimeMs ?? lookbackTimeOffset;

  const startTimeKey: string = inverseTime(ctx, startTimeOffset);
  const keyLen = inverseKeyLength;

  const startKey = ChainObject.joinKeyParts([
    TokenMintRequest.INDEX_KEY,
    tokenClass.collection,
    tokenClass.category,
    tokenClass.type,
    tokenClass.additionalKey,
    startTimeKey,
    "".padStart(keyLen, "0")
  ]);

  const endKey = ChainObject.joinKeyParts([
    TokenMintRequest.INDEX_KEY,
    tokenClass.collection,
    tokenClass.category,
    tokenClass.type,
    tokenClass.additionalKey,
    "".padStart(keyLen, "z"),
    "".padStart(keyLen, "z")
  ]);

  const iterator = ctx.stub.getStateByRange(startKey, endKey);
  const previousRequests: TokenMintRequest[] = [];
  let newestCreated: number | undefined;
  let oldestCreated: number | undefined;

  try {
    for await (const kv of iterator) {
      if (kv.value) {
        const stringResult = Buffer.from(kv.value).toString("utf8");
        const entry = RangedChainObject.deserialize(TokenMintRequest, stringResult);

        // Keep every request within five seconds of the newest one. A request's baseline was read
        // lookbackTimeOffset before it was created, so also keep any older request created after the
        // oldest kept request's baseline cutoff. Stop at the first request its baseline already counts.
        if (newestCreated === undefined || oldestCreated === undefined) {
          newestCreated = entry.created;
        } else if (
          newestCreated - entry.created > supplyLookbackWindowMs &&
          oldestCreated - entry.created >= lookbackTimeOffset
        ) {
          break;
        }
        oldestCreated = entry.created;

        // Bound the total work this scan can do, and fail rather than silently truncate history.
        // The peer stops a range query at TOTAL_RESULTS_LIMIT rows, so running out of rows at that
        // count does not prove the history ended: keep at most one row fewer.
        if (previousRequests.length + 1 >= TOTAL_RESULTS_LIMIT) {
          throw new ForbiddenError(
            `Reached total results limit (${TOTAL_RESULTS_LIMIT}) while reconstructing mint supply. ` +
              `The known mints count baseline is not keeping the history bounded for this token class.`,
            { tokenClass }
          );
        }

        // inverted timeKeys read most recent first; append while scanning and reverse once below
        // so the array ends up oldest first. essentially, we rewind the tape and then play it forward.
        // covering the following possible scenarios:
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

  // The smallest baseline across the entire window is the most conservative starting point
  // — it represents the supply at the time the least-informed record was read. Every
  // record's quantity is an addition on top of that starting point.
  //
  // Using the smallest baseline at the oldest *timeKey* (the former approach) was vulnerable
  // to accepted backdated mints: a recently committed record with a high baseline that is
  // backdated to the oldest timeKey would inflate the starting point, double-counting the
  // quantities already included in that baseline. The global minimum is safe because no
  // record's baseline can exceed the supply that existed when it was read.
  let minBaseline = new BigNumber(0);

  if (previousRequests.length > 0) {
    minBaseline = previousRequests[0].totalKnownMintsCount;
    for (let i = 1; i < previousRequests.length; i++) {
      if (previousRequests[i].totalKnownMintsCount.isLessThan(minBaseline)) {
        minBaseline = previousRequests[i].totalKnownMintsCount;
      }
    }
  }

  let updatedKnownMintsCount = new BigNumber(minBaseline);

  for (const entry of previousRequests) {
    updatedKnownMintsCount = updatedKnownMintsCount.plus(entry.quantity);
  }

  return updatedKnownMintsCount;
}

/**
 * The token class total and the mint request records can disagree. A class minted through the removed
 * high-throughput flow has a total that is behind its request records. The larger number is the supply,
 * so a mint never reuses an NFT instance number or misses supply that was already minted.
 */
export async function readMintSupply(
  ctx: GalaChainContext,
  tokenClass: TokenClassKeyProperties & { totalSupply: BigNumber }
): Promise<BigNumber> {
  const fromClass = new BigNumber(tokenClass.totalSupply);
  const fromRequests = await fetchMintSupply(ctx, tokenClass, 0);

  return BigNumber.maximum(fromClass, fromRequests);
}

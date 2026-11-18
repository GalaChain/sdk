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
  FetchMintRequestsDto,
  RuntimeError,
  TokenClassKey,
  TokenMintRequest,
  ValidationFailedError
} from "@gala-chain/api";

import { GalaChainContext } from "../types";
import { blockTimeout, generateInverseTimeKey, inverseKeyLength } from "../utils";

export async function mintRequestsByTimeRange(
  ctx: GalaChainContext,
  tokenClass: TokenClassKey,
  startTimestamp?: number | undefined,
  endTimestamp?: number | undefined,
  limit?: number | undefined
): Promise<TokenMintRequest[]> {
  // assuming start/end timestamps are more intuitive for a client constructing a dto,
  // we redefine here in code as recent / oldest to work with our inverted index:
  // In our leveldb table, start keys are generated from the more recent timestamps, and end keys are the oldest,
  // effectively the reverse of the dto property defintions.
  const mostRecentTime: number = endTimestamp ?? ctx.txUnixTime - blockTimeout;
  const oldestTime: number = startTimestamp ?? 0;

  const recentTimeKey = generateInverseTimeKey(mostRecentTime);
  const oldestTimeKey = generateInverseTimeKey(oldestTime);

  const requestEntries = await mintRequestsByTimeKeys(ctx, tokenClass, recentTimeKey, oldestTimeKey, limit);

  return requestEntries;
}

export async function mintRequestsByTimeKeys(
  ctx: GalaChainContext,
  tokenClass: TokenClassKey,
  recentTimeKey: string,
  oldestTimeKey: string,
  limit?: number | undefined
): Promise<TokenMintRequest[]> {
  if (limit !== undefined && limit > FetchMintRequestsDto.MAX_LIMIT) {
    throw new ValidationFailedError(
      `${FetchMintRequestsDto.MAX_LIMIT} is the maximum number of results ` +
        `per page permitted by this contract method, received request for ${limit} results.`
    );
  }
  const pageLimit = limit ?? FetchMintRequestsDto.DEFAULT_LIMIT;
  const startKey = ChainObject.joinKeyParts([
    TokenMintRequest.INDEX_KEY,
    tokenClass.collection,
    tokenClass.category,
    tokenClass.type,
    tokenClass.additionalKey,
    recentTimeKey,
    "".padStart(inverseKeyLength, "0")
  ]);

  const endKey = ChainObject.joinKeyParts([
    TokenMintRequest.INDEX_KEY,
    tokenClass.collection,
    tokenClass.category,
    tokenClass.type,
    tokenClass.additionalKey,
    oldestTimeKey,
    "".padStart(inverseKeyLength, "z")
  ]);

  const iterator = ctx.stub.getStateByRange(startKey, endKey);

  const requestEntries: TokenMintRequest[] = [];

  try {
    for await (const kv of iterator) {
      if (kv.value) {
        const stringResult = Buffer.from(kv.value).toString("utf8");
        const entry: TokenMintRequest = TokenMintRequest.deserialize(TokenMintRequest, stringResult);

        // Inverted time keys order our entries most recent first in the LevelDB key space.
        // Append while scanning and reverse once below, so building oldest-first order stays
        // linear instead of shifting every collected entry on each insert.
        requestEntries.push(entry);

        // Read at most one entry beyond the page limit so we can detect that the
        // range holds more records than permitted without materializing the whole
        // dataset.
        if (requestEntries.length > pageLimit) {
          break;
        }
      }
    }
  } catch (e) {
    throw new RuntimeError(
      `Error encountered while processing ctx.stub.getStateByRange Async Iterator for ` +
        `startKey ${startKey}, endKey ${endKey}: ${e?.message ?? e}`
    );
  }

  // Fail rather than silently returning only part of the range. The caller must
  // narrow the time range or raise limit (up to the permitted maximum).
  if (requestEntries.length > pageLimit) {
    throw new ValidationFailedError(
      `The requested time range holds more than ${pageLimit} mint requests. ` +
        `Narrow the time range or raise limit (up to ${FetchMintRequestsDto.MAX_LIMIT}).`
    );
  }

  // Reverse once to iterate minting/fulfillment in the order received (oldest first).
  requestEntries.reverse();

  return requestEntries;
}

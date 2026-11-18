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
  FetchTokenSupplyResponse,
  RangedChainObject,
  TokenClass,
  TokenClassKeyProperties,
  TokenMintAllowanceRequest,
  createValidDTO
} from "@gala-chain/api";
import BigNumber from "bignumber.js";

import { GalaChainContext } from "../types/GalaChainContext";
import {
  getObjectByKey,
  inverseKeyLength,
  inverseTime,
  lookbackTimeOffset,
  supplyLookbackWindowMs
} from "../utils";

export async function fetchMintAllowanceSupply(
  ctx: GalaChainContext,
  tokenClass: TokenClass,
  offsetCurrentTimeMs?: number | undefined
): Promise<BigNumber> {
  // The block timeout times 2 is the default offset, rather than zero, because querying requests from
  // the current time could cause concurrent minting to fail with MVCC_READ_CONFLICTs.
  // Consumers must explicitly override this with a 0 value to read with no offset.
  const startTimeOffset: number = offsetCurrentTimeMs ?? lookbackTimeOffset;

  const startTimeKey: string = inverseTime(ctx, startTimeOffset);
  const keyLen = inverseKeyLength;

  const startKey = ChainObject.joinKeyParts([
    TokenMintAllowanceRequest.INDEX_KEY,
    tokenClass.collection,
    tokenClass.category,
    tokenClass.type,
    tokenClass.additionalKey,
    startTimeKey,
    "".padStart(keyLen, "0")
  ]);

  const endKey = ChainObject.joinKeyParts([
    TokenMintAllowanceRequest.INDEX_KEY,
    tokenClass.collection,
    tokenClass.category,
    tokenClass.type,
    tokenClass.additionalKey,
    "".padStart(keyLen, "z"),
    "".padStart(keyLen, "z")
  ]);

  const iterator = ctx.stub.getStateByRange(startKey, endKey);

  const previousRequests: TokenMintAllowanceRequest[] = [];
  let newestCreated: number | undefined;

  try {
    for await (const kv of iterator) {
      if (kv.value) {
        const stringResult = Buffer.from(kv.value).toString("utf8");
        const entry = RangedChainObject.deserialize(TokenMintAllowanceRequest, stringResult);

        // Start at the newest grant. Keep grants within five seconds of it.
        // Anything older is already inside the oldest baseline in this window.
        if (newestCreated === undefined) {
          newestCreated = entry.created;
        } else if (newestCreated - entry.created > supplyLookbackWindowMs) {
          break;
        }

        // Inverted time keys read most recent first; append while scanning and reverse once below
        // so the array ends up oldest first, keeping collection linear instead of shifting on each insert.
        previousRequests.push(entry);
      }
    }
  } catch (e) {
    throw new Error(`Failed to get iterator for getStateByRange with key: ${startKey}, ${iterator}, ${e}`);
  }

  // Reverse once so the collected grants are ordered oldest first for the baseline below.
  previousRequests.reverse();

  // The oldest grants in the window share a created time. Their recorded baselines can
  // differ when earlier history was visible to some grants but not others, so establish
  // the baseline from the tied grant that covers the most prior history rather than from
  // whichever grant happens to sort first by key.
  const oldestCreated: number | undefined =
    previousRequests.length > 0 ? previousRequests[0].created : undefined;

  const tiedGrants = previousRequests.filter((entry) => entry.created === oldestCreated);

  let startingKnownMintAllowancesCount: BigNumber = new BigNumber("0");

  for (const entry of tiedGrants) {
    if (!entry.totalKnownMintAllowancesCount.isGreaterThan(startingKnownMintAllowancesCount)) {
      continue;
    }

    // A tied grant whose recorded baseline equals another tied grant's baseline plus that
    // grant's quantity already counted the sibling. Using it as the baseline and then adding
    // every quantity below would count that sibling twice, so skip it and keep the widest
    // baseline that does not re-count a sibling.
    const alreadyCountsSibling = tiedGrants.some(
      (sibling) =>
        sibling !== entry &&
        entry.totalKnownMintAllowancesCount.isEqualTo(
          sibling.totalKnownMintAllowancesCount.plus(sibling.quantity)
        )
    );

    if (!alreadyCountsSibling) {
      startingKnownMintAllowancesCount = entry.totalKnownMintAllowancesCount;
    }
  }

  let updatedKnownMintAllowancesCount: BigNumber = new BigNumber(startingKnownMintAllowancesCount);

  for (const entry of previousRequests) {
    updatedKnownMintAllowancesCount = updatedKnownMintAllowancesCount.plus(entry.quantity);
  }

  return updatedKnownMintAllowancesCount;
}

export async function fetchMintAllowanceSupplyForToken(ctx: GalaChainContext, data: TokenClassKeyProperties) {
  const { collection, category, type, additionalKey } = data;

  const keyList = [collection, category, type, additionalKey];
  const compositeKey = ChainObject.getCompositeKeyFromParts(TokenClass.INDEX_KEY, keyList);
  const tokenClass: TokenClass = await getObjectByKey(ctx, TokenClass, compositeKey);

  // The reconstruction only counts grants recorded since the first request row, so add the
  // historical baseline seeded on the class at creation rather than reporting it as zero.
  const knownSupply = await fetchMintAllowanceSupply(ctx, tokenClass);
  const supply = tokenClass.totalMintAllowance.plus(knownSupply);

  const response = await createValidDTO(FetchTokenSupplyResponse, { supply });

  return response;
}

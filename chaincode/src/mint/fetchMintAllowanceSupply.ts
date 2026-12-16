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
  FetchTokenSupplyResponse,
  ForbiddenError,
  RangedChainObject,
  TokenClass,
  TokenClassKeyProperties,
  TokenMintAllowanceRequest,
  createValidDTO
} from "@gala-chain/api";
import BigNumber from "bignumber.js";

import { GalaChainContext } from "../types/GalaChainContext";
import {
  TOTAL_RESULTS_LIMIT,
  getObjectByKey,
  inverseKeyLength,
  inverseTime,
  lookbackTimeOffset,
  supplyLookbackWindowMs
} from "../utils";

function classKeyString(tokenClass: TokenClass): string {
  return [tokenClass.collection, tokenClass.category, tokenClass.type, tokenClass.additionalKey].join("|");
}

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
  let oldestCreated: number | undefined;

  try {
    for await (const kv of iterator) {
      if (kv.value) {
        const stringResult = Buffer.from(kv.value).toString("utf8");
        const entry = RangedChainObject.deserialize(TokenMintAllowanceRequest, stringResult);

        // Keep every grant within five seconds of the newest one. A grant's baseline counts only
        // grants created at least its read offset earlier, and grants have used offsets up to
        // lookbackTimeOffset, so also keep any older grant created after the oldest kept grant's
        // baseline cutoff. Stop at the first grant that baseline already counts. Keeping more than
        // needed only moves the baseline to an older kept grant, so nothing is counted twice.
        if (newestCreated === undefined || oldestCreated === undefined) {
          newestCreated = entry.created;
        } else if (
          newestCreated - entry.created > supplyLookbackWindowMs &&
          oldestCreated - entry.created >= lookbackTimeOffset
        ) {
          break;
        }
        oldestCreated = entry.created;

        // Bound the total work, and fail rather than return a supply built from part of the history.
        // The peer stops a range query at TOTAL_RESULTS_LIMIT rows, so running out of rows at that
        // count does not prove the history ended: keep at most one row fewer.
        if (previousRequests.length + 1 >= TOTAL_RESULTS_LIMIT) {
          throw new ForbiddenError(
            `Reached total results limit (${TOTAL_RESULTS_LIMIT}) while reconstructing mint allowance supply. ` +
              `The known mint allowances baseline is not keeping the history bounded for this token class.`,
            { tokenClass: classKeyString(tokenClass) }
          );
        }

        // Inverted time keys read most recent first; append while scanning and reverse once below
        // so the array ends up oldest first, keeping collection linear instead of shifting on each insert.
        previousRequests.push(entry);
      }
    }
  } catch (e) {
    if (e instanceof ForbiddenError) {
      throw e;
    }
    throw new Error(`Failed to get iterator for getStateByRange with key: ${startKey}, ${iterator}, ${e}`);
  }

  // Reverse once so the collected grants are ordered oldest first for the baseline below.
  previousRequests.reverse();

  // Invariant: grants written for one token class in a single transaction share the oldest
  // created time in this window and all record the same reconciled baseline (see
  // putMintAllowanceRequestsOnChain). Use that shared baseline once and add each grant's
  // quantity once below. If grants that share the oldest created time record different
  // baselines the stored data is inconsistent, so fail naming the class rather than guessing
  // which baseline to trust. The scan above leaves oldestCreated at the oldest kept grant.
  const tiedGrants = previousRequests.filter((entry) => entry.created === oldestCreated);

  let startingKnownMintAllowancesCount: BigNumber = new BigNumber("0");

  if (tiedGrants.length > 0) {
    const baseline = tiedGrants[0].totalKnownMintAllowancesCount;

    const differingBaseline = tiedGrants.some(
      (entry) => !entry.totalKnownMintAllowancesCount.isEqualTo(baseline)
    );

    if (differingBaseline) {
      const tokenClassKey = classKeyString(tokenClass);

      throw new ConflictError(
        `Mint allowance grants sharing the oldest created time recorded different baselines ` +
          `for token class ${tokenClassKey}.`
      );
    }

    startingKnownMintAllowancesCount = baseline;
  }

  let updatedKnownMintAllowancesCount: BigNumber = new BigNumber(startingKnownMintAllowancesCount);

  for (const entry of previousRequests) {
    updatedKnownMintAllowancesCount = updatedKnownMintAllowancesCount.plus(entry.quantity);
  }

  return updatedKnownMintAllowancesCount;
}

/**
 * Sums the mint allowance grants for one token class created at this transaction's time.
 *
 * fetchMintAllowanceSupply reads committed grants created before this transaction's time, so it
 * misses two kinds of grants that also share this time: grants committed by another transaction
 * with the same timestamp, and grants written earlier in this transaction, for example by a
 * previous operation of the same batch. A range read only returns committed state, so this reads
 * the committed rows for the current time and overlays this transaction's staged writes, which
 * replace a committed row under the same key.
 *
 * The peer stops a range query at TOTAL_RESULTS_LIMIT rows, so a read that reaches that count does
 * not prove it saw every grant at this time. It fails instead of returning a partial sum.
 */
export async function fetchMintAllowanceSupplyAtTxTime(
  ctx: GalaChainContext,
  tokenClass: TokenClass
): Promise<BigNumber> {
  const prefix =
    ChainObject.joinKeyParts([
      TokenMintAllowanceRequest.INDEX_KEY,
      tokenClass.collection,
      tokenClass.category,
      tokenClass.type,
      tokenClass.additionalKey,
      inverseTime(ctx, 0)
    ]) + ChainObject.MIN_UNICODE_RUNE_VALUE;

  const quantities = new Map<string, BigNumber>();
  let rowsRead = 0;

  for await (const kv of ctx.stub.getStateByRange(prefix, prefix + ChainObject.MAX_UNICODE_RUNE_VALUE)) {
    rowsRead++;
    if (rowsRead >= TOTAL_RESULTS_LIMIT) {
      throw new ForbiddenError(
        `Reached total results limit (${TOTAL_RESULTS_LIMIT}) while reading mint allowance grants ` +
          `created at this transaction's time for token class ${classKeyString(tokenClass)}.`,
        { tokenClass: classKeyString(tokenClass) }
      );
    }
    if (kv.value && kv.value.length > 0) {
      const entry = RangedChainObject.deserialize(
        TokenMintAllowanceRequest,
        Buffer.from(kv.value).toString("utf8")
      );
      quantities.set(kv.key, entry.quantity);
    }
  }

  for (const key of Object.keys(ctx.stub.getDeletes())) {
    if (key.startsWith(prefix)) {
      quantities.delete(key);
    }
  }

  for (const [key, value] of Object.entries(ctx.stub.getWrites())) {
    if (!key.startsWith(prefix)) {
      continue;
    }
    if (value.length === 0) {
      quantities.delete(key);
      continue;
    }
    const entry = RangedChainObject.deserialize(
      TokenMintAllowanceRequest,
      Buffer.from(value).toString("utf8")
    );
    quantities.set(key, entry.quantity);
  }

  let total = new BigNumber(0);
  for (const quantity of quantities.values()) {
    total = total.plus(quantity);
  }
  return total;
}

/**
 * Keeps mint allowance grants for one token class in the order of their created times. A grant
 * reads the newest grant of its class across the whole key range, including times after its own,
 * and is refused when that grant is newer. Fabric checks the range again at commit, so a grant
 * endorsed before a newer grant committed fails with a phantom read conflict instead of committing
 * behind it. A grant's baseline therefore counts every grant created before its baseline cutoff.
 */
export async function ensureLatestMintAllowanceGrant(ctx: GalaChainContext, tokenClass: TokenClass) {
  const keyLen = inverseKeyLength;
  const classKeyParts = [
    TokenMintAllowanceRequest.INDEX_KEY,
    tokenClass.collection,
    tokenClass.category,
    tokenClass.type,
    tokenClass.additionalKey
  ];
  const startKey = ChainObject.joinKeyParts([
    ...classKeyParts,
    "".padStart(keyLen, "0"),
    "".padStart(keyLen, "0")
  ]);
  const endKey = ChainObject.joinKeyParts([
    ...classKeyParts,
    "".padStart(keyLen, "z"),
    "".padStart(keyLen, "z")
  ]);

  for await (const kv of ctx.stub.getStateByRange(startKey, endKey)) {
    if (!kv.value) {
      continue;
    }
    const newest = RangedChainObject.deserialize(
      TokenMintAllowanceRequest,
      Buffer.from(kv.value).toString("utf8")
    );
    if (newest.created > ctx.txUnixTime) {
      throw new ConflictError(
        `A mint allowance grant for token class ${classKeyString(tokenClass)} was created at ` +
          `${newest.created}, after this transaction's time ${ctx.txUnixTime}. Submit the grant again.`,
        { newestCreated: newest.created, txUnixTime: ctx.txUnixTime }
      );
    }
    return;
  }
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

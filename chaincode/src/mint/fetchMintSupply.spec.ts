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
  ForbiddenError,
  TokenMintRequest,
  TokenMintStatus,
  UserAlias,
  createValidRangedChainObject
} from "@gala-chain/api";
import { fixture, users } from "@gala-chain/test";
import BigNumber from "bignumber.js";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { currency } from "../testdata";
import { GalaChainContext } from "../types";
import {
  TOTAL_RESULTS_LIMIT,
  inverseEpoch,
  inverseTime,
  lookbackTimeOffset,
  supplyLookbackWindowMs
} from "../utils";
import { fetchMintSupply } from "./fetchMintSupply";

describe("fetchMintSupply", () => {
  const tokenClass = currency.tokenClass();

  const request = async (
    ctx: GalaChainContext,
    id: string,
    ageMs: number,
    baseline: string,
    owner: UserAlias,
    quantity = "1"
  ) =>
    createValidRangedChainObject(TokenMintRequest, {
      collection: tokenClass.collection,
      category: tokenClass.category,
      type: tokenClass.type,
      additionalKey: tokenClass.additionalKey,
      timeKey: inverseTime(ctx, ageMs),
      totalKnownMintsCount: new BigNumber(baseline),
      requestor: users.admin.identityKey,
      owner,
      created: ctx.txUnixTime - ageMs,
      quantity: new BigNumber(quantity),
      state: TokenMintStatus.Minted,
      id,
      epoch: inverseEpoch(ctx, 0)
    });

  it("includes every recent request and stops at a request the oldest baseline already counts", async () => {
    // Given
    const testFixture = fixture(GalaChainTokenContract).savedState(tokenClass);
    const { ctx } = testFixture;

    const requests: TokenMintRequest[] = [];
    for (let i = 0; i < 201; i += 1) {
      requests.push(await request(ctx, `recent-${i}`, 1, "107", `client|recent${i}` as UserAlias));
    }
    // "edge" is the oldest request in the window. Its baseline counts "beyond", which is older than
    // the baseline cutoff, so the read stops there and takes "beyond" from the baseline.
    const edgeAge = 1 + supplyLookbackWindowMs;
    requests.push(
      await request(ctx, "edge", edgeAge, "100", users.testUser1.identityKey, "7"),
      await request(ctx, "beyond", edgeAge + lookbackTimeOffset, "0", users.testUser2.identityKey, "100")
    );
    testFixture.savedRangeState(requests);

    // When
    const supply = await fetchMintSupply(ctx as GalaChainContext, tokenClass, 0);

    // Then
    expect(supply.toNumber()).toEqual(308);
  });

  it("keeps a request older than the window that the oldest baseline does not count", async () => {
    // Given
    const testFixture = fixture(GalaChainTokenContract).savedState(tokenClass);
    const { ctx } = testFixture;

    // Each baseline was read lookbackTimeOffset before its request: "o" did not see "x", and "n" saw "x"
    // but not "o". "x" is outside the five-second window of "n", but it is not in the baseline of "o".
    const requests = [
      await request(ctx, "n", 0, "1", users.testUser1.identityKey),
      await request(ctx, "o", 2500, "0", users.testUser2.identityKey),
      await request(ctx, "x", 5500, "0", users.testUser3.identityKey)
    ];
    testFixture.savedRangeState(requests);

    // When
    const supply = await fetchMintSupply(ctx as GalaChainContext, tokenClass, 0);

    // Then
    expect(supply.toNumber()).toEqual(3);
  });

  it("does not double-count when a backdated mint carries a higher baseline", async () => {
    // Given
    const testFixture = fixture(GalaChainTokenContract).savedState(tokenClass);
    const { ctx } = testFixture;

    // "first" was committed at time T with baseline 0, adding 10. A second mint committed
    // later but backdated to T-1ms has baseline 10 (it saw "first"). Reconstruction must
    // not start from baseline 10 and also sum "first"'s quantity again.
    const requests = [
      await request(ctx, "first", 100, "0", users.testUser1.identityKey, "10"),
      await request(ctx, "backdated", 101, "10", users.testUser2.identityKey, "1")
    ];
    testFixture.savedRangeState(requests);

    // When
    const supply = await fetchMintSupply(ctx as GalaChainContext, tokenClass, 0);

    // Then — 0 (min baseline) + 10 + 1 = 11, not 21
    expect(supply.toNumber()).toEqual(11);
  });

  it("fails when the history runs out exactly at the peer result limit", async () => {
    // Given
    const testFixture = fixture(GalaChainTokenContract).savedState(tokenClass);
    const { ctx } = testFixture;

    // Every entry shares one creation time, so the window never closes and the scan would keep
    // reading until the peer stops it. Serialize one entry and replay it up to the result limit.
    const entry = await request(ctx, "dense", 1, "0", users.testUser1.identityKey);
    const value = Buffer.from(entry.serialize());

    async function* denseHistory() {
      for (let i = 0; i < TOTAL_RESULTS_LIMIT; i += 1) {
        yield { value };
      }
    }
    ctx.stub.getStateByRange = jest.fn().mockReturnValue(denseHistory());

    // When
    const supply = fetchMintSupply(ctx as GalaChainContext, tokenClass, 0);

    // Then
    await expect(supply).rejects.toBeInstanceOf(ForbiddenError);
  });
});

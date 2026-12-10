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
  RangedChainObject,
  TokenMintAllowanceRequest,
  TokenMintStatus,
  UserAlias,
  createValidRangedChainObject
} from "@gala-chain/api";
import { fixture, users } from "@gala-chain/test";
import BigNumber from "bignumber.js";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { currency } from "../testdata/index";
import { GalaChainContext } from "../types";
import {
  TOTAL_RESULTS_LIMIT,
  inverseEpoch,
  inverseTime,
  lookbackTimeOffset,
  supplyLookbackWindowMs
} from "../utils";
import { ensureLatestMintAllowanceGrant, fetchMintAllowanceSupply } from "./fetchMintAllowanceSupply";

describe("fetchMintAllowanceSupply", () => {
  async function allowanceRequest(
    ctx: GalaChainContext,
    tokenClass: ReturnType<typeof currency.tokenClass>,
    fields: { id: string; ageMs: number; grantedTo: string; baseline: string; quantity: string }
  ) {
    return createValidRangedChainObject(TokenMintAllowanceRequest, {
      collection: tokenClass.collection,
      category: tokenClass.category,
      type: tokenClass.type,
      additionalKey: tokenClass.additionalKey,
      timeKey: inverseTime(ctx, fields.ageMs),
      grantedTo: fields.grantedTo as UserAlias,
      totalKnownMintAllowancesCount: new BigNumber(fields.baseline),
      created: ctx.txUnixTime - fields.ageMs,
      grantedBy: users.admin.identityKey,
      quantity: new BigNumber(fields.quantity),
      state: TokenMintStatus.Minted,
      id: fields.id,
      uses: new BigNumber("1"),
      epoch: inverseEpoch(ctx, 0)
    });
  }

  it("includes every recipient of the newest grant", async () => {
    const tokenClass = currency.tokenClass();
    const testFixture = fixture(GalaChainTokenContract).savedState(tokenClass);
    const { ctx } = testFixture;
    const requests: TokenMintAllowanceRequest[] = [];

    for (let i = 0; i < 201; i += 1) {
      requests.push(
        await allowanceRequest(ctx, tokenClass, {
          id: `allowance-${i}`,
          ageMs: 1,
          grantedTo: `client|user${i}`,
          baseline: "0",
          quantity: "1"
        })
      );
    }

    testFixture.savedRangeState(requests);

    const supply = await fetchMintAllowanceSupply(ctx, tokenClass, 0);

    expect(supply.isEqualTo("201")).toBe(true);
  });

  it("fails when the history runs out exactly at the peer result limit", async () => {
    // Given
    const tokenClass = currency.tokenClass();
    const { ctx } = fixture(GalaChainTokenContract).savedState(tokenClass);
    const entry = await allowanceRequest(ctx, tokenClass, {
      id: "dense",
      ageMs: 1,
      grantedTo: "client|dense",
      baseline: "0",
      quantity: "1"
    });
    const value = Buffer.from(entry.serialize());

    // Every grant shares one creation time, so no checkpoint ends the scan before the peer does.
    async function* peerLimitedHistory() {
      for (let i = 0; i < TOTAL_RESULTS_LIMIT; i += 1) {
        yield { value };
      }
    }
    ctx.stub.getStateByRange = jest.fn().mockReturnValue(peerLimitedHistory());

    // When
    const supply = fetchMintAllowanceSupply(ctx, tokenClass, 0);

    // Then
    await expect(supply).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("uses the newest grant baseline and does not add older grants again", async () => {
    const tokenClass = currency.tokenClass();
    const testFixture = fixture(GalaChainTokenContract).savedState(tokenClass);
    const { ctx } = testFixture;
    const older = await allowanceRequest(ctx, tokenClass, {
      id: "older",
      ageMs: 10_000,
      grantedTo: users.testUser1.identityKey,
      baseline: "0",
      quantity: "10"
    });
    const newer = await allowanceRequest(ctx, tokenClass, {
      id: "newer",
      ageMs: 1,
      grantedTo: users.testUser2.identityKey,
      baseline: "100",
      quantity: "1"
    });

    testFixture.savedRangeState([older, newer]);

    const supply = await fetchMintAllowanceSupply(ctx, tokenClass, 0);

    expect(supply.isEqualTo("101")).toBe(true);
  });

  it("keeps grants after the oldest kept grant's baseline cutoff and stops at the first it counts", async () => {
    // Given
    const tokenClass = currency.tokenClass();
    const testFixture = fixture(GalaChainTokenContract).savedState(tokenClass);
    const { ctx } = testFixture;
    const edgeAge = 1 + supplyLookbackWindowMs;
    const insideCutoffAge = edgeAge + lookbackTimeOffset - 1;
    const counted = await allowanceRequest(ctx, tokenClass, {
      id: "counted",
      ageMs: insideCutoffAge + lookbackTimeOffset,
      grantedTo: users.admin.identityKey,
      baseline: "0",
      quantity: "100"
    });
    // Beyond five seconds of the newest grant, but created after the edge grant's baseline
    // cutoff, so no kept baseline counts it. It becomes the oldest kept grant.
    const insideCutoff = await allowanceRequest(ctx, tokenClass, {
      id: "inside-cutoff",
      ageMs: insideCutoffAge,
      grantedTo: users.testUser1.identityKey,
      baseline: "100",
      quantity: "20"
    });
    const edgeOfWindow = await allowanceRequest(ctx, tokenClass, {
      id: "edge-of-window",
      ageMs: edgeAge,
      grantedTo: users.testUser1.identityKey,
      baseline: "100",
      quantity: "7"
    });
    const newer = await allowanceRequest(ctx, tokenClass, {
      id: "newer",
      ageMs: 1,
      grantedTo: users.testUser2.identityKey,
      baseline: "127",
      quantity: "3"
    });
    testFixture.savedRangeState([counted, insideCutoff, edgeOfWindow, newer]);

    // When
    const supply = await fetchMintAllowanceSupply(ctx, tokenClass, 0);

    // Then
    expect(supply.toString()).toBe("130");
  });

  it("uses the shared baseline once and adds each tied grant quantity once", async () => {
    // Given
    const tokenClass = currency.tokenClass();
    const testFixture = fixture(GalaChainTokenContract).savedState(tokenClass);
    const { ctx } = testFixture;
    const firstGrant = await allowanceRequest(ctx, tokenClass, {
      id: "first-grant",
      ageMs: 1,
      grantedTo: "client|userA",
      baseline: "100",
      quantity: "10"
    });
    const siblingGrant = await allowanceRequest(ctx, tokenClass, {
      id: "sibling-grant",
      ageMs: 1,
      grantedTo: "client|userB",
      baseline: "100",
      quantity: "5"
    });

    testFixture.savedRangeState([firstGrant, siblingGrant]);

    // When
    const supply = await fetchMintAllowanceSupply(ctx, tokenClass, 0);

    // Then
    expect(supply.isEqualTo("115")).toBe(true);
  });

  it("rejects tied grants that record different baselines", async () => {
    // Given
    const tokenClass = currency.tokenClass();
    const testFixture = fixture(GalaChainTokenContract).savedState(tokenClass);
    const { ctx } = testFixture;
    const zeroBaseline = await allowanceRequest(ctx, tokenClass, {
      id: "zero-baseline",
      ageMs: 1,
      grantedTo: "client|userZ",
      baseline: "0",
      quantity: "3"
    });
    const knownBaseline = await allowanceRequest(ctx, tokenClass, {
      id: "known-baseline",
      ageMs: 1,
      grantedTo: "client|userA",
      baseline: "100",
      quantity: "2"
    });

    testFixture.savedRangeState([zeroBaseline, knownBaseline]);

    // When & Then
    await expect(fetchMintAllowanceSupply(ctx, tokenClass, 0)).rejects.toThrow(
      `recorded different baselines for token class ${tokenClass.collection}|${tokenClass.category}|${tokenClass.type}|${tokenClass.additionalKey}`
    );
  });

  it("does not add a newer baseline on top of an older grant inside the window", async () => {
    const tokenClass = currency.tokenClass();
    const testFixture = fixture(GalaChainTokenContract).savedState(tokenClass);
    const { ctx } = testFixture;
    const older = await allowanceRequest(ctx, tokenClass, {
      id: "older",
      ageMs: 4_000,
      grantedTo: users.testUser1.identityKey,
      baseline: "0",
      quantity: "10"
    });
    const newer = await allowanceRequest(ctx, tokenClass, {
      id: "newer",
      ageMs: 1,
      grantedTo: users.testUser2.identityKey,
      baseline: "10",
      quantity: "5"
    });

    testFixture.savedRangeState([older, newer]);

    const supply = await fetchMintAllowanceSupply(ctx, tokenClass, 0);

    expect(supply.isEqualTo("15")).toBe(true);
  });

  it("counts a legacy row stored under a 6-part key next to a new 8-part row", async () => {
    // Given
    const tokenClass = currency.tokenClass();
    const testFixture = fixture(GalaChainTokenContract).savedState(tokenClass);
    const { ctx } = testFixture;

    const legacyRow = await allowanceRequest(ctx, tokenClass, {
      id: "legacy-row",
      ageMs: 1,
      grantedTo: users.testUser1.identityKey,
      baseline: "0",
      quantity: "4"
    });
    const legacyKey = RangedChainObject.getRangedKeyFromParts(TokenMintAllowanceRequest.INDEX_KEY, [
      tokenClass.collection,
      tokenClass.category,
      tokenClass.type,
      tokenClass.additionalKey,
      inverseTime(ctx, 1),
      users.testUser1.identityKey
    ]);

    const newRow = await allowanceRequest(ctx, tokenClass, {
      id: "new-row",
      ageMs: 1,
      grantedTo: users.testUser2.identityKey,
      baseline: "0",
      quantity: "6"
    });

    testFixture.savedKVState({ key: legacyKey, value: legacyRow.serialize() });
    testFixture.savedRangeState([newRow]);

    // When
    const supply = await fetchMintAllowanceSupply(ctx, tokenClass, 0);

    // Then
    expect(supply.isEqualTo("10")).toBe(true);
  });

  describe("ensureLatestMintAllowanceGrant", () => {
    it("refuses a grant created before the newest grant of its class", async () => {
      // Given
      const tokenClass = currency.tokenClass();
      const testFixture = fixture(GalaChainTokenContract).savedState(tokenClass);
      const { ctx } = testFixture;
      // A grant with a later time committed first, for example from a client with a faster clock.
      const later = await allowanceRequest(ctx, tokenClass, {
        id: "later",
        ageMs: -10_000,
        grantedTo: users.testUser1.identityKey,
        baseline: "0",
        quantity: "5"
      });
      testFixture.savedRangeState([later]);

      // When & Then
      await expect(ensureLatestMintAllowanceGrant(ctx, tokenClass)).rejects.toThrow(
        `was created at ${ctx.txUnixTime + 10_000}, after this transaction's time ${ctx.txUnixTime}`
      );
    });

    it("allows a grant at the same time as, or after, the newest grant", async () => {
      // Given
      const tokenClass = currency.tokenClass();
      const testFixture = fixture(GalaChainTokenContract).savedState(tokenClass);
      const { ctx } = testFixture;
      const sameTime = await allowanceRequest(ctx, tokenClass, {
        id: "same-time",
        ageMs: 0,
        grantedTo: users.testUser1.identityKey,
        baseline: "0",
        quantity: "5"
      });
      const older = await allowanceRequest(ctx, tokenClass, {
        id: "older",
        ageMs: 60_000,
        grantedTo: users.testUser2.identityKey,
        baseline: "0",
        quantity: "5"
      });
      testFixture.savedRangeState([older, sameTime]);

      // When & Then
      await expect(ensureLatestMintAllowanceGrant(ctx, tokenClass)).resolves.toBeUndefined();
    });

    it("allows the first grant of a class", async () => {
      // Given
      const tokenClass = currency.tokenClass();
      const { ctx } = fixture(GalaChainTokenContract).savedState(tokenClass);

      // When & Then
      await expect(ensureLatestMintAllowanceGrant(ctx, tokenClass)).resolves.toBeUndefined();
    });
  });
});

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
  TokenBurnCounter,
  TokenMintAllowanceRequest,
  TokenMintStatus,
  UserAlias,
  createValidRangedChainObject
} from "@gala-chain/api";
import { fixture, users } from "@gala-chain/test";
import BigNumber from "bignumber.js";
import { plainToInstance } from "class-transformer";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { currency } from "../testdata/index";
import { inverseEpoch, inverseTime, lookbackTimeOffset } from "../utils";
import { fetchTokenClassWithKnownSupply } from "./fetchTokenClassWithSupply";

describe("fetchTokenClassWithKnownSupply", () => {
  it("keeps the class's seeded historical burn total when no counter records exist", async () => {
    // Given
    const tokenClass = currency.tokenClass((plain) => ({ ...plain, totalBurned: new BigNumber(5) }));
    const { ctx } = fixture(GalaChainTokenContract).savedState(tokenClass);

    // When
    const result = await fetchTokenClassWithKnownSupply(ctx, currency.tokenClassKey());

    // Then
    expect(result.totalBurned.isEqualTo("5")).toBe(true);
  });

  it("adds counted burns on top of the class's seeded historical burn total", async () => {
    // Given
    const tokenClass = currency.tokenClass((plain) => ({ ...plain, totalBurned: new BigNumber(5) }));
    const testFixture = fixture(GalaChainTokenContract).savedState(tokenClass);
    const { ctx } = testFixture;

    const counter = plainToInstance(TokenBurnCounter, {
      collection: tokenClass.collection,
      category: tokenClass.category,
      type: tokenClass.type,
      additionalKey: tokenClass.additionalKey,
      timeKey: inverseTime(ctx, lookbackTimeOffset),
      burnedBy: "client|testUser1",
      instance: new BigNumber(1),
      totalKnownBurnsCount: new BigNumber(0),
      created: 1,
      quantity: new BigNumber(3),
      referenceId: "ref-1",
      epoch: "0"
    });

    testFixture.savedRangeState([counter]);

    // When
    const result = await fetchTokenClassWithKnownSupply(ctx, currency.tokenClassKey());

    // Then
    expect(result.totalBurned.isEqualTo("8")).toBe(true);
  });

  it("keeps the class's seeded historical mint allowance when no request records exist", async () => {
    // Given
    const tokenClass = currency.tokenClass((plain) => ({
      ...plain,
      totalMintAllowance: new BigNumber(100)
    }));
    const { ctx } = fixture(GalaChainTokenContract).savedState(tokenClass);

    // When
    const result = await fetchTokenClassWithKnownSupply(ctx, currency.tokenClassKey());

    // Then
    expect(result.knownMintAllowanceSupply?.isEqualTo("100")).toBe(true);
  });

  it("adds recorded mint allowances on top of the class's seeded historical mint allowance", async () => {
    // Given
    const tokenClass = currency.tokenClass((plain) => ({
      ...plain,
      totalMintAllowance: new BigNumber(100)
    }));
    const testFixture = fixture(GalaChainTokenContract).savedState(tokenClass);
    const { ctx } = testFixture;

    const request = await createValidRangedChainObject(TokenMintAllowanceRequest, {
      collection: tokenClass.collection,
      category: tokenClass.category,
      type: tokenClass.type,
      additionalKey: tokenClass.additionalKey,
      timeKey: inverseTime(ctx, 0),
      grantedTo: users.testUser1.identityKey as UserAlias,
      totalKnownMintAllowancesCount: new BigNumber(0),
      created: ctx.txUnixTime,
      grantedBy: users.admin.identityKey,
      quantity: new BigNumber(5),
      state: TokenMintStatus.Minted,
      id: "request-1",
      uses: new BigNumber("1"),
      epoch: inverseEpoch(ctx, 0)
    });

    testFixture.savedRangeState([request]);

    // When
    const result = await fetchTokenClassWithKnownSupply(ctx, currency.tokenClassKey());

    // Then
    expect(result.knownMintAllowanceSupply?.isEqualTo("105")).toBe(true);
  });
});

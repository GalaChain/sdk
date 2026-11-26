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
import { ChainObject, FeeThresholdUses, asValidUserRef, createValidChainObject } from "@gala-chain/api";
import { fixture, users } from "@gala-chain/test";
import BigNumber from "bignumber.js";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { GalaChainContext } from "../types";
import { fetchFeeThresholdUses } from "./fetchFeeThresholdUses";

describe("fetchFeeThresholdUses", () => {
  const feeCode = "testCode";

  it("should return stored counters when queried by the canonical alias", async () => {
    // Given
    const user = users.testUser1;
    const storedUses = await createValidChainObject(FeeThresholdUses, {
      feeCode,
      user: user.identityKey,
      cumulativeUses: new BigNumber("5"),
      cumulativeFeeQuantity: new BigNumber("7")
    });

    const { ctx } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .registeredUsers(user)
      .savedState(storedUses);

    // When
    const result = await fetchFeeThresholdUses(ctx, { feeCode, user: user.identityKey });

    // Then
    expect(result.user).toEqual(user.identityKey);
    expect(result.cumulativeUses).toEqual(new BigNumber("5"));
    expect(result.cumulativeFeeQuantity).toEqual(new BigNumber("7"));
  });

  it("should return stored counters when queried by a registered equivalent reference", async () => {
    // Given
    const user = users.testUser1;
    const storedUses = await createValidChainObject(FeeThresholdUses, {
      feeCode,
      user: user.identityKey,
      cumulativeUses: new BigNumber("5"),
      cumulativeFeeQuantity: new BigNumber("7")
    });

    const { ctx } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .registeredUsers(user)
      .savedState(storedUses);

    const equivalentRefs = [
      user.ethAddress,
      user.ethAddress.toLowerCase(),
      `0x${user.ethAddress}`,
      `eth|${user.ethAddress}`
    ].map(asValidUserRef);

    // When
    const results = await Promise.all(
      equivalentRefs.map((ref) => fetchFeeThresholdUses(ctx, { feeCode, user: ref }))
    );

    // Then
    for (const result of results) {
      expect(result.user).toEqual(user.identityKey);
      expect(result.cumulativeUses).toEqual(new BigNumber("5"));
      expect(result.cumulativeFeeQuantity).toEqual(new BigNumber("7"));
    }
  });

  it("should synthesize zero counters for an unregistered fallback identity", async () => {
    // Given
    const user = users.random();

    const { ctx } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract);

    // When
    const result = await fetchFeeThresholdUses(ctx, {
      feeCode,
      user: asValidUserRef(`eth|${user.ethAddress}`)
    });

    // Then
    expect(result.user).toEqual(`eth|${user.ethAddress}`);
    expect(result.cumulativeUses).toEqual(new BigNumber("0"));
    expect(result.cumulativeFeeQuantity).toEqual(new BigNumber("0"));
  });

  it("should propagate a usage read failure instead of reporting zero counters", async () => {
    // Given
    const user = users.testUser1;
    const useThresholdChainKey = ChainObject.getCompositeKeyFromParts(FeeThresholdUses.INDEX_KEY, [
      feeCode,
      user.identityKey
    ]);

    const { ctx } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .registeredUsers(user)
      .savedKVState({ key: useThresholdChainKey, value: "not-a-valid-chain-object" });

    // When
    const result = fetchFeeThresholdUses(ctx, { feeCode, user: user.identityKey });

    // Then
    await expect(result).rejects.toThrow();
  });
});

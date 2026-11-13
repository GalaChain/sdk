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
  FetchBurnsDto,
  GalaChainResponse,
  TokenBurn,
  TokenBurnCounter,
  asValidUserRef,
  createValidChainObject,
  createValidDTO
} from "@gala-chain/api";
import { fixture, users } from "@gala-chain/test";
import BigNumber from "bignumber.js";
import { plainToInstance } from "class-transformer";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { nft } from "../testdata/index";
import { inverseTime, lookbackTimeOffset, lookbackTxCount } from "../utils";
import { fetchKnownBurnCount } from "./fetchBurns";

describe("FetchBurns", () => {
  it("should FetchBurns", async () => {
    // Given
    const nftInstance = nft.tokenInstance1();
    const nftClass = nft.tokenClass();
    const nftTokenBurn = nft.tokenBurn();
    const nftTokenBurn2 = await createValidChainObject(TokenBurn, { ...nftTokenBurn, created: 10000 });

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.testUser1)
      .savedState(nftClass, nftInstance, nftTokenBurn, nftTokenBurn2);

    const dto = await createValidDTO(FetchBurnsDto, {
      burnedBy: users.testUser1.identityKey
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:FetchBurns")
      .signed(users.testUser1.privateKey);

    // When
    const response = await contract.FetchBurns(ctx, dto);

    // Then
    expect(response).toEqual(GalaChainResponse.Success([nftTokenBurn, nftTokenBurn2]));
    expect(getWrites()).toEqual({});
  });

  it("should resolve an equivalent owner reference to the stored alias", async () => {
    // Given
    const nftInstance = nft.tokenInstance1();
    const nftClass = nft.tokenClass();
    const nftTokenBurn = nft.tokenBurn(); // burnedBy client|testUser1

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.testUser1)
      .savedState(nftClass, nftInstance, nftTokenBurn);

    // Query by the Ethereum address that resolves to the stored client alias.
    const dto = await createValidDTO(FetchBurnsDto, {
      burnedBy: asValidUserRef(`eth|${users.testUser1.ethAddress}`)
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:FetchBurns")
      .signed(users.testUser1.privateKey);

    // When
    const response = await contract.FetchBurns(ctx, dto);

    // Then
    expect(response).toEqual(GalaChainResponse.Success([nftTokenBurn]));
    expect(getWrites()).toEqual({});
  });
});

describe("fetchKnownBurnCount", () => {
  it("should count every quantity in a same-baseline cohort larger than the record window", async () => {
    // Given
    const token = { collection: "TEST", category: "Item", type: "Potion", additionalKey: "none" };

    const fx = fixture(GalaChainTokenContract);

    // A batch burning more distinct instances than the record window, all written
    // against the same pre-batch baseline of zero known burns.
    const cohortSize = lookbackTxCount + 5;
    const cohortTimeKey = new BigNumber(inverseTime(fx.ctx, lookbackTimeOffset))
      .plus(1000)
      .toFixed(0)
      .padStart(22, "0");

    const counters = Array.from({ length: cohortSize }, (_, i) =>
      plainToInstance(TokenBurnCounter, {
        ...token,
        timeKey: cohortTimeKey,
        burnedBy: users.testUser1.identityKey,
        instance: new BigNumber(i + 1),
        totalKnownBurnsCount: new BigNumber(0),
        created: 1,
        quantity: new BigNumber(1),
        referenceId: `ref-${i + 1}`,
        epoch: "0"
      })
    );

    fx.savedRangeState(counters);

    // When
    const result = await fetchKnownBurnCount(fx.ctx, token);

    // Then
    expect(result.toNumber()).toEqual(cohortSize);
  });
});

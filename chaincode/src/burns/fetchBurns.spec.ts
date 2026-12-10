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
  ForbiddenError,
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
import { GalaChainContext } from "../types";
import { TOTAL_RESULTS_LIMIT, inverseTime, lookbackTimeOffset, lookbackTxCount } from "../utils";
import { fetchBurns, fetchKnownBurnCount } from "./fetchBurns";

// Emulates a Fabric paginated query returning a single bounded page of records.
function pagedResponse(records: TokenBurn[], bookmark = "") {
  const kvs = records.map((record) => ({ key: "k", value: Buffer.from(record.serialize()) }));
  return {
    async *[Symbol.asyncIterator]() {
      for (const kv of kvs) {
        yield kv;
      }
    },
    then(resolve: (value: { metadata: { bookmark: string; fetchedRecordsCount: number } }) => void) {
      resolve({ metadata: { bookmark, fetchedRecordsCount: kvs.length } });
    }
  };
}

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

  it("should request a bounded page rather than the entire history", async () => {
    // Given
    const { ctx } = fixture(GalaChainTokenContract).registeredUsers(users.testUser1);
    const burns = await Promise.all(
      [20000, 10000].map((created) => createValidChainObject(TokenBurn, { ...nft.tokenBurn(), created }))
    );
    const spy = jest
      .spyOn(ctx.stub, "getStateByPartialCompositeKeyWithPagination")
      .mockReturnValue(pagedResponse(burns) as never);

    // When
    const results = await fetchBurns(ctx as GalaChainContext, {
      burnedBy: users.testUser1.identityKey,
      limit: 2
    });

    // Then
    expect(spy.mock.calls[0][2]).toEqual(3);
    expect(results.map((b) => b.created)).toEqual([10000, 20000]);
  });

  it("should apply the default limit when none is provided", async () => {
    // Given
    const { ctx } = fixture(GalaChainTokenContract).registeredUsers(users.testUser1);
    const spy = jest
      .spyOn(ctx.stub, "getStateByPartialCompositeKeyWithPagination")
      .mockReturnValue(pagedResponse([]) as never);

    // When
    await fetchBurns(ctx as GalaChainContext, { burnedBy: users.testUser1.identityKey });

    // Then
    expect(spy.mock.calls[0][2]).toEqual(FetchBurnsDto.DEFAULT_LIMIT + 1);
  });

  it("should fail when the query matches more burns than the limit", async () => {
    // Given
    const { ctx } = fixture(GalaChainTokenContract).registeredUsers(users.testUser1);
    const burns = await Promise.all(
      [10000, 20000, 30000].map((created) =>
        createValidChainObject(TokenBurn, { ...nft.tokenBurn(), created })
      )
    );
    jest
      .spyOn(ctx.stub, "getStateByPartialCompositeKeyWithPagination")
      .mockReturnValue(pagedResponse(burns) as never);

    // When & Then
    await expect(
      fetchBurns(ctx as GalaChainContext, { burnedBy: users.testUser1.identityKey, limit: 2 })
    ).rejects.toThrow("The query matches more than 2 burns");
  });

  it("should follow the bookmark when the peer returns a short page", async () => {
    // Given
    const { ctx } = fixture(GalaChainTokenContract).registeredUsers(users.testUser1);
    const burns = await Promise.all(
      [10000, 20000, 30000].map((created) =>
        createValidChainObject(TokenBurn, { ...nft.tokenBurn(), created })
      )
    );
    jest
      .spyOn(ctx.stub, "getStateByPartialCompositeKeyWithPagination")
      .mockReturnValueOnce(pagedResponse(burns.slice(0, 1), "after-first") as never)
      .mockReturnValueOnce(pagedResponse(burns.slice(1)) as never);

    // When
    const result = fetchBurns(ctx as GalaChainContext, { burnedBy: users.testUser1.identityKey, limit: 2 });

    // Then
    await expect(result).rejects.toThrow("The query matches more than 2 burns");
  });

  it("should reject a limit above the permitted maximum", async () => {
    // Given
    const { ctx } = fixture(GalaChainTokenContract).registeredUsers(users.testUser1);

    // When & Then
    await expect(
      fetchBurns(ctx as GalaChainContext, {
        burnedBy: users.testUser1.identityKey,
        limit: FetchBurnsDto.MAX_LIMIT + 1
      })
    ).rejects.toThrow(`${FetchBurnsDto.MAX_LIMIT} is the maximum number of results`);
  });
});

describe("fetchKnownBurnCount", () => {
  it("fails when a same-baseline history runs out exactly at the peer result limit", async () => {
    // Given
    const token = { collection: "TEST", category: "Item", type: "Potion", additionalKey: "none" };
    const fx = fixture(GalaChainTokenContract);

    // Every counter shares one baseline, so the scan never reaches a lower one and would
    // keep reading without a bound. Serialize one counter and replay it beyond the budget.
    const counter = plainToInstance(TokenBurnCounter, {
      ...token,
      timeKey: inverseTime(fx.ctx, lookbackTimeOffset),
      burnedBy: users.testUser1.identityKey,
      instance: new BigNumber(0),
      totalKnownBurnsCount: new BigNumber(0),
      created: 1,
      quantity: new BigNumber(1),
      referenceId: "ref-dense",
      epoch: "0"
    });
    const value = Buffer.from(counter.serialize());

    async function* denseHistory() {
      for (let i = 0; i < TOTAL_RESULTS_LIMIT; i += 1) {
        yield { value };
      }
    }
    fx.ctx.stub.getStateByRange = jest.fn().mockReturnValue(denseHistory());

    // When
    const count = fetchKnownBurnCount(fx.ctx, token);

    // Then
    await expect(count).rejects.toBeInstanceOf(ForbiddenError);
  });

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

  it("reconstructs correctly when a tied-time cohort has mixed baselines from cross-block commits", async () => {
    // Given
    const token = { collection: "TEST", category: "Item", type: "Potion", additionalKey: "none" };

    const fx = fixture(GalaChainTokenContract);

    const timeKey = new BigNumber(inverseTime(fx.ctx, lookbackTimeOffset))
      .plus(1000)
      .toFixed(0)
      .padStart(22, "0");

    // Two counters share created time T but were committed in different blocks.
    // The second saw the first's effect, so its baseline is higher.
    const earlyCommit = plainToInstance(TokenBurnCounter, {
      ...token,
      timeKey,
      burnedBy: users.testUser1.identityKey,
      instance: new BigNumber(1),
      totalKnownBurnsCount: new BigNumber(0),
      created: 1,
      quantity: new BigNumber(5),
      referenceId: "ref-1",
      epoch: "0"
    });
    const lateCommit = plainToInstance(TokenBurnCounter, {
      ...token,
      timeKey,
      burnedBy: users.testUser1.identityKey,
      instance: new BigNumber(2),
      totalKnownBurnsCount: new BigNumber(5),
      created: 1,
      quantity: new BigNumber(3),
      referenceId: "ref-2",
      epoch: "0"
    });

    fx.savedRangeState([earlyCommit, lateCommit]);

    // When
    const result = await fetchKnownBurnCount(fx.ctx, token);

    // Then — the higher baseline (5) already includes the lower-baseline counter's
    // quantity, so only the higher-baseline counter's own quantity is added: 5 + 3 = 8.
    expect(result.toNumber()).toEqual(8);
  });

  it("handles three-way mixed baselines across the same created time", async () => {
    // Given
    const token = { collection: "TEST", category: "Item", type: "Potion", additionalKey: "none" };

    const fx = fixture(GalaChainTokenContract);

    const timeKey = new BigNumber(inverseTime(fx.ctx, lookbackTimeOffset))
      .plus(1000)
      .toFixed(0)
      .padStart(22, "0");

    // Three counters at the same created time committed across three blocks.
    const counters = [
      { instance: 1, totalKnownBurnsCount: 0, quantity: 5 },
      { instance: 2, totalKnownBurnsCount: 5, quantity: 2 },
      { instance: 3, totalKnownBurnsCount: 7, quantity: 3 }
    ].map((c) =>
      plainToInstance(TokenBurnCounter, {
        ...token,
        timeKey,
        burnedBy: users.testUser1.identityKey,
        instance: new BigNumber(c.instance),
        totalKnownBurnsCount: new BigNumber(c.totalKnownBurnsCount),
        created: 1,
        quantity: new BigNumber(c.quantity),
        referenceId: `ref-${c.instance}`,
        epoch: "0"
      })
    );

    fx.savedRangeState(counters);

    // When
    const result = await fetchKnownBurnCount(fx.ctx, token);

    // Then — max baseline is 7, only the counter at baseline 7 adds its quantity: 7 + 3 = 10.
    expect(result.toNumber()).toEqual(10);
  });
});

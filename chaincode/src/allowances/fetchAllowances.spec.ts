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
import { AllowanceType, TokenAllowance } from "@gala-chain/api";
import { fixture, users } from "@gala-chain/test";
import { plainToInstance } from "class-transformer";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { currency } from "../testdata/index";
import { CachedKV, fabricIterable } from "../types/FabricIterable";
import { TOTAL_RESULTS_LIMIT } from "../utils";
import { fetchAllowances } from "./fetchAllowances";

describe("fetchAllowances", () => {
  test("includes created in the indexed lookup once grantedBy is also provided", async () => {
    // Given
    const { ctx } = fixture(GalaChainTokenContract).registeredUsers(users.testUser1, users.tokenHolder);
    const partialCompositeKeySpy = jest.spyOn(ctx.stub, "getCachedStateByPartialCompositeKey");

    // When
    await fetchAllowances(ctx, {
      grantedTo: users.testUser1.identityKey,
      grantedBy: users.tokenHolder.identityKey,
      collection: "TEST",
      category: "Unit",
      type: "none",
      additionalKey: "none",
      instance: "0",
      allowanceType: AllowanceType.Lock,
      created: 12345
    });

    // Then - `created` (ChainKey 8) is appended only because `grantedBy` (ChainKey 7) is present too
    const queriedAttributes = partialCompositeKeySpy.mock.calls[0]?.[1];
    expect(queriedAttributes).toHaveLength(9);
    expect(queriedAttributes?.[8]).toEqual("12345");
  });

  test("drops created from the indexed lookup when grantedBy is missing", async () => {
    // Given
    const { ctx } = fixture(GalaChainTokenContract).registeredUsers(users.testUser1, users.tokenHolder);
    const partialCompositeKeySpy = jest.spyOn(ctx.stub, "getCachedStateByPartialCompositeKey");

    // When
    await fetchAllowances(ctx, {
      grantedTo: users.testUser1.identityKey,
      collection: "TEST",
      category: "Unit",
      type: "none",
      additionalKey: "none",
      instance: "0",
      allowanceType: AllowanceType.Lock,
      created: 12345
    });

    // Then - no ChainKey position is skipped, `created` is left for in-memory filtering
    const queriedAttributes = partialCompositeKeySpy.mock.calls[0]?.[1];
    expect(queriedAttributes).toHaveLength(7);
  });

  test("still returns only the exact matching allowance when created narrows the lookup", async () => {
    // Given
    const earlierAllowance = plainToInstance(TokenAllowance, {
      ...currency.tokenAllowancePlain(1000),
      grantedTo: users.testUser1.identityKey,
      grantedBy: users.tokenHolder.identityKey,
      allowanceType: AllowanceType.Lock,
      created: 1000
    });

    const laterAllowance = plainToInstance(TokenAllowance, {
      ...currency.tokenAllowancePlain(2000),
      grantedTo: users.testUser1.identityKey,
      grantedBy: users.tokenHolder.identityKey,
      allowanceType: AllowanceType.Lock,
      created: 2000
    });

    const { ctx } = fixture(GalaChainTokenContract)
      .registeredUsers(users.testUser1, users.tokenHolder)
      .savedState(earlierAllowance, laterAllowance);

    // When
    const result = await fetchAllowances(ctx, {
      grantedTo: users.testUser1.identityKey,
      grantedBy: users.tokenHolder.identityKey,
      collection: earlierAllowance.collection,
      category: earlierAllowance.category,
      type: earlierAllowance.type,
      additionalKey: earlierAllowance.additionalKey,
      instance: earlierAllowance.instance.toFixed(),
      allowanceType: AllowanceType.Lock,
      created: 1000
    });

    // Then
    expect(result).toHaveLength(1);
    expect(result[0].created).toEqual(1000);
  });

  test(
    "throws the results limit error when rows skipped by the grantedBy filter exceed the limit",
    async () => {
      // Given
      const grantedTo = users.testUser1.identityKey;
      const matchingGrantedBy = users.tokenHolder.identityKey;

      const matchingAllowance = plainToInstance(TokenAllowance, {
        ...currency.tokenAllowancePlain(1000),
        grantedTo,
        grantedBy: matchingGrantedBy,
        allowanceType: AllowanceType.Lock,
        created: 1000
      });

      // More rows from other grantors than the shared results limit, scanned in the
      // same broad `grantedTo`-only range before the single matching row.
      const otherRowsCount = TOTAL_RESULTS_LIMIT + 5;
      const otherValue = Buffer.from("not-a-valid-allowance-record");
      const matchingValue = Buffer.from(matchingAllowance.serialize());

      let index = 0;
      const iterator: AsyncIterator<CachedKV> = {
        next: async () => {
          if (index < otherRowsCount) {
            index += 1;
            return { value: { key: `other-${index}`, value: otherValue }, done: false };
          }
          if (index === otherRowsCount) {
            index += 1;
            return { value: { key: "match-1", value: matchingValue }, done: false };
          }
          return { value: undefined as unknown as CachedKV, done: true };
        },
        return: async () => ({ value: undefined as unknown as CachedKV, done: true })
      };

      const { ctx } = fixture(GalaChainTokenContract).registeredUsers(users.testUser1, users.tokenHolder);
      ctx.stub.getCachedStateByPartialCompositeKey = () => fabricIterable(iterator);
      ctx.stub.splitCompositeKey = (key: string) => ({
        objectType: TokenAllowance.INDEX_KEY,
        attributes: [
          grantedTo,
          "TEST",
          "Unit",
          "none",
          "none",
          "0",
          AllowanceType.Lock.toString(),
          key.startsWith("match") ? matchingGrantedBy : "someone-else"
        ]
      });

      // When - a narrow grantedBy filter over a grantedTo-only indexed prefix
      const result = fetchAllowances(ctx, { grantedTo, grantedBy: matchingGrantedBy });

      // Then - the other grantors' rows are skipped but still count toward the limit,
      // so the query fails here instead of scanning past the range Fabric may cut off
      await expect(result).rejects.toThrow("Reached total results limit");
    },
    30 * 1000
  );

  test("returns the matching allowance when rows skipped by the grantedBy filter stay under the limit", async () => {
    // Given
    const grantedTo = users.testUser1.identityKey;
    const matchingGrantedBy = users.tokenHolder.identityKey;

    const matchingAllowance = plainToInstance(TokenAllowance, {
      ...currency.tokenAllowancePlain(1000),
      grantedTo,
      grantedBy: matchingGrantedBy,
      allowanceType: AllowanceType.Lock,
      created: 1000
    });

    const otherRowsCount = 5;
    const otherValue = Buffer.from("not-a-valid-allowance-record");
    const matchingValue = Buffer.from(matchingAllowance.serialize());

    let index = 0;
    const iterator: AsyncIterator<CachedKV> = {
      next: async () => {
        if (index < otherRowsCount) {
          index += 1;
          return { value: { key: `other-${index}`, value: otherValue }, done: false };
        }
        if (index === otherRowsCount) {
          index += 1;
          return { value: { key: "match-1", value: matchingValue }, done: false };
        }
        return { value: undefined as unknown as CachedKV, done: true };
      },
      return: async () => ({ value: undefined as unknown as CachedKV, done: true })
    };

    const { ctx } = fixture(GalaChainTokenContract).registeredUsers(users.testUser1, users.tokenHolder);
    ctx.stub.getCachedStateByPartialCompositeKey = () => fabricIterable(iterator);
    ctx.stub.splitCompositeKey = (key: string) => ({
      objectType: TokenAllowance.INDEX_KEY,
      attributes: [
        grantedTo,
        "TEST",
        "Unit",
        "none",
        "none",
        "0",
        AllowanceType.Lock.toString(),
        key.startsWith("match") ? matchingGrantedBy : "someone-else"
      ]
    });

    // When - a narrow grantedBy filter over a grantedTo-only indexed prefix
    const result = await fetchAllowances(ctx, { grantedTo, grantedBy: matchingGrantedBy });

    // Then - the other grantors' rows are skipped, and the scan stays under the limit
    expect(result).toHaveLength(1);
    expect(result[0].grantedBy).toEqual(matchingGrantedBy);
  });

  test("resolves eth references to the canonical alias before building the query key", async () => {
    // Given
    const allowance = plainToInstance(TokenAllowance, {
      ...currency.tokenAllowancePlain(1000),
      grantedTo: users.testUser1.identityKey,
      grantedBy: users.tokenHolder.identityKey,
      allowanceType: AllowanceType.Lock,
      created: 1000
    });

    const { ctx } = fixture(GalaChainTokenContract)
      .registeredUsers(users.testUser1, users.tokenHolder)
      .savedState(allowance);

    // When - the query supplies eth references for users stored under client aliases
    const result = await fetchAllowances(ctx, {
      grantedTo: `eth|${users.testUser1.ethAddress}`,
      grantedBy: `eth|${users.tokenHolder.ethAddress}`,
      collection: allowance.collection,
      category: allowance.category,
      type: allowance.type,
      additionalKey: allowance.additionalKey,
      instance: allowance.instance.toFixed(),
      allowanceType: AllowanceType.Lock
    });

    // Then - the record stored under the canonical alias is found
    expect(result).toHaveLength(1);
    expect(result[0].grantedTo).toEqual(users.testUser1.identityKey);
    expect(result[0].grantedBy).toEqual(users.tokenHolder.identityKey);
  });
});

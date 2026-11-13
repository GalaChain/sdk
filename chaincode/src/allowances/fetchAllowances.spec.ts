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
});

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
import { AllowanceType, TokenAllowance, TokenClaim } from "@gala-chain/api";
import { fixture, users } from "@gala-chain/test";
import BigNumber from "bignumber.js";
import { plainToInstance } from "class-transformer";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { currency } from "../testdata/index";
import { useAllowances } from "./useAllowances";

describe("useAllowances", () => {
  it("enforces a finite use count on an unlimited-quantity allowance", async () => {
    // Given - an allowance with unlimited quantity but only a single use
    const { ctx, getWrites } = fixture(GalaChainTokenContract).registeredUsers(
      users.testUser1,
      users.tokenHolder
    );

    const allowance = plainToInstance(TokenAllowance, {
      ...currency.tokenAllowancePlain(ctx.txUnixTime),
      grantedTo: users.testUser1.identityKey,
      grantedBy: users.tokenHolder.identityKey,
      allowanceType: AllowanceType.Lock,
      quantity: new BigNumber(Infinity),
      uses: new BigNumber("1"),
      usesSpent: new BigNumber("0")
    });
    delete allowance.quantitySpent;

    // When - the allowance is used once
    const first = await useAllowances(ctx, new BigNumber("50"), [allowance], AllowanceType.Lock);
    await ctx.stub.flushWrites();

    // Then - the use is counted, the allowance is marked spent, and a claim is recorded
    expect(first).toBe(true);
    expect(allowance.usesSpent).toEqual(new BigNumber("1"));
    expect(allowance.expires).toEqual(ctx.txUnixTime);
    const claimWritten = Object.keys(getWrites()).some((key) => key.includes(TokenClaim.INDEX_KEY));
    expect(claimWritten).toBe(true);

    // When & Then - a second operation is rejected because the single use is already spent
    await expect(useAllowances(ctx, new BigNumber("50"), [allowance], AllowanceType.Lock)).rejects.toThrow();
  });
});

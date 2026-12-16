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

  it("records a claim only for allowances with a finite quantity or finite uses", async () => {
    // Given
    const { ctx, getWrites } = fixture(GalaChainTokenContract).registeredUsers(
      users.testUser1,
      users.tokenHolder
    );
    const fullyUnlimited = plainToInstance(TokenAllowance, {
      ...currency.tokenAllowancePlain(ctx.txUnixTime),
      grantedTo: users.testUser1.identityKey,
      grantedBy: users.tokenHolder.identityKey,
      allowanceType: AllowanceType.Lock,
      quantity: new BigNumber(Infinity),
      quantitySpent: new BigNumber("0"),
      uses: new BigNumber(Infinity),
      usesSpent: new BigNumber("0")
    });

    // When
    const result = await useAllowances(ctx, new BigNumber("50"), [fullyUnlimited], AllowanceType.Lock);
    await ctx.stub.flushWrites();

    // Then
    expect(result).toBe(true);
    const claimWritten = Object.keys(getWrites()).some((key) => key.includes(TokenClaim.INDEX_KEY));
    expect(claimWritten).toBe(false);
  });

  it("does not charge later finite grants once an unlimited grant covers the quantity", async () => {
    // Given - an unlimited grant followed by a finite grant for the same action
    const { ctx } = fixture(GalaChainTokenContract).registeredUsers(users.testUser1, users.tokenHolder);

    const unlimited = plainToInstance(TokenAllowance, {
      ...currency.tokenAllowancePlain(ctx.txUnixTime),
      grantedTo: users.testUser1.identityKey,
      grantedBy: users.tokenHolder.identityKey,
      allowanceType: AllowanceType.Lock,
      quantity: new BigNumber(Infinity),
      quantitySpent: new BigNumber("0"),
      uses: new BigNumber(Infinity),
      usesSpent: new BigNumber("0")
    });

    const finite = plainToInstance(TokenAllowance, {
      ...currency.tokenAllowancePlain(ctx.txUnixTime),
      grantedTo: users.testUser1.identityKey,
      grantedBy: users.tokenHolder.identityKey,
      allowanceType: AllowanceType.Lock,
      quantity: new BigNumber("100"),
      quantitySpent: new BigNumber("0"),
      uses: new BigNumber("1"),
      usesSpent: new BigNumber("0")
    });

    // When - the quantity is satisfied by the unlimited grant first
    const result = await useAllowances(ctx, new BigNumber("50"), [unlimited, finite], AllowanceType.Lock);

    // Then - the finite grant is left untouched
    expect(result).toBe(true);
    expect(finite.quantitySpent).toEqual(new BigNumber("0"));
    expect(finite.usesSpent).toEqual(new BigNumber("0"));
  });

  it("continues the recorded claim sequence from the kept spent use counter", async () => {
    // Given - an allowance that a new grant merged into an earlier, now-exhausted one at the same
    // key, so its spent use counter was kept rather than reset
    const { ctx, getWrites } = fixture(GalaChainTokenContract).registeredUsers(
      users.testUser1,
      users.tokenHolder
    );

    const allowance = plainToInstance(TokenAllowance, {
      ...currency.tokenAllowancePlain(ctx.txUnixTime),
      grantedTo: users.testUser1.identityKey,
      grantedBy: users.tokenHolder.identityKey,
      allowanceType: AllowanceType.Lock,
      quantity: new BigNumber("100"),
      quantitySpent: new BigNumber("0"),
      uses: new BigNumber("6"),
      usesSpent: new BigNumber("5")
    });

    // When
    const result = await useAllowances(ctx, new BigNumber("50"), [allowance], AllowanceType.Lock);
    await ctx.stub.flushWrites();

    // Then - the claim continues the sequence instead of restarting at 1
    expect(result).toBe(true);
    const claimEntry = Object.entries(getWrites()).find(([key]) => key.includes(TokenClaim.INDEX_KEY));
    expect(claimEntry).toBeDefined();
    const [, claimValue] = claimEntry as [string, string];
    const claim = TokenClaim.deserialize(TokenClaim, claimValue);
    expect(claim.claimSequence).toEqual(new BigNumber("6"));
  });
});

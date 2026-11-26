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
import { ChainObject, FeePendingBalance, PaymentRequiredError } from "@gala-chain/api";
import { fixture, users } from "@gala-chain/test";
import BigNumber from "bignumber.js";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { GalaChainContext } from "../types";
import { payFeeFromCrossChannelAuthorization } from "./payFeeFromCrossChannelAuthorization";

describe("payFeeFromCrossChannelAuthorization", () => {
  const feeCode = "testCode";

  it("throws PaymentRequiredError when no pending balance exists", async () => {
    // Given
    const { ctx } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .registeredUsers(users.testUser1);

    // When
    const result = payFeeFromCrossChannelAuthorization(ctx, { feeCode, quantity: new BigNumber("1") });

    // Then
    await expect(result).rejects.toThrow(PaymentRequiredError);
  });

  it("propagates a pending balance read failure instead of reporting it as unfunded", async () => {
    // Given an unparseable value stored under the caller's pending balance key
    const pendingBalanceKey = ChainObject.getCompositeKeyFromParts(FeePendingBalance.INDEX_KEY, [
      users.testUser1.identityKey
    ]);

    const { ctx } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .registeredUsers(users.testUser1)
      .savedKVState({ key: pendingBalanceKey, value: "not-a-valid-chain-object" });

    // When
    const result = await payFeeFromCrossChannelAuthorization(ctx, {
      feeCode,
      quantity: new BigNumber("1")
    }).catch((e) => e);

    // Then
    expect(result).toBeInstanceOf(Error);
    expect(result).not.toBeInstanceOf(PaymentRequiredError);
  });
});

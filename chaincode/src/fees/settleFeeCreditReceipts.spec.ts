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
  ConflictError,
  FeeBalanceCreditReceipt,
  FeeReceiptStatus,
  createValidChainObject
} from "@gala-chain/api";
import { fixture, users, writesMap } from "@gala-chain/test";
import BigNumber from "bignumber.js";
import { instanceToInstance } from "class-transformer";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { GalaChainContext } from "../types";
import { settleFeeCreditReceipts } from "./settleFeeCreditReceipts";

function createReceipt(status: FeeReceiptStatus) {
  return createValidChainObject(FeeBalanceCreditReceipt, {
    year: "2024",
    month: "01",
    day: "02",
    hours: "03",
    minutes: "04",
    seconds: "05",
    creditToUser: users.testUser1.identityKey,
    txId: "tx-1",
    quantity: new BigNumber("5"),
    status
  });
}

describe("settleFeeCreditReceipts", () => {
  it("should mark an open receipt as settled", async () => {
    // Given
    const receipt = await createReceipt(FeeReceiptStatus.Open);

    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(receipt);

    // When
    await settleFeeCreditReceipts(ctx, { chainKeys: [receipt.getCompositeKey()] });
    await ctx.stub.flushWrites();

    // Then
    const expectedReceipt = instanceToInstance(receipt);
    expectedReceipt.status = FeeReceiptStatus.Settled;

    expect(getWrites()).toEqual(writesMap(expectedReceipt));
  });

  it("should leave an already settled receipt unchanged", async () => {
    // Given
    const receipt = await createReceipt(FeeReceiptStatus.Settled);

    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(receipt);

    // When
    await settleFeeCreditReceipts(ctx, { chainKeys: [receipt.getCompositeKey()] });
    await ctx.stub.flushWrites();

    // Then
    expect(getWrites()).toEqual({});
  });

  it("should reject a receipt that is not open", async () => {
    // Given
    const receipt = await createReceipt(FeeReceiptStatus.Unknown);

    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(receipt);

    // When
    const settle = settleFeeCreditReceipts(ctx, { chainKeys: [receipt.getCompositeKey()] });

    // Then
    await expect(settle).rejects.toThrow(ConflictError);
    expect(getWrites()).toEqual({});
  });
});

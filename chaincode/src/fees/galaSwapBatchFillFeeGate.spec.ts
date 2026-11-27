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
  BatchFillTokenSwapDto,
  FeeAccelerationRateType,
  FeeChannelPaymentReceipt,
  FeeCodeDefinition,
  FeeGateCodes,
  FeePendingBalance,
  FeeReceiptStatus,
  FeeThresholdUses,
  FeeUserPaymentReceipt,
  FillTokenSwapDto,
  ValidationFailedError,
  createValidChainObject
} from "@gala-chain/api";
import { fixture, users, writesMap } from "@gala-chain/test";
import BigNumber from "bignumber.js";
import { plainToInstance } from "class-transformer";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { GalaChainContext } from "../types";
import { txUnixTimeToDateIndexKeys } from "../utils";
import { galaSwapBatchFillFeeGate } from "./feeGateImplementations";

describe("galaSwapBatchFillFeeGate", () => {
  const feeCodeDefinition = createValidChainObject(FeeCodeDefinition, {
    feeCode: FeeGateCodes.SwapTokenFill,
    feeThresholdUses: new BigNumber("0"),
    feeThresholdTimePeriod: 0,
    baseQuantity: new BigNumber("4"),
    maxQuantity: new BigNumber("1000"),
    feeAccelerationRateType: FeeAccelerationRateType.Additive,
    feeAccelerationRate: new BigNumber("0"),
    isCrossChannel: true
  });

  it("sums per-fill fees into a single debit for the whole batch", async () => {
    // Given a per-fill fee of 4 and a batch of three fills
    const definition = await feeCodeDefinition;
    const userPendingBalance = await createValidChainObject(FeePendingBalance, {
      owner: users.testUser1.identityKey,
      quantity: new BigNumber("1000")
    });

    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(definition, userPendingBalance);

    const dto = {
      swapDtos: [{}, {}, {}] as FillTokenSwapDto[]
    } as BatchFillTokenSwapDto;

    const expectedUsageWrite = await createValidChainObject(FeeThresholdUses, {
      feeCode: FeeGateCodes.SwapTokenFill,
      user: users.testUser1.identityKey,
      cumulativeUses: new BigNumber("3"),
      cumulativeFeeQuantity: new BigNumber("12")
    });

    const expectedBalanceWrite = userPendingBalance.copy();
    expectedBalanceWrite.quantity = userPendingBalance.quantity.minus("12");

    const { year, month, day } = txUnixTimeToDateIndexKeys(ctx.txUnixTime);

    const expectedChannelPaymentReceipt = await createValidChainObject(FeeChannelPaymentReceipt, {
      year,
      month,
      day,
      paidByUser: users.testUser1.identityKey,
      txId: ctx.stub.getTxID(),
      feeCode: FeeGateCodes.SwapTokenFill,
      quantity: new BigNumber("12"),
      status: FeeReceiptStatus.Open
    });

    const expectedUserPaymentReceipt = plainToInstance(FeeUserPaymentReceipt, {
      openFeeCodes: [FeeGateCodes.SwapTokenFill],
      year,
      month,
      day,
      paidByUser: users.testUser1.identityKey,
      txId: ctx.stub.getTxID(),
      feeCode: FeeGateCodes.SwapTokenFill,
      quantity: new BigNumber("12"),
      status: FeeReceiptStatus.Open
    });

    // When
    await galaSwapBatchFillFeeGate(ctx, dto);
    await ctx.stub.flushWrites();

    // Then one combined debit covers all three fills, not three separate debits
    expect(getWrites()).toEqual(
      writesMap(
        expectedBalanceWrite,
        expectedChannelPaymentReceipt,
        expectedUserPaymentReceipt,
        expectedUsageWrite
      )
    );
  });

  it("rejects a batch fill fee total that exceeds the caller's maximum acceptable fee", async () => {
    // Given a per-fill fee of 4, under a maxAcceptableFee of 10, but a batch of three fills
    // summing to 12
    const definition = await feeCodeDefinition;
    const userPendingBalance = await createValidChainObject(FeePendingBalance, {
      owner: users.testUser1.identityKey,
      quantity: new BigNumber("1000")
    });

    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(definition, userPendingBalance);

    const dto = {
      swapDtos: [{}, {}, {}] as FillTokenSwapDto[],
      maxAcceptableFee: new BigNumber("10")
    } as BatchFillTokenSwapDto;

    // When
    const runGate = galaSwapBatchFillFeeGate(ctx, dto);

    // Then the gate rejects before any balance is debited or record written
    await expect(runGate).rejects.toThrow(ValidationFailedError);
    expect(getWrites()).toEqual({});
  });
});

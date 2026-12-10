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
  ChainObject,
  FeeAccelerationRateType,
  FeeChannelPaymentReceipt,
  FeeCodeDefinition,
  FeeCodeDefinitionDto,
  FeePendingBalance,
  FeeProperties,
  FeeReceiptStatus,
  FeeThresholdUses,
  FeeUserPaymentReceipt,
  PaymentRequiredError,
  ValidationFailedError,
  createValidChainObject,
  createValidSubmitDTO
} from "@gala-chain/api";
import { fixture, users, writesMap } from "@gala-chain/test";
import BigNumber from "bignumber.js";
import { instanceToInstance, plainToInstance } from "class-transformer";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { currency } from "../testdata/index";
import { GalaChainContext } from "../types";
import { txUnixTimeToDateIndexKeys } from "../utils";
import { galaFeeGate, incrementCumulativeUsesAndCalculateFee } from "./galaFeeGate";
import { galaFeePropertiesIdentifier } from "./galaFeeProperties";

describe("feeGate", () => {
  const feeCode1 = "testCode";
  const feeThreshold = new BigNumber("10");

  // Imagine an accelerating Fee Code Schedule where:
  // first 10 uses are free.
  // second 10 uses cost 1 $GALA per use.
  // beyond that, 100 $GALA per use.
  const feeCodeDefinition1 = plainToInstance(FeeCodeDefinition, {
    feeCode: feeCode1,
    feeThresholdUses: feeThreshold,
    feeThresholdTimePeriod: 0,
    baseQuantity: new BigNumber("1"),
    maxQuantity: new BigNumber(Infinity),
    maxUses: new BigNumber(Infinity),
    feeAccelerationType: FeeAccelerationRateType.CuratorDefined,
    feeAccelerationRate: new BigNumber("0"),
    isCrossChannel: true
  });

  const feeCodeDefinition2 = instanceToInstance(feeCodeDefinition1);
  feeCodeDefinition2.feeThresholdUses = feeThreshold.plus(feeThreshold);
  feeCodeDefinition2.baseQuantity = new BigNumber("100");

  const feeCodeDefinition3 = instanceToInstance(feeCodeDefinition1);
  feeCodeDefinition3.feeThresholdUses = new BigNumber(0);
  feeCodeDefinition3.feeAccelerationRateType = FeeAccelerationRateType.Multiplicative;
  feeCodeDefinition3.baseQuantity = new BigNumber("2");
  feeCodeDefinition3.feeAccelerationRate = new BigNumber("2");

  it("should proceed when existing usage is below the fee threshold", async () => {
    // Given
    const userThresholdUses = await createValidChainObject(FeeThresholdUses, {
      feeCode: feeCode1,
      user: users.testUser1.identityKey,
      cumulativeUses: feeThreshold.minus("2"),
      cumulativeFeeQuantity: new BigNumber("0")
    });

    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(feeCodeDefinition1, userThresholdUses);

    const expectedUsageWrite = instanceToInstance(userThresholdUses);
    expectedUsageWrite.cumulativeUses = userThresholdUses.cumulativeUses.plus("1");

    // When
    const result = await galaFeeGate(ctx, { feeCode: feeCode1 })
      .then(() => ctx.stub.flushWrites())
      .catch((e) => e);

    // Then
    expect(result).toEqual(undefined);
    expect(getWrites()).toEqual(writesMap(expectedUsageWrite));
  });

  it("should deduct fees from the user balance when usage meets or exceeds a fee threshold", async () => {
    // Given
    const userThresholdUses = await createValidChainObject(FeeThresholdUses, {
      feeCode: feeCode1,
      user: users.testUser1.identityKey,
      cumulativeUses: new BigNumber(feeThreshold),
      cumulativeFeeQuantity: new BigNumber("0")
    });

    const userPendingBalance = await createValidChainObject(FeePendingBalance, {
      owner: users.testUser1.identityKey,
      quantity: new BigNumber("1000")
    });

    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(feeCodeDefinition1, userThresholdUses, userPendingBalance);

    const expectedUsageWrite = instanceToInstance(userThresholdUses);
    expectedUsageWrite.cumulativeUses = userThresholdUses.cumulativeUses.plus("1");
    expectedUsageWrite.cumulativeFeeQuantity = userThresholdUses.cumulativeFeeQuantity.plus(
      feeCodeDefinition1.baseQuantity
    );

    const expectedBalanceWrite = userPendingBalance.copy();
    expectedBalanceWrite.quantity = userPendingBalance.quantity.minus(feeCodeDefinition1.baseQuantity);

    const { year, month, day } = txUnixTimeToDateIndexKeys(ctx.txUnixTime);

    const expectedChannelPaymentReceipt = await createValidChainObject(FeeChannelPaymentReceipt, {
      year,
      month,
      day,
      paidByUser: users.testUser1.identityKey,
      txId: ctx.stub.getTxID(),
      feeCode: feeCode1,
      quantity: feeCodeDefinition1.baseQuantity,
      status: FeeReceiptStatus.Open
    });

    const expectedUserPaymentReceipt = plainToInstance(FeeUserPaymentReceipt, {
      openFeeCodes: [feeCode1],
      year,
      month,
      day,
      paidByUser: users.testUser1.identityKey,
      txId: ctx.stub.getTxID(),
      feeCode: feeCode1,
      quantity: feeCodeDefinition1.baseQuantity,
      status: FeeReceiptStatus.Open
    });

    // When
    const result = await galaFeeGate(ctx, { feeCode: feeCode1 })
      .then(() => ctx.stub.flushWrites())
      .catch((e) => e);

    // Then
    expect(result).toEqual(undefined);
    expect(getWrites()).toEqual(
      writesMap(
        expectedBalanceWrite,
        expectedChannelPaymentReceipt,
        expectedUserPaymentReceipt,
        expectedUsageWrite
      )
    );
  });

  it("should reject when the calculated fee exceeds the caller's maximum acceptable fee", async () => {
    // Given
    const userThresholdUses = await createValidChainObject(FeeThresholdUses, {
      feeCode: feeCode1,
      user: users.testUser1.identityKey,
      cumulativeUses: new BigNumber(feeThreshold),
      cumulativeFeeQuantity: new BigNumber("0")
    });

    const userPendingBalance = await createValidChainObject(FeePendingBalance, {
      owner: users.testUser1.identityKey,
      quantity: new BigNumber("1000")
    });

    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(feeCodeDefinition1, userThresholdUses, userPendingBalance);

    // When
    const result = await galaFeeGate(ctx, { feeCode: feeCode1, maxAcceptableFee: new BigNumber("0") })
      .then(() => ctx.stub.flushWrites())
      .catch((e) => e);

    // Then
    expect(result).toBeInstanceOf(ValidationFailedError);
    expect(getWrites()).toEqual({});
  });

  it("should proceed when the calculated fee is within the caller's maximum acceptable fee", async () => {
    // Given
    const userThresholdUses = await createValidChainObject(FeeThresholdUses, {
      feeCode: feeCode1,
      user: users.testUser1.identityKey,
      cumulativeUses: new BigNumber(feeThreshold),
      cumulativeFeeQuantity: new BigNumber("0")
    });

    const userPendingBalance = await createValidChainObject(FeePendingBalance, {
      owner: users.testUser1.identityKey,
      quantity: new BigNumber("1000")
    });

    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(feeCodeDefinition1, userThresholdUses, userPendingBalance);

    const expectedUsageWrite = instanceToInstance(userThresholdUses);
    expectedUsageWrite.cumulativeUses = userThresholdUses.cumulativeUses.plus("1");
    expectedUsageWrite.cumulativeFeeQuantity = userThresholdUses.cumulativeFeeQuantity.plus(
      feeCodeDefinition1.baseQuantity
    );

    const expectedBalanceWrite = userPendingBalance.copy();
    expectedBalanceWrite.quantity = userPendingBalance.quantity.minus(feeCodeDefinition1.baseQuantity);

    const { year, month, day } = txUnixTimeToDateIndexKeys(ctx.txUnixTime);

    const expectedChannelPaymentReceipt = await createValidChainObject(FeeChannelPaymentReceipt, {
      year,
      month,
      day,
      paidByUser: users.testUser1.identityKey,
      txId: ctx.stub.getTxID(),
      feeCode: feeCode1,
      quantity: feeCodeDefinition1.baseQuantity,
      status: FeeReceiptStatus.Open
    });

    const expectedUserPaymentReceipt = plainToInstance(FeeUserPaymentReceipt, {
      openFeeCodes: [feeCode1],
      year,
      month,
      day,
      paidByUser: users.testUser1.identityKey,
      txId: ctx.stub.getTxID(),
      feeCode: feeCode1,
      quantity: feeCodeDefinition1.baseQuantity,
      status: FeeReceiptStatus.Open
    });

    // When
    const result = await galaFeeGate(ctx, {
      feeCode: feeCode1,
      maxAcceptableFee: feeCodeDefinition1.baseQuantity
    })
      .then(() => ctx.stub.flushWrites())
      .catch((e) => e);

    // Then
    expect(result).toEqual(undefined);
    expect(getWrites()).toEqual(
      writesMap(
        expectedBalanceWrite,
        expectedChannelPaymentReceipt,
        expectedUserPaymentReceipt,
        expectedUsageWrite
      )
    );
  });

  it("should increase cost per use if additional FeeCodeDefinition tiers are defined", async () => {
    // Given
    const cumulativeUses = new BigNumber(feeCodeDefinition2.feeThresholdUses).minus("1");
    const cumulativePaid = cumulativeUses
      .minus(feeCodeDefinition1.feeThresholdUses)
      .times(feeCodeDefinition1.baseQuantity);

    const userThresholdUses = await createValidChainObject(FeeThresholdUses, {
      feeCode: feeCode1,
      user: users.testUser1.identityKey,
      cumulativeUses: cumulativeUses,
      cumulativeFeeQuantity: cumulativePaid
    });

    const userPendingBalance = await createValidChainObject(FeePendingBalance, {
      owner: users.testUser1.identityKey,
      quantity: new BigNumber("1000")
    });

    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(feeCodeDefinition1, feeCodeDefinition2, userThresholdUses, userPendingBalance);

    const expectedUsageWrite = instanceToInstance(userThresholdUses);
    expectedUsageWrite.cumulativeUses = userThresholdUses.cumulativeUses.plus("1");
    expectedUsageWrite.cumulativeFeeQuantity = userThresholdUses.cumulativeFeeQuantity.plus(
      feeCodeDefinition2.baseQuantity
    );

    const expectedBalanceWrite = instanceToInstance(userPendingBalance);
    expectedBalanceWrite.quantity = userPendingBalance.quantity.minus(feeCodeDefinition2.baseQuantity);

    const { year, month, day } = txUnixTimeToDateIndexKeys(ctx.txUnixTime);

    const expectedChannelPaymentReceipt = plainToInstance(FeeChannelPaymentReceipt, {
      year,
      month,
      day,
      paidByUser: users.testUser1.identityKey,
      txId: ctx.stub.getTxID(),
      feeCode: feeCode1,
      quantity: feeCodeDefinition2.baseQuantity,
      status: FeeReceiptStatus.Open
    });

    const expectedUserPaymentReceipt = plainToInstance(FeeUserPaymentReceipt, {
      openFeeCodes: [feeCode1],
      year,
      month,
      day,
      paidByUser: users.testUser1.identityKey,
      txId: ctx.stub.getTxID(),
      feeCode: feeCode1,
      quantity: feeCodeDefinition2.baseQuantity,
      status: FeeReceiptStatus.Open
    });

    // When
    const result = await galaFeeGate(ctx, { feeCode: feeCode1 })
      .then(() => ctx.stub.flushWrites())
      .catch((e) => e);

    // Then
    expect(result).toEqual(undefined);
    expect(getWrites()).toEqual(
      writesMap(
        expectedBalanceWrite,
        expectedChannelPaymentReceipt,
        expectedUserPaymentReceipt,
        expectedUsageWrite
      )
    );
  });

  it("should charge Multiplicative fee amount", async () => {
    // Given
    const userThresholdUses = await createValidChainObject(FeeThresholdUses, {
      feeCode: feeCode1,
      user: users.testUser1.identityKey,
      cumulativeUses: new BigNumber("3"),
      cumulativeFeeQuantity: new BigNumber("0")
    });

    const userPendingBalance = await createValidChainObject(FeePendingBalance, {
      owner: users.testUser1.identityKey,
      quantity: new BigNumber("10000")
    });

    // baseQuantity * (feeAccelerationRate * (chargeableUses + 1)) = expectedFeeAmount
    // the threshold is 0 and this is use 4, so chargeableUses is 4: 2 * (2 * 5) = 20
    const expectedFeeAmount = feeCodeDefinition3.baseQuantity.multipliedBy(
      feeCodeDefinition3.feeAccelerationRate.multipliedBy(userThresholdUses.cumulativeUses.plus("2"))
    );

    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(feeCodeDefinition3, userThresholdUses, userPendingBalance);

    const expectedUsageWrite = instanceToInstance(userThresholdUses);
    expectedUsageWrite.cumulativeUses = userThresholdUses.cumulativeUses.plus("1");
    expectedUsageWrite.cumulativeFeeQuantity = expectedFeeAmount;

    const expectedBalanceWrite = instanceToInstance(userPendingBalance);
    expectedBalanceWrite.quantity = userPendingBalance.quantity.minus(expectedFeeAmount);

    const { year, month, day } = txUnixTimeToDateIndexKeys(ctx.txUnixTime);

    const expectedChannelPaymentReceipt = plainToInstance(FeeChannelPaymentReceipt, {
      year,
      month,
      day,
      paidByUser: users.testUser1.identityKey,
      txId: ctx.stub.getTxID(),
      feeCode: feeCode1,
      quantity: expectedFeeAmount,
      status: FeeReceiptStatus.Open
    });

    const expectedUserPaymentReceipt = plainToInstance(FeeUserPaymentReceipt, {
      openFeeCodes: [feeCode1],
      year,
      month,
      day,
      paidByUser: users.testUser1.identityKey,
      txId: ctx.stub.getTxID(),
      feeCode: feeCode1,
      quantity: expectedFeeAmount,
      status: FeeReceiptStatus.Open
    });

    // When
    const result = await galaFeeGate(ctx, { feeCode: feeCode1 })
      .then(() => ctx.stub.flushWrites())
      .catch((e) => e);

    // Then
    expect(result).toEqual(undefined);
    expect(getWrites()).toEqual(
      writesMap(
        expectedBalanceWrite,
        expectedChannelPaymentReceipt,
        expectedUserPaymentReceipt,
        expectedUsageWrite
      )
    );
  });

  it("should charge Exponential fee amount", async () => {
    // Given
    feeCodeDefinition3.feeAccelerationRateType = FeeAccelerationRateType.Exponential;

    const userThresholdUses = await createValidChainObject(FeeThresholdUses, {
      feeCode: feeCode1,
      user: users.testUser1.identityKey,
      cumulativeUses: new BigNumber("3"),
      cumulativeFeeQuantity: new BigNumber("0")
    });

    const userPendingBalance = await createValidChainObject(FeePendingBalance, {
      owner: users.testUser1.identityKey,
      quantity: new BigNumber("10000")
    });

    // baseQuantity * (feeAccelerationRate ^ (cumulativeUses + 1)) = expectedFeeAmount
    // 2 * (2^4) = 32
    const expectedFeeAmount = feeCodeDefinition3.baseQuantity.multipliedBy(
      Math.pow(
        feeCodeDefinition3.feeAccelerationRate.toNumber(),
        userThresholdUses.cumulativeUses.plus("1").toNumber()
      )
    );

    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(feeCodeDefinition3, userThresholdUses, userPendingBalance);

    const expectedUsageWrite = instanceToInstance(userThresholdUses);
    expectedUsageWrite.cumulativeUses = userThresholdUses.cumulativeUses.plus("1");
    expectedUsageWrite.cumulativeFeeQuantity = expectedFeeAmount;

    const expectedBalanceWrite = instanceToInstance(userPendingBalance);
    expectedBalanceWrite.quantity = userPendingBalance.quantity.minus(expectedFeeAmount);

    const { year, month, day } = txUnixTimeToDateIndexKeys(ctx.txUnixTime);

    const expectedChannelPaymentReceipt = plainToInstance(FeeChannelPaymentReceipt, {
      year,
      month,
      day,
      paidByUser: users.testUser1.identityKey,
      txId: ctx.stub.getTxID(),
      feeCode: feeCode1,
      quantity: expectedFeeAmount,
      status: FeeReceiptStatus.Open
    });

    const expectedUserPaymentReceipt = plainToInstance(FeeUserPaymentReceipt, {
      openFeeCodes: [feeCode1],
      year,
      month,
      day,
      paidByUser: users.testUser1.identityKey,
      txId: ctx.stub.getTxID(),
      feeCode: feeCode1,
      quantity: expectedFeeAmount,
      status: FeeReceiptStatus.Open
    });

    // When
    const result = await galaFeeGate(ctx, { feeCode: feeCode1 })
      .then(() => ctx.stub.flushWrites())
      .catch((e) => e);

    // Then
    expect(result).toEqual(undefined);
    expect(getWrites()).toEqual(
      writesMap(
        expectedBalanceWrite,
        expectedChannelPaymentReceipt,
        expectedUserPaymentReceipt,
        expectedUsageWrite
      )
    );
  });

  it("should charge Logarithmic fee amount", async () => {
    // Given
    feeCodeDefinition3.feeAccelerationRateType = FeeAccelerationRateType.Logarithmic;

    const userThresholdUses = await createValidChainObject(FeeThresholdUses, {
      feeCode: feeCode1,
      user: users.testUser1.identityKey,
      cumulativeUses: new BigNumber("3"),
      cumulativeFeeQuantity: new BigNumber("0")
    });

    const userPendingBalance = await createValidChainObject(FeePendingBalance, {
      owner: users.testUser1.identityKey,
      quantity: new BigNumber("10000")
    });

    // baseQuantity + log(feeAccelerationRate * (cumulativeUses + 1)) = expectedFeeAmount
    // 2 + log(2*4) = 4.0794415416798357
    const expectedFeeAmount = feeCodeDefinition3.baseQuantity
      .plus(
        Math.log(
          userThresholdUses.cumulativeUses
            .plus("1")
            .multipliedBy(feeCodeDefinition3.feeAccelerationRate)
            .toNumber()
        )
      )
      .decimalPlaces(FeeCodeDefinition.DECIMAL_PRECISION);

    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(feeCodeDefinition3, userThresholdUses, userPendingBalance);

    const expectedUsageWrite = instanceToInstance(userThresholdUses);
    expectedUsageWrite.cumulativeUses = userThresholdUses.cumulativeUses.plus("1");
    expectedUsageWrite.cumulativeFeeQuantity = expectedFeeAmount;

    const expectedBalanceWrite = instanceToInstance(userPendingBalance);
    expectedBalanceWrite.quantity = userPendingBalance.quantity.minus(expectedFeeAmount);

    const { year, month, day } = txUnixTimeToDateIndexKeys(ctx.txUnixTime);

    const expectedChannelPaymentReceipt = plainToInstance(FeeChannelPaymentReceipt, {
      year,
      month,
      day,
      paidByUser: users.testUser1.identityKey,
      txId: ctx.stub.getTxID(),
      feeCode: feeCode1,
      quantity: expectedFeeAmount,
      status: FeeReceiptStatus.Open
    });

    const expectedUserPaymentReceipt = plainToInstance(FeeUserPaymentReceipt, {
      openFeeCodes: [feeCode1],
      year,
      month,
      day,
      paidByUser: users.testUser1.identityKey,
      txId: ctx.stub.getTxID(),
      feeCode: feeCode1,
      quantity: expectedFeeAmount,
      status: FeeReceiptStatus.Open
    });

    // When
    const result = await galaFeeGate(ctx, { feeCode: feeCode1 })
      .then(() => ctx.stub.flushWrites())
      .catch((e) => e);

    // Then
    expect(result).toEqual(undefined);
    expect(getWrites()).toEqual(
      writesMap(
        expectedBalanceWrite,
        expectedChannelPaymentReceipt,
        expectedUserPaymentReceipt,
        expectedUsageWrite
      )
    );
  });

  it("should fail the transaction if the user has no pending balance for chain fees", async () => {
    // Given
    const cumulativeUses = new BigNumber(feeCodeDefinition2.feeThresholdUses).minus("1");
    const cumulativePaid = cumulativeUses
      .minus(feeCodeDefinition1.feeThresholdUses)
      .times(feeCodeDefinition1.baseQuantity);

    const userThresholdUses = await createValidChainObject(FeeThresholdUses, {
      feeCode: feeCode1,
      user: users.testUser1.identityKey,
      cumulativeUses: cumulativeUses,
      cumulativeFeeQuantity: cumulativePaid
    });

    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(feeCodeDefinition1, feeCodeDefinition2, userThresholdUses);

    const expectedErrorMessage =
      `Payment Required: Transaction requires fee of ` +
      `${feeCodeDefinition2.baseQuantity.toString()}. ` +
      `FeePendingBalance not found on chain for user: ${users.testUser1.identityKey}`;

    // When
    const result = await galaFeeGate(ctx, { feeCode: feeCode1 }).catch((e) => e);

    // Then
    expect(result).toEqual(
      new PaymentRequiredError(expectedErrorMessage, {
        paymentRequired: feeCodeDefinition2.baseQuantity.toString()
      })
    );
    expect(getWrites()).toEqual({});
  });

  it("should fail the transaction if pending balance is less than required fees", async () => {
    // Given
    const cumulativeUses = new BigNumber(feeCodeDefinition2.feeThresholdUses).minus("1");
    const cumulativePaid = cumulativeUses
      .minus(feeCodeDefinition1.feeThresholdUses)
      .times(feeCodeDefinition1.baseQuantity);

    const userThresholdUses = await createValidChainObject(FeeThresholdUses, {
      feeCode: feeCode1,
      user: users.testUser1.identityKey,
      cumulativeUses: cumulativeUses,
      cumulativeFeeQuantity: cumulativePaid
    });

    const userPendingBalance = await createValidChainObject(FeePendingBalance, {
      owner: users.testUser1.identityKey,
      quantity: new BigNumber(feeCodeDefinition2.baseQuantity).minus("1")
    });

    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(feeCodeDefinition1, feeCodeDefinition2, userThresholdUses, userPendingBalance);

    const expectedErrorMessage =
      `Payment Required: Transaction requires fee of ` +
      `${feeCodeDefinition2.baseQuantity.toString()}.  ` +
      `User balance: ${userPendingBalance.quantity.toString()}`;

    // When
    const result = await galaFeeGate(ctx, { feeCode: feeCode1 }).catch((e) => e);

    // Then
    expect(result).toEqual(
      new PaymentRequiredError(expectedErrorMessage, {
        payload: new BigNumber(feeCodeDefinition2.baseQuantity).minus("1").toString()
      })
    );
    expect(getWrites()).toEqual({});
  });

  it("should not prevent user actions if FeeCodeDefinitions are not on chain", async () => {
    // Given
    const cumulativeUses = new BigNumber(feeCodeDefinition2.feeThresholdUses).minus("1");
    const cumulativePaid = cumulativeUses
      .minus(feeCodeDefinition1.feeThresholdUses)
      .times(feeCodeDefinition1.baseQuantity);

    const userThresholdUses = await createValidChainObject(FeeThresholdUses, {
      feeCode: feeCode1,
      user: users.testUser1.identityKey,
      cumulativeUses: cumulativeUses,
      cumulativeFeeQuantity: cumulativePaid
    });

    const userPendingBalance = await createValidChainObject(FeePendingBalance, {
      owner: users.testUser1.identityKey,
      quantity: new BigNumber(feeCodeDefinition2.baseQuantity).minus("1")
    });

    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(userThresholdUses, userPendingBalance);

    const expectedUsageWrite = instanceToInstance(userThresholdUses);
    expectedUsageWrite.cumulativeUses = userThresholdUses.cumulativeUses.plus("1");

    // When
    const result = await galaFeeGate(ctx, { feeCode: feeCode1 })
      .then(() => ctx.stub.flushWrites())
      .catch((e) => e);

    // Then
    expect(result).toEqual(undefined);
    expect(getWrites()).toEqual(writesMap(expectedUsageWrite));
  });

  it("should propagate a usage read failure instead of resetting usage to a first use", async () => {
    // Given
    const useThresholdChainKey = ChainObject.getCompositeKeyFromParts(FeeThresholdUses.INDEX_KEY, [
      feeCode1,
      users.testUser1.identityKey
    ]);

    const userPendingBalance = await createValidChainObject(FeePendingBalance, {
      owner: users.testUser1.identityKey,
      quantity: new BigNumber("1000")
    });

    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(feeCodeDefinition1, userPendingBalance)
      // Store unparseable data under the usage key so the read fails with a non-absence error.
      .savedKVState({ key: useThresholdChainKey, value: "not-a-valid-chain-object" });

    // When
    const result = await galaFeeGate(ctx, { feeCode: feeCode1 })
      .then(() => ctx.stub.flushWrites())
      .catch((e) => e);

    // Then
    expect(result).toBeInstanceOf(Error);
    expect(getWrites()).toEqual({});
  });

  it("should reject a negative fee acceleration rate", async () => {
    const definition = {
      feeCode: feeCode1,
      feeThresholdUses: new BigNumber("0"),
      feeThresholdTimePeriod: 0,
      baseQuantity: new BigNumber("1"),
      maxQuantity: new BigNumber("10"),
      feeAccelerationRateType: FeeAccelerationRateType.Additive,
      feeAccelerationRate: new BigNumber("-1")
    };

    await expect(createValidChainObject(FeeCodeDefinition, definition)).rejects.toThrow(/non-negative/);
    await expect(createValidSubmitDTO(FeeCodeDefinitionDto, definition)).rejects.toThrow(/non-negative/);
  });

  it("should charge a multiplicative tier at its threshold", async () => {
    const definition = plainToInstance(FeeCodeDefinition, {
      feeCode: feeCode1,
      feeThresholdUses: new BigNumber("10"),
      feeThresholdTimePeriod: 0,
      baseQuantity: new BigNumber("5"),
      maxQuantity: new BigNumber("1000"),
      feeAccelerationRateType: FeeAccelerationRateType.Multiplicative,
      feeAccelerationRate: new BigNumber("2"),
      isCrossChannel: true
    });

    const userThresholdUses = await createValidChainObject(FeeThresholdUses, {
      feeCode: feeCode1,
      user: users.testUser1.identityKey,
      cumulativeUses: new BigNumber("9"),
      cumulativeFeeQuantity: new BigNumber("0")
    });

    const userPendingBalance = await createValidChainObject(FeePendingBalance, {
      owner: users.testUser1.identityKey,
      quantity: new BigNumber("1000")
    });

    const expectedFeeAmount = new BigNumber("10");

    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(definition, userThresholdUses, userPendingBalance);

    const { year, month, day } = txUnixTimeToDateIndexKeys(ctx.txUnixTime);

    const result = await galaFeeGate(ctx, { feeCode: feeCode1 })
      .then(() => ctx.stub.flushWrites())
      .catch((e) => e);

    const expectedUsageWrite = instanceToInstance(userThresholdUses);
    expectedUsageWrite.cumulativeUses = new BigNumber("10");
    expectedUsageWrite.cumulativeFeeQuantity = expectedFeeAmount;

    const expectedBalanceWrite = instanceToInstance(userPendingBalance);
    expectedBalanceWrite.quantity = userPendingBalance.quantity.minus(expectedFeeAmount);

    const expectedChannelPaymentReceipt = plainToInstance(FeeChannelPaymentReceipt, {
      year,
      month,
      day,
      paidByUser: users.testUser1.identityKey,
      txId: ctx.stub.getTxID(),
      feeCode: feeCode1,
      quantity: expectedFeeAmount,
      status: FeeReceiptStatus.Open
    });

    const expectedUserPaymentReceipt = plainToInstance(FeeUserPaymentReceipt, {
      openFeeCodes: [feeCode1],
      year,
      month,
      day,
      paidByUser: users.testUser1.identityKey,
      txId: ctx.stub.getTxID(),
      feeCode: feeCode1,
      quantity: expectedFeeAmount,
      status: FeeReceiptStatus.Open
    });

    expect(result).toEqual(undefined);
    expect(expectedFeeAmount.isGreaterThan(0)).toBe(true);
    expect(getWrites()).toEqual(
      writesMap(
        expectedBalanceWrite,
        expectedChannelPaymentReceipt,
        expectedUserPaymentReceipt,
        expectedUsageWrite
      )
    );
  });

  it("routes payment by the reached tier, not the lowest tier", async () => {
    // Given
    const lowerTier = plainToInstance(FeeCodeDefinition, {
      feeCode: feeCode1,
      feeThresholdUses: new BigNumber("0"),
      feeThresholdTimePeriod: 0,
      baseQuantity: new BigNumber("1"),
      maxQuantity: new BigNumber("1000"),
      feeAccelerationRateType: FeeAccelerationRateType.Additive,
      feeAccelerationRate: new BigNumber("0"),
      isCrossChannel: false
    });

    const higherTier = plainToInstance(FeeCodeDefinition, {
      feeCode: feeCode1,
      feeThresholdUses: new BigNumber("10"),
      feeThresholdTimePeriod: 0,
      baseQuantity: new BigNumber("10"),
      maxQuantity: new BigNumber("1000"),
      feeAccelerationRateType: FeeAccelerationRateType.Additive,
      feeAccelerationRate: new BigNumber("0"),
      isCrossChannel: true
    });

    const userThresholdUses = await createValidChainObject(FeeThresholdUses, {
      feeCode: feeCode1,
      user: users.testUser1.identityKey,
      cumulativeUses: new BigNumber("9"),
      cumulativeFeeQuantity: new BigNumber("0")
    });

    const userPendingBalance = await createValidChainObject(FeePendingBalance, {
      owner: users.testUser1.identityKey,
      quantity: new BigNumber("1000")
    });

    const expectedFeeAmount = higherTier.baseQuantity;

    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(lowerTier, higherTier, userThresholdUses, userPendingBalance);

    const { year, month, day } = txUnixTimeToDateIndexKeys(ctx.txUnixTime);

    // When
    const result = await galaFeeGate(ctx, { feeCode: feeCode1 })
      .then(() => ctx.stub.flushWrites())
      .catch((e) => e);

    // Then
    const expectedUsageWrite = instanceToInstance(userThresholdUses);
    expectedUsageWrite.cumulativeUses = new BigNumber("10");
    expectedUsageWrite.cumulativeFeeQuantity = expectedFeeAmount;

    const expectedBalanceWrite = instanceToInstance(userPendingBalance);
    expectedBalanceWrite.quantity = userPendingBalance.quantity.minus(expectedFeeAmount);

    const expectedChannelPaymentReceipt = plainToInstance(FeeChannelPaymentReceipt, {
      year,
      month,
      day,
      paidByUser: users.testUser1.identityKey,
      txId: ctx.stub.getTxID(),
      feeCode: feeCode1,
      quantity: expectedFeeAmount,
      status: FeeReceiptStatus.Open
    });

    const expectedUserPaymentReceipt = plainToInstance(FeeUserPaymentReceipt, {
      openFeeCodes: [feeCode1],
      year,
      month,
      day,
      paidByUser: users.testUser1.identityKey,
      txId: ctx.stub.getTxID(),
      feeCode: feeCode1,
      quantity: expectedFeeAmount,
      status: FeeReceiptStatus.Open
    });

    expect(result).toEqual(undefined);
    expect(getWrites()).toEqual(
      writesMap(
        expectedBalanceWrite,
        expectedChannelPaymentReceipt,
        expectedUserPaymentReceipt,
        expectedUsageWrite
      )
    );
  });

  it("rejects a cross-channel fee finer than the payment token before debiting pending balance", async () => {
    // Given
    const feeToken = currency.tokenClass();
    feeToken.decimals = 2;

    const feeProperties = plainToInstance(FeeProperties, {
      id: galaFeePropertiesIdentifier,
      ...currency.tokenClassKeyPlain(),
      instance: new BigNumber(0)
    });

    // Additive tier with a zero rate charges its baseQuantity of 0.004 on every use. The gate
    // keeps that at three decimals, more than the two-decimal payment token supports.
    const overPreciseDefinition = plainToInstance(FeeCodeDefinition, {
      feeCode: feeCode1,
      feeThresholdUses: new BigNumber("0"),
      feeThresholdTimePeriod: 0,
      baseQuantity: new BigNumber("0.004"),
      maxQuantity: new BigNumber("0"),
      feeAccelerationRateType: FeeAccelerationRateType.Additive,
      feeAccelerationRate: new BigNumber("0"),
      isCrossChannel: true
    });

    const userThresholdUses = await createValidChainObject(FeeThresholdUses, {
      feeCode: feeCode1,
      user: users.testUser1.identityKey,
      cumulativeUses: new BigNumber("5"),
      cumulativeFeeQuantity: new BigNumber("0")
    });

    const userPendingBalance = await createValidChainObject(FeePendingBalance, {
      owner: users.testUser1.identityKey,
      quantity: new BigNumber("1000")
    });

    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(feeProperties, feeToken, overPreciseDefinition, userThresholdUses, userPendingBalance);

    // When
    const result = await galaFeeGate(ctx, { feeCode: feeCode1 })
      .then(() => ctx.stub.flushWrites())
      .catch((e) => e);

    // Then
    expect(result).toBeInstanceOf(ValidationFailedError);
    expect(getWrites()).toEqual({});
  });

  it.each(["2", "0.5"])(
    "should charge a logarithmic tier at its threshold with acceleration rate %s",
    async (feeAccelerationRate) => {
      const definition = plainToInstance(FeeCodeDefinition, {
        feeCode: feeCode1,
        feeThresholdUses: new BigNumber("10"),
        feeThresholdTimePeriod: 0,
        baseQuantity: new BigNumber("2"),
        maxQuantity: new BigNumber("1000"),
        feeAccelerationRateType: FeeAccelerationRateType.Logarithmic,
        feeAccelerationRate: new BigNumber(feeAccelerationRate),
        isCrossChannel: true
      });

      const userThresholdUses = await createValidChainObject(FeeThresholdUses, {
        feeCode: feeCode1,
        user: users.testUser1.identityKey,
        cumulativeUses: new BigNumber("9"),
        cumulativeFeeQuantity: new BigNumber("0")
      });

      const userPendingBalance = await createValidChainObject(FeePendingBalance, {
        owner: users.testUser1.identityKey,
        quantity: new BigNumber("1000")
      });

      const expectedFeeAmount = BigNumber.maximum(
        definition.baseQuantity,
        definition.baseQuantity.plus(Math.log(Number(feeAccelerationRate)))
      ).decimalPlaces(FeeCodeDefinition.DECIMAL_PRECISION);

      const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
        .callingUser(users.testUser1)
        .savedState(definition, userThresholdUses, userPendingBalance);

      const { year, month, day } = txUnixTimeToDateIndexKeys(ctx.txUnixTime);

      const result = await galaFeeGate(ctx, { feeCode: feeCode1 })
        .then(() => ctx.stub.flushWrites())
        .catch((e) => e);

      const expectedUsageWrite = instanceToInstance(userThresholdUses);
      expectedUsageWrite.cumulativeUses = new BigNumber("10");
      expectedUsageWrite.cumulativeFeeQuantity = expectedFeeAmount;

      const expectedBalanceWrite = instanceToInstance(userPendingBalance);
      expectedBalanceWrite.quantity = userPendingBalance.quantity.minus(expectedFeeAmount);

      const expectedChannelPaymentReceipt = plainToInstance(FeeChannelPaymentReceipt, {
        year,
        month,
        day,
        paidByUser: users.testUser1.identityKey,
        txId: ctx.stub.getTxID(),
        feeCode: feeCode1,
        quantity: expectedFeeAmount,
        status: FeeReceiptStatus.Open
      });

      const expectedUserPaymentReceipt = plainToInstance(FeeUserPaymentReceipt, {
        openFeeCodes: [feeCode1],
        year,
        month,
        day,
        paidByUser: users.testUser1.identityKey,
        txId: ctx.stub.getTxID(),
        feeCode: feeCode1,
        quantity: expectedFeeAmount,
        status: FeeReceiptStatus.Open
      });

      expect(result).toEqual(undefined);
      expect(expectedFeeAmount.isFinite()).toBe(true);
      expect(expectedFeeAmount.isGreaterThan(0)).toBe(true);
      expect(getWrites()).toEqual(
        writesMap(
          expectedBalanceWrite,
          expectedChannelPaymentReceipt,
          expectedUserPaymentReceipt,
          expectedUsageWrite
        )
      );
    }
  );

  it("caps a non-finite accelerated fee at maxQuantity", async () => {
    const definition = plainToInstance(FeeCodeDefinition, {
      feeCode: feeCode1,
      feeThresholdUses: new BigNumber("0"),
      feeThresholdTimePeriod: 0,
      baseQuantity: new BigNumber("1"),
      maxQuantity: new BigNumber("10"),
      feeAccelerationRateType: FeeAccelerationRateType.Exponential,
      feeAccelerationRate: new BigNumber("10"),
      isCrossChannel: true
    });

    const userThresholdUses = await createValidChainObject(FeeThresholdUses, {
      feeCode: feeCode1,
      user: users.testUser1.identityKey,
      cumulativeUses: new BigNumber("399"),
      cumulativeFeeQuantity: new BigNumber("0")
    });

    const userPendingBalance = await createValidChainObject(FeePendingBalance, {
      owner: users.testUser1.identityKey,
      quantity: new BigNumber("100")
    });

    const expectedFeeAmount = new BigNumber("10");

    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(definition, userThresholdUses, userPendingBalance);

    const { year, month, day } = txUnixTimeToDateIndexKeys(ctx.txUnixTime);

    const result = await galaFeeGate(ctx, { feeCode: feeCode1 })
      .then(() => ctx.stub.flushWrites())
      .catch((e) => e);

    const expectedUsageWrite = instanceToInstance(userThresholdUses);
    expectedUsageWrite.cumulativeUses = new BigNumber("400");
    expectedUsageWrite.cumulativeFeeQuantity = expectedFeeAmount;

    const expectedBalanceWrite = instanceToInstance(userPendingBalance);
    expectedBalanceWrite.quantity = userPendingBalance.quantity.minus(expectedFeeAmount);

    const expectedChannelPaymentReceipt = plainToInstance(FeeChannelPaymentReceipt, {
      year,
      month,
      day,
      paidByUser: users.testUser1.identityKey,
      txId: ctx.stub.getTxID(),
      feeCode: feeCode1,
      quantity: expectedFeeAmount,
      status: FeeReceiptStatus.Open
    });

    const expectedUserPaymentReceipt = plainToInstance(FeeUserPaymentReceipt, {
      openFeeCodes: [feeCode1],
      year,
      month,
      day,
      paidByUser: users.testUser1.identityKey,
      txId: ctx.stub.getTxID(),
      feeCode: feeCode1,
      quantity: expectedFeeAmount,
      status: FeeReceiptStatus.Open
    });

    expect(result).toEqual(undefined);
    expect(getWrites()).toEqual(
      writesMap(
        expectedBalanceWrite,
        expectedChannelPaymentReceipt,
        expectedUserPaymentReceipt,
        expectedUsageWrite
      )
    );
  });

  it.each([
    ["before", 8, 0],
    ["at", 9, 10],
    ["one use after", 10, 20],
    ["two uses after", 11, 30]
  ])("charges a multiplicative tier %s its threshold", (_where, previousUses, expectedFee) => {
    // Given
    const definition = plainToInstance(FeeCodeDefinition, {
      feeCode: feeCode1,
      feeThresholdUses: new BigNumber("10"),
      feeThresholdTimePeriod: 0,
      baseQuantity: new BigNumber("5"),
      maxQuantity: new BigNumber("1000"),
      feeAccelerationRateType: FeeAccelerationRateType.Multiplicative,
      feeAccelerationRate: new BigNumber("2")
    });
    const uses = plainToInstance(FeeThresholdUses, {
      feeCode: feeCode1,
      user: users.testUser1.identityKey,
      cumulativeUses: new BigNumber(previousUses),
      cumulativeFeeQuantity: new BigNumber("0")
    });

    // When
    const result = incrementCumulativeUsesAndCalculateFee([definition], uses);

    // Then
    expect(result.feeAmount.toNumber()).toEqual(expectedFee);
  });

  it.each([
    [
      "an exponential fee whose rate alone exceeds the overflow bound",
      "0.00000001",
      "1e19",
      "1e12",
      1,
      "1e11"
    ],
    ["a logarithmic fee just above a rounding boundary", "1", "1.00000000500000001251", "0", 2, "1.00000001"]
  ])("charges the exact amount for %s", (_case, base, rate, cap, typeIndex, expectedFee) => {
    // Given
    const definition = plainToInstance(FeeCodeDefinition, {
      feeCode: feeCode1,
      feeThresholdUses: new BigNumber("0"),
      feeThresholdTimePeriod: 0,
      baseQuantity: new BigNumber(base),
      maxQuantity: new BigNumber(cap),
      feeAccelerationRateType: [FeeAccelerationRateType.Exponential, FeeAccelerationRateType.Logarithmic][
        typeIndex - 1
      ],
      feeAccelerationRate: new BigNumber(rate)
    });
    const uses = plainToInstance(FeeThresholdUses, {
      feeCode: feeCode1,
      user: users.testUser1.identityKey,
      cumulativeUses: new BigNumber("0"),
      cumulativeFeeQuantity: new BigNumber("0")
    });

    // When
    const result = incrementCumulativeUsesAndCalculateFee([definition], uses);

    // Then
    expect(result.feeAmount.toFixed()).toEqual(new BigNumber(expectedFee).toFixed());
  });

  it.each([
    ["8", Math.log(8)],
    ["1e30", Math.log(1e30)],
    ["0.5", 0]
  ])("matches the native logarithm for a logarithmic argument of %s", (rate, nativeLog) => {
    // Given
    const definition = plainToInstance(FeeCodeDefinition, {
      feeCode: feeCode1,
      feeThresholdUses: new BigNumber("0"),
      feeThresholdTimePeriod: 0,
      baseQuantity: new BigNumber("2"),
      maxQuantity: new BigNumber("0"),
      feeAccelerationRateType: FeeAccelerationRateType.Logarithmic,
      feeAccelerationRate: new BigNumber(rate)
    });
    const uses = plainToInstance(FeeThresholdUses, {
      feeCode: feeCode1,
      user: users.testUser1.identityKey,
      cumulativeUses: new BigNumber("0"),
      cumulativeFeeQuantity: new BigNumber("0")
    });

    // When
    const result = incrementCumulativeUsesAndCalculateFee([definition], uses);

    // Then
    const expected = new BigNumber(2)
      .plus(Math.max(nativeLog, 0))
      .decimalPlaces(FeeCodeDefinition.DECIMAL_PRECISION);
    expect(result.feeAmount.toFixed()).toEqual(expected.toFixed());
  });

  it("stops the calculated fee at maxQuantity", () => {
    const definition = plainToInstance(FeeCodeDefinition, {
      feeCode: feeCode1,
      feeThresholdUses: new BigNumber("0"),
      feeThresholdTimePeriod: 0,
      baseQuantity: new BigNumber("5"),
      maxQuantity: new BigNumber("6"),
      feeAccelerationRateType: FeeAccelerationRateType.Additive,
      feeAccelerationRate: new BigNumber("2")
    });
    const uses = plainToInstance(FeeThresholdUses, {
      feeCode: feeCode1,
      user: users.testUser1.identityKey,
      cumulativeUses: new BigNumber("10"),
      cumulativeFeeQuantity: new BigNumber("0")
    });

    const result = incrementCumulativeUsesAndCalculateFee([definition], uses);

    expect(result.feeAmount.isEqualTo(6)).toBe(true);
  });

  it("keeps the fee at or below maxQuantity when the cap has sub-precision decimals", () => {
    // Given
    const definition = plainToInstance(FeeCodeDefinition, {
      feeCode: feeCode1,
      feeThresholdUses: new BigNumber("0"),
      feeThresholdTimePeriod: 0,
      baseQuantity: new BigNumber("5"),
      maxQuantity: new BigNumber("0.000000019"),
      feeAccelerationRateType: FeeAccelerationRateType.Additive,
      feeAccelerationRate: new BigNumber("2")
    });
    const uses = plainToInstance(FeeThresholdUses, {
      feeCode: feeCode1,
      user: users.testUser1.identityKey,
      cumulativeUses: new BigNumber("10"),
      cumulativeFeeQuantity: new BigNumber("0")
    });

    // When
    const result = incrementCumulativeUsesAndCalculateFee([definition], uses);

    // Then
    expect(result.feeAmount.isLessThanOrEqualTo(definition.maxQuantity)).toBe(true);
    expect(result.feeAmount.decimalPlaces() ?? 0).toBeLessThanOrEqual(FeeCodeDefinition.DECIMAL_PRECISION);
  });

  it("caps a non-finite fee at maxQuantity", () => {
    const definition = plainToInstance(FeeCodeDefinition, {
      feeCode: feeCode1,
      feeThresholdUses: new BigNumber("0"),
      feeThresholdTimePeriod: 0,
      baseQuantity: new BigNumber("1"),
      maxQuantity: new BigNumber("6"),
      feeAccelerationRateType: FeeAccelerationRateType.Exponential,
      feeAccelerationRate: new BigNumber("2")
    });
    const uses = plainToInstance(FeeThresholdUses, {
      feeCode: feeCode1,
      user: users.testUser1.identityKey,
      cumulativeUses: new BigNumber("1023"),
      cumulativeFeeQuantity: new BigNumber("0")
    });

    const result = incrementCumulativeUsesAndCalculateFee([definition], uses);

    expect(result.feeAmount.isEqualTo(6)).toBe(true);
  });

  it("rejects a non-finite fee when the cap is zero", () => {
    const definition = plainToInstance(FeeCodeDefinition, {
      feeCode: feeCode1,
      feeThresholdUses: new BigNumber("0"),
      feeThresholdTimePeriod: 0,
      baseQuantity: new BigNumber("1"),
      maxQuantity: new BigNumber("0"),
      feeAccelerationRateType: FeeAccelerationRateType.Exponential,
      feeAccelerationRate: new BigNumber("2")
    });
    const uses = plainToInstance(FeeThresholdUses, {
      feeCode: feeCode1,
      user: users.testUser1.identityKey,
      cumulativeUses: new BigNumber("1023"),
      cumulativeFeeQuantity: new BigNumber("0")
    });

    expect(() => incrementCumulativeUsesAndCalculateFee([definition], uses)).toThrow(/usable amount/);
  });

  it("keeps a zero-base exponential fee at zero instead of charging the cap", () => {
    // Given
    const definition = plainToInstance(FeeCodeDefinition, {
      feeCode: feeCode1,
      feeThresholdUses: new BigNumber("0"),
      feeThresholdTimePeriod: 0,
      baseQuantity: new BigNumber("0"),
      maxQuantity: new BigNumber("6"),
      feeAccelerationRateType: FeeAccelerationRateType.Exponential,
      feeAccelerationRate: new BigNumber("2")
    });
    const uses = plainToInstance(FeeThresholdUses, {
      feeCode: feeCode1,
      user: users.testUser1.identityKey,
      cumulativeUses: new BigNumber("1023"),
      cumulativeFeeQuantity: new BigNumber("0")
    });

    // When
    const result = incrementCumulativeUsesAndCalculateFee([definition], uses);

    // Then
    expect(result.feeAmount.isEqualTo(0)).toBe(true);
  });

  it("keeps the growth of a rate just above one for a large use count", () => {
    // Given
    const definition = plainToInstance(FeeCodeDefinition, {
      feeCode: feeCode1,
      feeThresholdUses: new BigNumber("0"),
      feeThresholdTimePeriod: 0,
      baseQuantity: new BigNumber("1000"),
      maxQuantity: new BigNumber("0"),
      feeAccelerationRateType: FeeAccelerationRateType.Exponential,
      feeAccelerationRate: new BigNumber("1.00000000000000001")
    });
    const uses = plainToInstance(FeeThresholdUses, {
      feeCode: feeCode1,
      user: users.testUser1.identityKey,
      cumulativeUses: new BigNumber("999999999"),
      cumulativeFeeQuantity: new BigNumber("0")
    });

    // When
    // chargeableUses is 1e9. A native-number rate would round to exactly one and suppress all
    // growth, leaving the fee at baseQuantity; BigNumber arithmetic keeps the rate distinct.
    const result = incrementCumulativeUsesAndCalculateFee([definition], uses);

    // Then
    expect(result.feeAmount.isFinite()).toBe(true);
    expect(result.feeAmount.isGreaterThan(definition.baseQuantity)).toBe(true);
    expect(result.feeAmount.decimalPlaces() ?? 0).toBeLessThanOrEqual(FeeCodeDefinition.DECIMAL_PRECISION);
  });

  it("charges the cap when the exponential use count exceeds the supported exponent", () => {
    // Given
    const definition = plainToInstance(FeeCodeDefinition, {
      feeCode: feeCode1,
      feeThresholdUses: new BigNumber("0"),
      feeThresholdTimePeriod: 0,
      baseQuantity: new BigNumber("1000"),
      maxQuantity: new BigNumber("50"),
      feeAccelerationRateType: FeeAccelerationRateType.Exponential,
      feeAccelerationRate: new BigNumber("1.00000000000000001")
    });
    const uses = plainToInstance(FeeThresholdUses, {
      feeCode: feeCode1,
      user: users.testUser1.identityKey,
      cumulativeUses: new BigNumber("1000000000"),
      cumulativeFeeQuantity: new BigNumber("0")
    });

    // When
    // chargeableUses is 1e9 + 1, beyond the supported exponent, so the fee is treated as
    // non-finite and bounded by maxQuantity.
    const result = incrementCumulativeUsesAndCalculateFee([definition], uses);

    // Then
    expect(result.feeAmount.isEqualTo(50)).toBe(true);
  });

  it("charges the real logarithmic fee when the argument exceeds the native range", () => {
    // Given
    const definition = plainToInstance(FeeCodeDefinition, {
      feeCode: feeCode1,
      feeThresholdUses: new BigNumber("0"),
      feeThresholdTimePeriod: 0,
      baseQuantity: new BigNumber("5"),
      maxQuantity: new BigNumber("0"),
      feeAccelerationRateType: FeeAccelerationRateType.Logarithmic,
      feeAccelerationRate: new BigNumber("1e400")
    });
    const uses = plainToInstance(FeeThresholdUses, {
      feeCode: feeCode1,
      user: users.testUser1.identityKey,
      cumulativeUses: new BigNumber("0"),
      cumulativeFeeQuantity: new BigNumber("0")
    });

    // chargeableUses is 1, so the log argument is 1e400, whose exact natural log is 400 * ln(10).
    const expectedFeeAmount = definition.baseQuantity
      .plus(400 * Math.LN10)
      .decimalPlaces(FeeCodeDefinition.DECIMAL_PRECISION);

    // When
    const result = incrementCumulativeUsesAndCalculateFee([definition], uses);

    // Then
    expect(result.feeAmount.isEqualTo(expectedFeeAmount)).toBe(true);
  });

  it("caps a logarithmic fee only when its real value exceeds the cap", () => {
    // Given
    const definition = plainToInstance(FeeCodeDefinition, {
      feeCode: feeCode1,
      feeThresholdUses: new BigNumber("0"),
      feeThresholdTimePeriod: 0,
      baseQuantity: new BigNumber("5"),
      maxQuantity: new BigNumber("100"),
      feeAccelerationRateType: FeeAccelerationRateType.Logarithmic,
      feeAccelerationRate: new BigNumber("1e400")
    });
    const uses = plainToInstance(FeeThresholdUses, {
      feeCode: feeCode1,
      user: users.testUser1.identityKey,
      cumulativeUses: new BigNumber("0"),
      cumulativeFeeQuantity: new BigNumber("0")
    });

    // When
    const result = incrementCumulativeUsesAndCalculateFee([definition], uses);

    // Then
    // The real fee is 5 + 400 * ln(10) ≈ 926, which exceeds the cap of 100.
    expect(result.feeAmount.isEqualTo(100)).toBe(true);
  });

  it("does not treat a zero cap as a free fee", () => {
    const definition = plainToInstance(FeeCodeDefinition, {
      feeCode: feeCode1,
      feeThresholdUses: new BigNumber("0"),
      feeThresholdTimePeriod: 0,
      baseQuantity: new BigNumber("5"),
      maxQuantity: new BigNumber("0"),
      feeAccelerationRateType: FeeAccelerationRateType.Additive,
      feeAccelerationRate: new BigNumber("2")
    });
    const uses = plainToInstance(FeeThresholdUses, {
      feeCode: feeCode1,
      user: users.testUser1.identityKey,
      cumulativeUses: new BigNumber("10"),
      cumulativeFeeQuantity: new BigNumber("0")
    });

    const result = incrementCumulativeUsesAndCalculateFee([definition], uses);

    expect(result.feeAmount.isEqualTo(27)).toBe(true);
  });

  it("rejects a negative calculated fee", () => {
    const definition = plainToInstance(FeeCodeDefinition, {
      feeCode: feeCode1,
      feeThresholdUses: new BigNumber("0"),
      feeThresholdTimePeriod: 0,
      baseQuantity: new BigNumber("1"),
      maxQuantity: new BigNumber("10"),
      feeAccelerationRateType: FeeAccelerationRateType.Additive,
      feeAccelerationRate: new BigNumber("-1")
    });
    const uses = plainToInstance(FeeThresholdUses, {
      feeCode: feeCode1,
      user: users.testUser1.identityKey,
      cumulativeUses: new BigNumber("3"),
      cumulativeFeeQuantity: new BigNumber("0")
    });

    expect(() => incrementCumulativeUsesAndCalculateFee([definition], uses)).toThrow(/usable amount/);
  });

  it("rejects a Custom-only fee schedule on the generic gate", () => {
    // Given
    const definition = plainToInstance(FeeCodeDefinition, {
      feeCode: feeCode1,
      feeThresholdUses: new BigNumber("0"),
      feeThresholdTimePeriod: 0,
      baseQuantity: new BigNumber("5"),
      maxQuantity: new BigNumber("0"),
      feeAccelerationRateType: FeeAccelerationRateType.Custom,
      feeAccelerationRate: new BigNumber("2")
    });
    const uses = plainToInstance(FeeThresholdUses, {
      feeCode: feeCode1,
      user: users.testUser1.identityKey,
      cumulativeUses: new BigNumber("3"),
      cumulativeFeeQuantity: new BigNumber("0")
    });

    // When & Then
    expect(() => incrementCumulativeUsesAndCalculateFee([definition], uses)).toThrow(
      /Custom fee acceleration/
    );
  });

  it("falls back to a lower non-Custom tier on the generic gate", () => {
    // Given
    const additiveDefinition = plainToInstance(FeeCodeDefinition, {
      feeCode: feeCode1,
      feeThresholdUses: new BigNumber("0"),
      feeThresholdTimePeriod: 0,
      baseQuantity: new BigNumber("1"),
      maxQuantity: new BigNumber("0"),
      feeAccelerationRateType: FeeAccelerationRateType.Additive,
      feeAccelerationRate: new BigNumber("1")
    });
    const customDefinition = plainToInstance(FeeCodeDefinition, {
      feeCode: feeCode1,
      feeThresholdUses: new BigNumber("10"),
      feeThresholdTimePeriod: 0,
      baseQuantity: new BigNumber("5"),
      maxQuantity: new BigNumber("0"),
      feeAccelerationRateType: FeeAccelerationRateType.Custom,
      feeAccelerationRate: new BigNumber("2")
    });
    const uses = plainToInstance(FeeThresholdUses, {
      feeCode: feeCode1,
      user: users.testUser1.identityKey,
      cumulativeUses: new BigNumber("10"),
      cumulativeFeeQuantity: new BigNumber("0")
    });

    // When
    const result = incrementCumulativeUsesAndCalculateFee([additiveDefinition, customDefinition], uses);

    // Then
    expect(result.feeAmount.isEqualTo(12)).toBe(true);
    expect(result.selectedDefinition).toEqual(additiveDefinition);
  });

  it("allows a Custom tier to be skipped when the caller opts in", () => {
    // Given
    const customDefinition = plainToInstance(FeeCodeDefinition, {
      feeCode: feeCode1,
      feeThresholdUses: new BigNumber("10"),
      feeThresholdTimePeriod: 0,
      baseQuantity: new BigNumber("5"),
      maxQuantity: new BigNumber("0"),
      feeAccelerationRateType: FeeAccelerationRateType.Custom,
      feeAccelerationRate: new BigNumber("2")
    });
    const additiveDefinition = plainToInstance(FeeCodeDefinition, {
      feeCode: feeCode1,
      feeThresholdUses: new BigNumber("0"),
      feeThresholdTimePeriod: 0,
      baseQuantity: new BigNumber("1"),
      maxQuantity: new BigNumber("0"),
      feeAccelerationRateType: FeeAccelerationRateType.Additive,
      feeAccelerationRate: new BigNumber("1")
    });
    const uses = plainToInstance(FeeThresholdUses, {
      feeCode: feeCode1,
      user: users.testUser1.identityKey,
      cumulativeUses: new BigNumber("10"),
      cumulativeFeeQuantity: new BigNumber("0")
    });

    // When
    const result = incrementCumulativeUsesAndCalculateFee([customDefinition, additiveDefinition], uses, true);

    // Then
    expect(result.feeAmount.isEqualTo(12)).toBe(true);
    expect(result.selectedDefinition).toEqual(additiveDefinition);
  });
});

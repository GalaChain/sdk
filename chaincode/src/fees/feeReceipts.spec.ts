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
  FeeAccelerationRateType,
  FeeAuthorization,
  FeeBalanceCreditReceipt,
  FeeChannelPaymentReceipt,
  FeeCodeDefinition,
  FeeReceiptStatus,
  FeeUserPaymentReceipt,
  asValidUserAlias,
  createValidChainObject
} from "@gala-chain/api";
import { fixture, users, writesMap } from "@gala-chain/test";
import BigNumber from "bignumber.js";
import { plainToInstance } from "class-transformer";

import { GalaChainFeeContract } from "../__test__/GalaChainFeeContract";
import { getObjectByKey } from "../utils";
import { fetchFeeAuthorizations } from "./fetchFeeAuthorizations";
import { fetchFeeCreditReceipts } from "./fetchFeeCreditReceipts";
import { fetchFeePayments } from "./fetchFeePayments";
import { settleFeePaymentReceipts } from "./settleFeePaymentReceipts";
import { writeChannelPaymentReceipt } from "./writeChannelPaymentReceipt";
import { writeUserPaymentReceipt } from "./writeUserPaymentReceipt";

function feeCodeDefinition(feeCode: string): FeeCodeDefinition {
  return plainToInstance(FeeCodeDefinition, {
    feeCode,
    feeThresholdUses: new BigNumber("10"),
    feeThresholdTimePeriod: 1,
    baseQuantity: new BigNumber("1"),
    maxQuantity: new BigNumber("1000"),
    feeAccelerationRateType: FeeAccelerationRateType.CuratorDefined,
    feeAccelerationRate: new BigNumber("1")
  });
}

describe("fee receipts", () => {
  const paidByUser = users.testUser1.identityKey;

  it("adds channel receipt quantities that share a key", async () => {
    const { ctx, getWrites } = fixture(GalaChainFeeContract);
    const base = {
      year: "2026",
      month: "01",
      day: "02",
      feeCode: "TransferToken",
      paidByUser,
      txId: "tx-1",
      status: FeeReceiptStatus.Open
    };

    await writeChannelPaymentReceipt(ctx, { ...base, quantity: new BigNumber("1") });
    await writeChannelPaymentReceipt(ctx, { ...base, quantity: new BigNumber("2.5") });
    await ctx.stub.flushWrites();

    const expected = await createValidChainObject(FeeChannelPaymentReceipt, {
      ...base,
      quantity: new BigNumber("3.5")
    });

    expect(getWrites()).toEqual(writesMap(expected));
  });

  it("adds user receipt quantities from different fee codes in one transaction", async () => {
    const { ctx, getWrites } = fixture(GalaChainFeeContract);
    const base = {
      paidByUser,
      year: "2026",
      month: "01",
      day: "02",
      txId: "tx-1",
      status: FeeReceiptStatus.Open
    };

    await writeUserPaymentReceipt(ctx, {
      ...base,
      feeCode: "TransferToken",
      quantity: new BigNumber("1")
    });
    await writeUserPaymentReceipt(ctx, {
      ...base,
      feeCode: "SwapTokenFill",
      quantity: new BigNumber("4")
    });
    await ctx.stub.flushWrites();

    const expected = plainToInstance(FeeUserPaymentReceipt, {
      ...base,
      feeCode: "SwapTokenFill",
      quantity: new BigNumber("5"),
      openFeeCodes: ["SwapTokenFill", "TransferToken"]
    });

    expect(getWrites()).toEqual(writesMap(expected));
  });

  it("keeps a user receipt open while any contributing channel receipt is open", async () => {
    // Given
    const base = {
      year: "2026",
      month: "01",
      day: "02",
      paidByUser,
      txId: "tx-1"
    };
    const channelA = await createValidChainObject(FeeChannelPaymentReceipt, {
      ...base,
      feeCode: "TransferToken",
      quantity: new BigNumber("1"),
      status: FeeReceiptStatus.Open
    });
    const channelB = await createValidChainObject(FeeChannelPaymentReceipt, {
      ...base,
      feeCode: "SwapTokenFill",
      quantity: new BigNumber("4"),
      status: FeeReceiptStatus.Open
    });
    const userReceipt = await createValidChainObject(FeeUserPaymentReceipt, {
      ...base,
      quantity: new BigNumber("5"),
      status: FeeReceiptStatus.Open
    });
    const { ctx } = fixture(GalaChainFeeContract).savedState(
      feeCodeDefinition("SwapTokenFill"),
      channelA,
      channelB,
      userReceipt
    );

    // When
    await settleFeePaymentReceipts(ctx, { chainKeys: [channelA.getCompositeKey()] });

    // Then
    const settledChannelA = await getObjectByKey(ctx, FeeChannelPaymentReceipt, channelA.getCompositeKey());
    const stillOpenChannelB = await getObjectByKey(ctx, FeeChannelPaymentReceipt, channelB.getCompositeKey());
    const aggregatedUserReceipt = await getObjectByKey(
      ctx,
      FeeUserPaymentReceipt,
      userReceipt.getCompositeKey()
    );

    expect(settledChannelA.status).toBe(FeeReceiptStatus.Settled);
    expect(stillOpenChannelB.status).toBe(FeeReceiptStatus.Open);
    expect(aggregatedUserReceipt.status).toBe(FeeReceiptStatus.Open);
    expect(aggregatedUserReceipt.openFeeCodes).toEqual(["SwapTokenFill"]);
  });

  it("settles a legacy user receipt by reading its components directly, not the day", async () => {
    // Given
    const base = { year: "2026", month: "01", day: "02", paidByUser, txId: "tx-1" };
    const channelA = await createValidChainObject(FeeChannelPaymentReceipt, {
      ...base,
      feeCode: "TransferToken",
      quantity: new BigNumber("1"),
      status: FeeReceiptStatus.Open
    });
    const channelB = await createValidChainObject(FeeChannelPaymentReceipt, {
      ...base,
      feeCode: "SwapTokenFill",
      quantity: new BigNumber("4"),
      status: FeeReceiptStatus.Settled
    });
    const legacyUserReceipt = await createValidChainObject(FeeUserPaymentReceipt, {
      ...base,
      quantity: new BigNumber("4"),
      status: FeeReceiptStatus.Open
    });
    const { ctx } = fixture(GalaChainFeeContract).savedState(
      feeCodeDefinition("TransferToken"),
      feeCodeDefinition("SwapTokenFill"),
      channelA,
      channelB,
      legacyUserReceipt
    );
    const rangeReads = jest.spyOn(ctx.stub, "getStateByPartialCompositeKey");

    // When
    await settleFeePaymentReceipts(ctx, { chainKeys: [channelA.getCompositeKey()] });

    // Then
    const userReceipt = await getObjectByKey(ctx, FeeUserPaymentReceipt, legacyUserReceipt.getCompositeKey());
    expect(userReceipt.status).toBe(FeeReceiptStatus.Settled);
    expect(userReceipt.openFeeCodes).toEqual([]);
    expect(rangeReads.mock.calls.map(([objectType]) => objectType)).not.toContain(
      FeeChannelPaymentReceipt.INDEX_KEY
    );
  });

  it("settles a user receipt once every contributing channel receipt settles", async () => {
    // Given
    const base = {
      year: "2026",
      month: "01",
      day: "02",
      paidByUser,
      txId: "tx-1"
    };
    const channelA = await createValidChainObject(FeeChannelPaymentReceipt, {
      ...base,
      feeCode: "TransferToken",
      quantity: new BigNumber("1"),
      status: FeeReceiptStatus.Open
    });
    const channelB = await createValidChainObject(FeeChannelPaymentReceipt, {
      ...base,
      feeCode: "SwapTokenFill",
      quantity: new BigNumber("4"),
      status: FeeReceiptStatus.Open
    });
    const userReceipt = await createValidChainObject(FeeUserPaymentReceipt, {
      ...base,
      quantity: new BigNumber("5"),
      status: FeeReceiptStatus.Open
    });
    const { ctx } = fixture(GalaChainFeeContract).savedState(channelA, channelB, userReceipt);

    // When
    await settleFeePaymentReceipts(ctx, {
      chainKeys: [channelA.getCompositeKey(), channelB.getCompositeKey()]
    });

    // Then
    const aggregatedUserReceipt = await getObjectByKey(
      ctx,
      FeeUserPaymentReceipt,
      userReceipt.getCompositeKey()
    );

    expect(aggregatedUserReceipt.status).toBe(FeeReceiptStatus.Settled);
  });

  it("keeps both receipts open when a settled contribution follows an open one of the same fee code", async () => {
    // Given
    const base = { year: "2026", month: "01", day: "02", paidByUser, txId: "tx-1", feeCode: "TransferToken" };
    const { ctx } = fixture(GalaChainFeeContract);

    // When
    for (const status of [FeeReceiptStatus.Open, FeeReceiptStatus.Settled]) {
      await writeChannelPaymentReceipt(ctx, { ...base, quantity: new BigNumber("1"), status });
      await writeUserPaymentReceipt(ctx, { ...base, quantity: new BigNumber("1"), status });
    }

    // Then
    const channelReceipt = await getObjectByKey(
      ctx,
      FeeChannelPaymentReceipt,
      FeeChannelPaymentReceipt.getCompositeKeyFromParts(FeeChannelPaymentReceipt.INDEX_KEY, [
        "2026",
        "01",
        "02",
        "TransferToken",
        paidByUser,
        "tx-1"
      ])
    );
    const userReceipt = await getObjectByKey(
      ctx,
      FeeUserPaymentReceipt,
      FeeUserPaymentReceipt.getCompositeKeyFromParts(FeeUserPaymentReceipt.INDEX_KEY, [
        paidByUser,
        "2026",
        "01",
        "02",
        "tx-1"
      ])
    );
    expect(channelReceipt.status).toBe(FeeReceiptStatus.Open);
    expect(channelReceipt.quantity).toEqual(new BigNumber("2"));
    expect(userReceipt.status).toBe(FeeReceiptStatus.Open);
    expect(userReceipt.openFeeCodes).toEqual(["TransferToken"]);
  });

  it("keeps the user receipt open when an immediate payment follows an open cross-channel component", async () => {
    // Given
    const base = {
      year: "2026",
      month: "01",
      day: "02",
      paidByUser,
      txId: "tx-1"
    };
    const { ctx } = fixture(GalaChainFeeContract);

    // When - a cross-channel component is charged and left open
    await writeChannelPaymentReceipt(ctx, {
      ...base,
      feeCode: "TransferToken",
      quantity: new BigNumber("1"),
      status: FeeReceiptStatus.Open
    });
    await writeUserPaymentReceipt(ctx, {
      ...base,
      feeCode: "TransferToken",
      quantity: new BigNumber("1"),
      status: FeeReceiptStatus.Open
    });

    // When - an immediate payment for a different fee code settles on write
    await writeChannelPaymentReceipt(ctx, {
      ...base,
      feeCode: "SwapTokenFill",
      quantity: new BigNumber("4"),
      status: FeeReceiptStatus.Settled
    });
    await writeUserPaymentReceipt(ctx, {
      ...base,
      feeCode: "SwapTokenFill",
      quantity: new BigNumber("4"),
      status: FeeReceiptStatus.Settled
    });
    await ctx.stub.flushWrites();

    // Then - the aggregate receipt stays open while the cross-channel component is open
    const userReceiptKey = (
      await createValidChainObject(FeeUserPaymentReceipt, {
        ...base,
        quantity: new BigNumber("5"),
        status: FeeReceiptStatus.Open
      })
    ).getCompositeKey();
    const openAggregate = await getObjectByKey(ctx, FeeUserPaymentReceipt, userReceiptKey);

    expect(openAggregate.quantity).toEqual(new BigNumber("5"));
    expect(openAggregate.status).toBe(FeeReceiptStatus.Open);

    // When - the remaining open component settles
    const openChannelKey = (
      await createValidChainObject(FeeChannelPaymentReceipt, {
        ...base,
        feeCode: "TransferToken",
        quantity: new BigNumber("1"),
        status: FeeReceiptStatus.Open
      })
    ).getCompositeKey();
    await settleFeePaymentReceipts(ctx, { chainKeys: [openChannelKey] });

    // Then - the aggregate receipt becomes settled
    const settledAggregate = await getObjectByKey(ctx, FeeUserPaymentReceipt, userReceiptKey);

    expect(settledAggregate.status).toBe(FeeReceiptStatus.Settled);
  });

  it("derives a written user receipt status without reading concurrent-day receipts", async () => {
    // Given - a concurrent transaction's open channel receipt for the same day
    const base = {
      year: "2026",
      month: "01",
      day: "02",
      paidByUser
    };
    const concurrentReceipt = await createValidChainObject(FeeChannelPaymentReceipt, {
      ...base,
      feeCode: "TransferToken",
      txId: "tx-concurrent",
      quantity: new BigNumber("1"),
      status: FeeReceiptStatus.Open
    });
    const { ctx } = fixture(GalaChainFeeContract).savedState(concurrentReceipt);
    const scanSpy = jest.spyOn(ctx.stub, "getCachedStateByPartialCompositeKey");

    // When - an immediate payment writes its own settled user receipt
    await writeUserPaymentReceipt(ctx, {
      ...base,
      feeCode: "SwapTokenFill",
      txId: "tx-1",
      quantity: new BigNumber("4"),
      status: FeeReceiptStatus.Settled
    });
    await ctx.stub.flushWrites();

    // Then - the status comes from the written component, not a scan of the day
    const userReceiptKey = (
      await createValidChainObject(FeeUserPaymentReceipt, {
        ...base,
        txId: "tx-1",
        quantity: new BigNumber("4"),
        status: FeeReceiptStatus.Settled
      })
    ).getCompositeKey();
    const writtenReceipt = await getObjectByKey(ctx, FeeUserPaymentReceipt, userReceiptKey);

    expect(writtenReceipt.status).toBe(FeeReceiptStatus.Settled);
    expect(scanSpy).not.toHaveBeenCalledWith(FeeChannelPaymentReceipt.INDEX_KEY, expect.anything());
  });

  it("settles a user receipt without reading unrelated receipts of the same day", async () => {
    // Given - the user receipt and its open component written through the write path, so
    // the receipt stores its open fee codes, plus an unrelated receipt on the same day
    const base = {
      year: "2026",
      month: "01",
      day: "02",
      paidByUser
    };
    const unrelatedReceipt = await createValidChainObject(FeeChannelPaymentReceipt, {
      ...base,
      feeCode: "TransferToken",
      paidByUser: users.testUser2.identityKey,
      txId: "tx-unrelated",
      quantity: new BigNumber("1"),
      status: FeeReceiptStatus.Open
    });
    const { ctx } = fixture(GalaChainFeeContract).savedState(unrelatedReceipt);

    await writeChannelPaymentReceipt(ctx, {
      ...base,
      feeCode: "TransferToken",
      txId: "tx-1",
      quantity: new BigNumber("1"),
      status: FeeReceiptStatus.Open
    });
    await writeUserPaymentReceipt(ctx, {
      ...base,
      feeCode: "TransferToken",
      txId: "tx-1",
      quantity: new BigNumber("1"),
      status: FeeReceiptStatus.Open
    });
    await ctx.stub.flushWrites();

    const channelKey = (
      await createValidChainObject(FeeChannelPaymentReceipt, {
        ...base,
        feeCode: "TransferToken",
        txId: "tx-1",
        quantity: new BigNumber("1"),
        status: FeeReceiptStatus.Open
      })
    ).getCompositeKey();
    const scanSpy = jest.spyOn(ctx.stub, "getCachedStateByPartialCompositeKey");

    // When - the only open component settles
    await settleFeePaymentReceipts(ctx, { chainKeys: [channelKey] });

    // Then - the aggregate settles from its stored fee codes, without scanning the day
    const userReceiptKey = (
      await createValidChainObject(FeeUserPaymentReceipt, {
        ...base,
        txId: "tx-1",
        quantity: new BigNumber("1"),
        status: FeeReceiptStatus.Open
      })
    ).getCompositeKey();
    const settledReceipt = await getObjectByKey(ctx, FeeUserPaymentReceipt, userReceiptKey);

    expect(settledReceipt.status).toBe(FeeReceiptStatus.Settled);
    expect(scanSpy).not.toHaveBeenCalledWith(FeeChannelPaymentReceipt.INDEX_KEY, expect.anything());
  });

  it("finds a channel payment when feeCode is queried without an hour", async () => {
    const receipt = await createValidChainObject(FeeChannelPaymentReceipt, {
      year: "2026",
      month: "01",
      day: "02",
      feeCode: "TransferToken",
      paidByUser,
      txId: "tx-1",
      quantity: new BigNumber("1"),
      status: FeeReceiptStatus.Open
    });
    const { ctx } = fixture(GalaChainFeeContract).savedState(receipt);

    const response = await fetchFeePayments(ctx, {
      year: "2026",
      month: "01",
      day: "02",
      feeCode: "TransferToken"
    });

    expect(response.results.map((result) => result.value)).toEqual([receipt]);
  });

  it("finds an authorization by authority and transaction id", async () => {
    const authorization = await createValidChainObject(FeeAuthorization, {
      authority: paidByUser,
      year: "2026",
      month: "01",
      day: "02",
      txId: "tx-1",
      quantity: new BigNumber("10")
    });
    const { ctx } = fixture(GalaChainFeeContract).savedState(authorization);

    const response = await fetchFeeAuthorizations(ctx, {
      authority: paidByUser,
      year: "2026",
      month: "01",
      day: "02",
      txId: "tx-1"
    });

    expect(response.results).toEqual([authorization]);
  });

  it("finds a credit receipt when seconds is queried after minutes", async () => {
    const receipt = await createValidChainObject(FeeBalanceCreditReceipt, {
      year: "2026",
      month: "01",
      day: "02",
      hours: "14",
      minutes: "05",
      seconds: "09",
      creditToUser: paidByUser,
      txId: "tx-1",
      quantity: new BigNumber("7"),
      status: FeeReceiptStatus.Settled
    });
    const { ctx } = fixture(GalaChainFeeContract).savedState(receipt);

    const response = await fetchFeeCreditReceipts(ctx, {
      year: "2026",
      month: "01",
      day: "02",
      hours: "14",
      minutes: "05",
      seconds: "09"
    });

    expect(response.results.map((result) => result.value)).toEqual([receipt]);
  });

  it("finds a credit receipt queried by an eth reference to its canonical alias", async () => {
    // Given - a receipt stored under the registered user's canonical alias
    const receipt = await createValidChainObject(FeeBalanceCreditReceipt, {
      year: "2026",
      month: "01",
      day: "02",
      hours: "14",
      minutes: "05",
      seconds: "09",
      creditToUser: users.testUser1.identityKey,
      txId: "tx-1",
      quantity: new BigNumber("7"),
      status: FeeReceiptStatus.Settled
    });
    const { ctx } = fixture(GalaChainFeeContract).registeredUsers(users.testUser1).savedState(receipt);

    // When - the query references that user by their equivalent eth| alias
    const response = await fetchFeeCreditReceipts(ctx, {
      year: "2026",
      month: "01",
      day: "02",
      hours: "14",
      minutes: "05",
      seconds: "09",
      creditToUser: asValidUserAlias(`eth|${users.testUser1.ethAddress}`)
    });

    // Then - the record stored under the canonical alias is returned
    expect(response.results.map((result) => result.value)).toEqual([receipt]);
  });
});

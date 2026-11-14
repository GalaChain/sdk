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
import BigNumber from "bignumber.js";

import { ChainObject } from "./ChainObject";
import { FeeReceiptStatus } from "./FeeReceiptStatus";
import { FeeUserPaymentReceipt } from "./FeeUserPaymentReceipt";
import { createValidChainObject } from "./createValidChainObject";

describe("FeeUserPaymentReceipt", () => {
  it("should drop an undeclared feeCode on read-back, keeping only the aggregate quantity", async () => {
    // Given
    const base = {
      paidByUser: "client|test-user",
      year: "2026",
      month: "01",
      day: "02",
      txId: "tx-1",
      quantity: new BigNumber("5"),
      status: FeeReceiptStatus.Open
    };

    // mirrors a writer passing the fee code of the last contributing payment; the class
    // declares no such field, so this does not describe the mixed aggregate
    const stored = await createValidChainObject(FeeUserPaymentReceipt, {
      ...base,
      feeCode: "SwapTokenFill"
    } as unknown as FeeUserPaymentReceipt);

    // When
    const readBack = ChainObject.deserialize(FeeUserPaymentReceipt, stored.serialize());

    // Then
    expect(readBack).toEqual(
      expect.objectContaining({
        paidByUser: base.paidByUser,
        year: base.year,
        month: base.month,
        day: base.day,
        txId: base.txId,
        status: base.status
      })
    );
    expect(readBack.quantity.toString()).toEqual("5");
    expect((readBack as unknown as { feeCode?: string }).feeCode).toBeUndefined();
  });
});

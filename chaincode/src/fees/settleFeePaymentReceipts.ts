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
  FeeChannelPaymentReceipt,
  FeeReceiptStatus,
  FeeUserPaymentReceipt,
  SettleFeePaymentReceiptsResponse
} from "@gala-chain/api";
import { plainToInstance } from "class-transformer";

import { GalaChainContext } from "../types";
import { getObjectByKey, getObjectsByKeysMatching, putChainObject } from "../utils";
import { findUserPaymentReceiptComponents } from "./deriveUserPaymentReceiptStatus";

export interface SettleFeePaymentReceiptsParams {
  chainKeys: string[];
}

export async function settleFeePaymentReceipts(
  ctx: GalaChainContext,
  data: SettleFeePaymentReceiptsParams
): Promise<SettleFeePaymentReceiptsResponse> {
  const results = await getObjectsByKeysMatching(ctx, FeeChannelPaymentReceipt, data.chainKeys);

  // A user receipt aggregates channel receipts across every fee code charged to the
  // user for a given day and transaction. Settle the selected channel receipts first,
  // collecting the fee codes settled for each affected user receipt, then fold them
  // into each user receipt so it is only marked settled when no component stays open.
  const settledFeeCodesByUserReceipt = new Map<string, Set<string>>();

  for (const receipt of results) {
    receipt.status = FeeReceiptStatus.Settled;

    await putChainObject(ctx, receipt);

    const { paidByUser, year, month, day, txId, feeCode } = receipt;
    const userReceiptKey = ChainObject.getCompositeKeyFromParts(FeeUserPaymentReceipt.INDEX_KEY, [
      paidByUser,
      year,
      month,
      day,
      txId
    ]);

    const settledFeeCodes = settledFeeCodesByUserReceipt.get(userReceiptKey) ?? new Set<string>();
    settledFeeCodes.add(feeCode);
    settledFeeCodesByUserReceipt.set(userReceiptKey, settledFeeCodes);
  }

  for (const [userReceiptKey, settledFeeCodes] of settledFeeCodesByUserReceipt) {
    const userReceipt = await getObjectByKey(ctx, FeeUserPaymentReceipt, userReceiptKey);

    if (userReceipt.openFeeCodes === undefined) {
      // Receipt written before open fee codes were tracked: find its components and start
      // tracking the open ones, so later settlements take the branch below.
      const { paidByUser, year, month, day, txId } = userReceipt;
      const components = await findUserPaymentReceiptComponents(ctx, {
        paidByUser,
        year,
        month,
        day,
        txId,
        additionalFeeCodes: settledFeeCodes
      });
      userReceipt.openFeeCodes = components
        .filter((receipt) => receipt.status !== FeeReceiptStatus.Settled)
        .map((receipt) => receipt.feeCode)
        .sort();
      userReceipt.status =
        components.length > 0 && userReceipt.openFeeCodes.length === 0
          ? FeeReceiptStatus.Settled
          : FeeReceiptStatus.Open;
    } else {
      userReceipt.openFeeCodes = userReceipt.openFeeCodes.filter((feeCode) => !settledFeeCodes.has(feeCode));
      userReceipt.status =
        userReceipt.openFeeCodes.length === 0 ? FeeReceiptStatus.Settled : FeeReceiptStatus.Open;
    }

    await putChainObject(ctx, userReceipt);
  }

  const response = plainToInstance(SettleFeePaymentReceiptsResponse, {
    results: results
  });

  return response;
}

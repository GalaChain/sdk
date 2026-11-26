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
import { FeeChannelPaymentReceipt, FeeReceiptStatus } from "@gala-chain/api";

import { GalaChainContext } from "../types";
import { getObjectsByPartialCompositeKey } from "../utils";

export interface DeriveUserPaymentReceiptStatusParams {
  paidByUser: string;
  year: string;
  month: string;
  day: string;
  txId: string;
}

// A user receipt aggregates channel receipts across every fee code charged to
// the user for a given day and transaction. The fee code precedes the user and
// transaction in the channel receipt key, so query the day and filter to the
// components of this user receipt, keeping it open while any component remains open.
export async function deriveUserPaymentReceiptStatus(
  ctx: GalaChainContext,
  data: DeriveUserPaymentReceiptStatusParams
): Promise<FeeReceiptStatus> {
  const { paidByUser, year, month, day, txId } = data;

  const dayReceipts = await getObjectsByPartialCompositeKey(
    ctx,
    FeeChannelPaymentReceipt.INDEX_KEY,
    [year, month, day],
    FeeChannelPaymentReceipt
  );

  const components = dayReceipts.filter(
    (receipt) => receipt.paidByUser === paidByUser && receipt.txId === txId
  );

  const allSettled =
    components.length > 0 && components.every((receipt) => receipt.status === FeeReceiptStatus.Settled);

  return allSettled ? FeeReceiptStatus.Settled : FeeReceiptStatus.Open;
}

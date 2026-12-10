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
import { FeeReceiptStatus, FeeUserPaymentReceipt } from "@gala-chain/api";
import BigNumber from "bignumber.js";
import { plainToInstance } from "class-transformer";

import { GalaChainContext } from "../types";
import { ObjectNotFoundError, getObjectByKey, putChainObject } from "../utils";

export interface WriteUserPaymentReceiptParams {
  paidByUser: string;
  year: string;
  month: string;
  day: string;
  feeCode: string;
  txId: string;
  quantity: BigNumber;
  status: FeeReceiptStatus;
}

export async function writeUserPaymentReceipt(
  ctx: GalaChainContext,
  data: WriteUserPaymentReceiptParams
): Promise<void> {
  const userPaymentReceipt: FeeUserPaymentReceipt = plainToInstance(FeeUserPaymentReceipt, data);

  // Track which fee codes are still open on the receipt itself. Each fee code maps to
  // one channel receipt for this payer, date and transaction, so folding the component
  // being written into this list keeps the status correct without re-reading the day.
  let openFeeCodes: string[] = [];

  try {
    const existing = await getObjectByKey(ctx, FeeUserPaymentReceipt, userPaymentReceipt.getCompositeKey());
    userPaymentReceipt.quantity = existing.quantity.plus(userPaymentReceipt.quantity);
    openFeeCodes = existing.openFeeCodes ?? [];
  } catch (err) {
    if (!(err instanceof ObjectNotFoundError)) {
      throw err;
    }
  }

  // A settled contribution must not clear an earlier open contribution of the same fee code,
  // since both share one channel receipt that stays open until it is settled.
  if (data.status !== FeeReceiptStatus.Settled && !openFeeCodes.includes(data.feeCode)) {
    openFeeCodes.push(data.feeCode);
  }
  openFeeCodes.sort();

  userPaymentReceipt.openFeeCodes = openFeeCodes;
  userPaymentReceipt.status = openFeeCodes.length === 0 ? FeeReceiptStatus.Settled : FeeReceiptStatus.Open;

  await putChainObject(ctx, userPaymentReceipt);
}

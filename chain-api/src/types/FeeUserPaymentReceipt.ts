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
import { BigNumber } from "bignumber.js";
import { ArrayUnique, IsNotEmpty, IsOptional, IsString } from "class-validator";

import { ChainKey } from "../utils";
import { BigNumberIsNotNegative, BigNumberProperty, EnumProperty, IsUserAlias } from "../validators";
import { ChainObject } from "./ChainObject";
import { FeeReceiptStatus } from "./FeeReceiptStatus";
import { UserAlias } from "./UserAlias";

// Customer receipt. Indexed owner-first, look up payments by user.
//
// Keyed by payer, date and transaction id only, with no fee code. writeUserPaymentReceipt
// adds quantities whenever these components match, so a transaction that charges more than
// one fee code settles into a single quantity here. Any feeCode passed to the writer is not
// declared on this class and is removed on read-back; it does not describe a mixed aggregate.
// A per-code breakdown is still available by correlating the FeeChannelPaymentReceipt
// records for the same payer, date and transaction id, which do keep the fee code.
export class FeeUserPaymentReceipt extends ChainObject {
  public static INDEX_KEY = "GCUR"; // UR = User Receipt

  @ChainKey({ position: 0 })
  @IsUserAlias()
  public paidByUser: UserAlias;

  @ChainKey({ position: 1 })
  @IsNotEmpty()
  public year: string;

  @ChainKey({ position: 2 })
  @IsNotEmpty()
  public month: string;

  @ChainKey({ position: 3 })
  @IsNotEmpty()
  public day: string;

  // todo: consider adding hours and minutes
  // to the index as additional chain keys

  @ChainKey({ position: 4 })
  @IsNotEmpty()
  public txId: string;

  @IsNotEmpty()
  @BigNumberIsNotNegative()
  @BigNumberProperty()
  public quantity: BigNumber;

  @EnumProperty(FeeReceiptStatus)
  public status: FeeReceiptStatus;

  // Fee codes whose contributing channel receipt is still open. Each fee code maps
  // to one channel receipt for this payer, date and transaction, so the receipt is
  // settled exactly when this list is empty. Writers and the settle path keep it in
  // step with the channel receipts, which lets the status update without re-reading
  // every receipt of the day. Absent on receipts written before this field existed.
  @IsOptional()
  @ArrayUnique()
  @IsString({ each: true })
  public openFeeCodes?: string[];
}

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
  FeeBalanceSettlement,
  FeePendingBalance,
  FeeReceiptStatus,
  SettleFeeBalancesResponse
} from "@gala-chain/api";
import BigNumber from "bignumber.js";
import { plainToInstance } from "class-transformer";

import { GalaChainContext } from "../types";
import { getObjectsByKeysMatching, putChainObject, txUnixTimeToDateIndexKeys } from "../utils";

export interface SettleFeeBalancesParams {
  chainKeys: string[];
}

/**
 * Intended for use with cross-channel fees (i.e. secondary channels other than
 * the asset channel).
 *
 * Given an array of `FeePendingBalance` index keys,
 * query the entries and determine if an unspent balance is present.
 *
 * @remarks
 *
 * Zero out any positive balances and write `FeeBalanceCreditReceipt`
 * entries to note that unspent fees should be credited back to the
 * end user / identity to their $GALA balance on the asset channel.
 *
 * The intended flow for cross-channel fees expects that a secondary channel operator
 * first executes this chaincode method, `settleFeeBalances` to zero out
 * unspent fee credit authorizations as needed.
 *
 * The `FeeBalanceCreditReceipt`
 * written on-chain represents a credit due in $GALA on the asset channel to
 * refund unspent, previously-authorized (burned) $GALA for cross-channel fees.
 *
 * @remarks
 *
 * This is a low-level helper. The caller is responsible for restricting the
 * settlement operator and for confirming that the matching asset-channel credit
 * has been issued before invoking it; neither check is performed here. A balance
 * may only be settled from a positive (pending) quantity. A balance already at
 * zero is left unchanged so a partially completed batch can be retried safely,
 * while a balance with a negative quantity is rejected rather than silently
 * zeroed.
 *
 * @param ctx
 * @param data
 * @returns
 */
export async function settleFeeBalances(
  ctx: GalaChainContext,
  data: SettleFeeBalancesParams
): Promise<SettleFeeBalancesResponse> {
  const results = await getObjectsByKeysMatching(ctx, FeePendingBalance, data.chainKeys);

  const settlementResults: FeeBalanceSettlement[] = [];

  const { year, month, day, hours, minutes, seconds } = txUnixTimeToDateIndexKeys(ctx.txUnixTime);
  const txId = ctx.stub.getTxID();

  for (const balance of results) {
    const unspentBalance: BigNumber = new BigNumber(balance.quantity);

    if (unspentBalance.isEqualTo(0)) {
      settlementResults.push(plainToInstance(FeeBalanceSettlement, { balance }));
      continue;
    }

    if (unspentBalance.isLessThan(0)) {
      throw new ConflictError(
        `Fee pending balance ${balance.getCompositeKey()} cannot be settled from a negative quantity ${unspentBalance.toFixed()}.`,
        { chainKey: balance.getCompositeKey(), quantity: unspentBalance.toFixed() }
      );
    }

    balance.quantity = new BigNumber("0");
    await putChainObject(ctx, balance);

    const settlement = plainToInstance(FeeBalanceSettlement, {
      balance: balance
    });

    const receipt: FeeBalanceCreditReceipt = plainToInstance(FeeBalanceCreditReceipt, {
      year,
      month,
      day,
      hours,
      minutes,
      seconds,
      creditToUser: balance.owner,
      txId,
      quantity: unspentBalance,
      status: FeeReceiptStatus.Open
    });

    await putChainObject(ctx, receipt);

    settlement.receipt = receipt;

    settlementResults.push(settlement);
  }

  const response = plainToInstance(SettleFeeBalancesResponse, {
    results: settlementResults
  });

  return response;
}

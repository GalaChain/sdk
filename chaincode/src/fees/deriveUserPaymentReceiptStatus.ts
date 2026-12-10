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
import { ChainObject, FeeChannelPaymentReceipt, FeeCodeDefinition, FeeReceiptStatus } from "@gala-chain/api";

import { GalaChainContext } from "../types";
import { ObjectNotFoundError, getObjectByKey } from "../utils";

export interface DeriveUserPaymentReceiptStatusParams {
  paidByUser: string;
  year: string;
  month: string;
  day: string;
  txId: string;
  // Fee codes to check in addition to the ones currently defined, such as the codes
  // of the channel receipts being settled in the same call
  additionalFeeCodes?: Iterable<string>;
}

async function definedFeeCodes(ctx: GalaChainContext): Promise<Set<string>> {
  const feeCodes = new Set<string>();
  for await (const kv of ctx.stub.getStateByPartialCompositeKey(FeeCodeDefinition.INDEX_KEY, [])) {
    const { attributes } = ctx.stub.splitCompositeKey(kv.key);
    if (attributes[0] !== undefined) {
      feeCodes.add(attributes[0]);
    }
  }
  return feeCodes;
}

// A user receipt aggregates channel receipts across every fee code charged to the user for
// a given day and transaction. The fee code precedes the user and transaction in the channel
// receipt key, so read the key directly for each fee code that can have produced a component,
// rather than reading every receipt of the day. A component recorded under a fee code whose
// definition was deleted, and that is not passed in additionalFeeCodes, is not found.
export async function findUserPaymentReceiptComponents(
  ctx: GalaChainContext,
  data: DeriveUserPaymentReceiptStatusParams
): Promise<FeeChannelPaymentReceipt[]> {
  const { paidByUser, year, month, day, txId } = data;

  const feeCodes = await definedFeeCodes(ctx);
  for (const feeCode of data.additionalFeeCodes ?? []) {
    feeCodes.add(feeCode);
  }

  const components: FeeChannelPaymentReceipt[] = [];
  for (const feeCode of Array.from(feeCodes).sort()) {
    const key = ChainObject.getCompositeKeyFromParts(FeeChannelPaymentReceipt.INDEX_KEY, [
      year,
      month,
      day,
      feeCode,
      paidByUser,
      txId
    ]);
    const component = await getObjectByKey(ctx, FeeChannelPaymentReceipt, key).catch((e) => {
      if (e instanceof ObjectNotFoundError) {
        return undefined;
      }
      throw e;
    });
    if (component !== undefined) {
      components.push(component);
    }
  }

  return components;
}

export async function deriveUserPaymentReceiptStatus(
  ctx: GalaChainContext,
  data: DeriveUserPaymentReceiptStatusParams
): Promise<FeeReceiptStatus> {
  const components = await findUserPaymentReceiptComponents(ctx, data);

  const allSettled =
    components.length > 0 && components.every((receipt) => receipt.status === FeeReceiptStatus.Settled);

  return allSettled ? FeeReceiptStatus.Settled : FeeReceiptStatus.Open;
}

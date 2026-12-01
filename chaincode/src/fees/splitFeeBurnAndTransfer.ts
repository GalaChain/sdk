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
  BurnTokenQuantity,
  FeeCodeSplitFormula,
  PaymentRequiredError,
  TokenClass,
  TokenInstanceKey,
  UserAlias,
  ValidationFailedError
} from "@gala-chain/api";
import BigNumber from "bignumber.js";

import { burnTokens } from "../burns";
import { resolveUserAlias } from "../services";
import { transferToken } from "../transfer";
import { GalaChainContext } from "../types";
import { getObjectByKey } from "../utils";

export interface SplitFeeBurnAndTransferParams {
  feeCode: string;
  quantity: BigNumber;
  galaCurrencyKey: TokenInstanceKey;
  splitFormula: FeeCodeSplitFormula;
}

export async function splitFeeImmediatelyWithBurnAndTransfer(
  ctx: GalaChainContext,
  data: SplitFeeBurnAndTransferParams
): Promise<void> {
  const payingUser = ctx.callingUser;
  const { feeCode, galaCurrencyKey, splitFormula } = data;
  const totalFeeQuantity = data.quantity;

  const { collection, category, type, additionalKey } = galaCurrencyKey;
  const galaCurrencyTokenClassKey = TokenClass.getCompositeKeyFromParts(TokenClass.INDEX_KEY, [
    collection,
    category,
    type,
    additionalKey
  ]);
  const galaCurrencyTokenClass = await getObjectByKey(ctx, TokenClass, galaCurrencyTokenClassKey);

  const decimals: number = galaCurrencyTokenClass.decimals;

  const [burnFeeQuantity, transferQuantities] = splitFormula.calculateAmounts(totalFeeQuantity, decimals);

  // A split that routes the whole fee to transfers calculates a zero burn share. Skipping the
  // no-op burn keeps a zero-quantity leg from being rejected by destination restrictions the
  // paying user may have set on their balance, so allow-listing the split recipients is enough
  // to keep the fee-gated operation available. A split with a positive burn share still calls
  // burnTokens below, and that is rejected for a balance with a non-empty destination allow
  // list, because burn is not an allowed target for such a balance; allow-listing the transfer
  // recipients does not change that.
  if (!burnFeeQuantity.isZero()) {
    const burnQuantity: BurnTokenQuantity = {
      quantity: burnFeeQuantity,
      tokenInstanceKey: galaCurrencyKey
    };

    await burnTokens(ctx, {
      owner: payingUser,
      toBurn: [burnQuantity]
    }).catch((e) => {
      throw new PaymentRequiredError(
        `Payment Required. Failed to burnTokens for splitFeeFormula: ` +
          `for payingUser: ${payingUser} ` +
          `burnFeeQuantity: ${burnFeeQuantity.toString()}, ` +
          `totalFeeQuantity: ${totalFeeQuantity.toString()}, ` +
          `failed with error: ${e.message}`,
        { paymentQuantity: totalFeeQuantity.toString() }
      );
    });
  }

  for (const transfer of transferQuantities) {
    const transferToUser = await resolveSplitRecipient(ctx, transfer.transferToUser);
    if (transferToUser === payingUser) {
      continue;
    }

    await transferToken(ctx, {
      from: payingUser,
      to: transferToUser,
      tokenInstanceKey: galaCurrencyKey,
      quantity: transfer.transferQuantity,
      allowancesToUse: [],
      authorizedOnBehalf: undefined
    }).catch((e) => {
      throw new PaymentRequiredError(
        `Payment Required. Failed to transferToken for splitFeeFormula ` +
          `defined for ${feeCode} feeCode: ` +
          `from payingUser: ${payingUser}, to transferToUser: ${transferToUser}` +
          `transferQuantity: ${transfer.transferQuantity.toString()} ` +
          `totalFeeQuantity: ${totalFeeQuantity.toString()}, ` +
          `Received error: ${e.message}`,
        { paymentQuantity: totalFeeQuantity.toString() }
      );
    });
  }
}

/**
 * The formula stores the alias the recipient used when it was defined. Resolve it again, so a
 * recipient stored as eth|<address> that has since registered under another alias is paid under
 * that alias instead of a key it no longer uses. If the stored alias can no longer be resolved,
 * for example because the recipient registered and then rotated its key, pay the stored alias
 * and log a warning instead of failing every payment for this fee code. The share then stays
 * under the stored alias until the formula is redefined.
 */
async function resolveSplitRecipient(ctx: GalaChainContext, storedRecipient: UserAlias): Promise<UserAlias> {
  try {
    return await resolveUserAlias(ctx, storedRecipient);
  } catch (e) {
    if (!(e instanceof ValidationFailedError)) {
      throw e;
    }
    ctx.logger.warn(
      `Fee split recipient ${storedRecipient} can no longer be resolved (${e.message}). ` +
        `Paying the stored alias; redefine the fee split formula with the recipient's current alias.`
    );
    return storedRecipient;
  }
}

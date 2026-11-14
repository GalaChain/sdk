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
import { TokenAllowance, TokenClaim } from "@gala-chain/api";
import { AllowanceType } from "@gala-chain/api";
import { BigNumber } from "bignumber.js";

import { GalaChainContext } from "../types";
import { putChainObject } from "../utils";
import { isAllowanceExpired } from "./checkAllowances";

/**
 * @description
 *
 * Given one or more `TokenAllowance` entries allocated to a single action,
 * apply the remaining quantity of each applicable allowance to the total quantity.
 *
 * Return `true` after accounting for the full spend. Write a `TokenClaim` entry
 * for each allowance used.
 *
 * Throws an exception if the full quantity cannot be
 * met by the provided allowances.
 *
 * This function expects `applicableAllowances` to be pre-filtered by `grantedTo` / `grantedBy`.
 * See also `verifyAndUseAllowances` for a function that includes these identity checks.
 *
 * @param ctx
 * @param quantity
 * @param applicableAllowances
 * @param allowanceType
 * @returns Promise<boolean>
 */
export async function useAllowances(
  ctx: GalaChainContext,
  quantity: BigNumber,
  applicableAllowances: TokenAllowance[],
  allowanceType: AllowanceType
): Promise<boolean> {
  ctx.logger.info(
    `UseAllowances: quantity: ${quantity.toFixed()}, number of allowances: ${applicableAllowances.length}`
  );

  let hasInfiniteAllowances = false;

  // Iterate through them subtracting the quantity and track total consumed
  let quantityRemaining = quantity;

  for (const tokenAllowance of applicableAllowances) {
    // Check if tokenAllowance is for the correct action type
    if (tokenAllowance.allowanceType !== allowanceType) {
      continue;
    }

    // Check if quantity to consume is 0, then exit.
    if (quantityRemaining.isEqualTo(0)) {
      break;
    } else if (quantityRemaining.isLessThan(0)) {
      throw Error(`Error using allowances. Value went under 0: ${quantityRemaining.toFixed()}`);
    }

    // Skip expired allowances https://app.shortcut.com/gala-games/story/27971/using-mint-allowances-may-debit-expired-allowances
    if (isAllowanceExpired(ctx, tokenAllowance)) {
      continue;
    }

    if (!tokenAllowance.uses.isGreaterThan(0)) {
      continue;
    }

    const quantityIsFinite = tokenAllowance.quantity.isFinite();
    const usesAreFinite = tokenAllowance.uses.isFinite();

    // An allowance with both unlimited quantity and unlimited uses authorizes the
    // full remaining quantity on its own. Clear the remaining amount and stop so
    // that later finite grants are not charged for quantity already authorized here.
    if (!quantityIsFinite && !usesAreFinite) {
      hasInfiniteAllowances = true;
      quantityRemaining = new BigNumber(0);
      break;
    }

    // Consume from this allowance, capped by its remaining quantity when the quantity is finite.
    const quantitySpent = tokenAllowance.quantitySpent ?? new BigNumber(0);
    const quantityToRemove: BigNumber = quantityIsFinite
      ? BigNumber.min(quantityRemaining, tokenAllowance.quantity.minus(quantitySpent))
      : quantityRemaining;

    if (quantityIsFinite) {
      tokenAllowance.quantitySpent = quantitySpent.plus(quantityToRemove);
    } else {
      hasInfiniteAllowances = true;
    }

    // Update running total of quantity to be removed
    quantityRemaining = quantityRemaining.minus(quantityToRemove);

    // Expend a use from the allowance
    tokenAllowance.usesSpent = (tokenAllowance.usesSpent ?? new BigNumber(0)).plus(1);

    // If all uses or the full quantity are spent, mark the allowance as expired.
    if (
      (usesAreFinite && tokenAllowance.usesSpent.isGreaterThanOrEqualTo(tokenAllowance.uses)) ||
      (quantityIsFinite && tokenAllowance.quantitySpent?.isGreaterThanOrEqualTo(tokenAllowance.quantity))
    ) {
      tokenAllowance.expires = ctx.txUnixTime;
    }

    // Create a claim on the allowance
    const newClaim = new TokenClaim();

    newClaim.ownerKey = tokenAllowance.grantedTo;
    newClaim.issuerKey = tokenAllowance.grantedBy;
    newClaim.collection = tokenAllowance.collection;
    newClaim.category = tokenAllowance.category;
    newClaim.type = tokenAllowance.type;
    newClaim.additionalKey = tokenAllowance.additionalKey;
    newClaim.instance = tokenAllowance.instance;
    newClaim.action = tokenAllowance.allowanceType;
    newClaim.quantity = quantityToRemove;
    newClaim.allowanceCreated = tokenAllowance.created;
    // 1-based claim sequence, offset by claims already recorded by an allowance this one replaced
    // at the same key, so the sequence keeps counting up instead of repeating an earlier claim's key.
    newClaim.claimSequence = (tokenAllowance.priorClaims ?? new BigNumber(0)).plus(tokenAllowance.usesSpent);
    newClaim.created = ctx.txUnixTime;

    await putChainObject(ctx, newClaim);
    await putChainObject(ctx, tokenAllowance);
  }

  // This means there was an exception because we should not have started
  // updating allowances if we didn't have enough and we should not have
  // gotten here unless we removed enough
  if (!quantityRemaining.isEqualTo(0) && !hasInfiniteAllowances) {
    throw Error(`Error using allowances. Quantity remaining did not reach 0: ${quantityRemaining}`);
  }

  return true;
}

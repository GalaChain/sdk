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
import { AllowanceKey, ChainObject, TokenAllowance } from "@gala-chain/api";
import BigNumber from "bignumber.js";

import { resolveUserAlias } from "../services";
import { GalaChainContext } from "../types";
import { getObjectByKey, putChainObject } from "../utils";
import { StaleAllowanceRefreshError, UnauthorizedAllowanceRefreshError } from "./AllowanceError";

export interface AllowanceType {
  allowanceKey: AllowanceKey;
  uses: BigNumber;
  expires: number;
  expectedUses?: BigNumber;
  expectedExpires?: number;
}

async function refreshAllowanceProperties(
  ctx: GalaChainContext,
  allowanceKey: AllowanceKey,
  uses: BigNumber,
  expires: number,
  expectedUses?: BigNumber,
  expectedExpires?: number
): Promise<TokenAllowance> {
  const allowanceKeys: Array<string> = [
    allowanceKey.grantedTo,
    allowanceKey.collection,
    allowanceKey.category,
    allowanceKey.type,
    allowanceKey.additionalKey,
    allowanceKey.instance.toFixed(),
    allowanceKey.allowanceType.toString(),
    allowanceKey.grantedBy,
    allowanceKey.created.toString()
  ];

  const compositeKey = ChainObject.getCompositeKeyFromParts(TokenAllowance.INDEX_KEY, allowanceKeys);

  const allowance: TokenAllowance = await getObjectByKey(ctx, TokenAllowance, compositeKey);

  // A caller can sign a refresh against the uses/expires it last observed. If a different
  // refresh has already changed the allowance since then, this request is stale and must not
  // silently overwrite the newer restriction with the (now outdated) values it was signed for.
  const usesMismatch = expectedUses !== undefined && !expectedUses.isEqualTo(allowance.uses);
  const expiresMismatch = expectedExpires !== undefined && expectedExpires !== allowance.expires;

  if (usesMismatch || expiresMismatch) {
    throw new StaleAllowanceRefreshError(
      compositeKey,
      { uses: expectedUses?.toFixed(), expires: expectedExpires },
      { uses: allowance.uses.toFixed(), expires: allowance.expires }
    );
  }

  // This method supports update of uses or expiration date,
  // but not quantity, which would require more complex checks of
  // user TokenBalance for Lock/Use etc., and Token supply/capacity etc. for Mints.
  allowance.uses = uses;
  allowance.expires = expires;

  await putChainObject(ctx, allowance);

  return allowance;
}

/**
 * @description
 *
 * Lookup existing `TokenAllowance` entries by composite key, and set the
 * expires timestamp and the uses property to new values.
 *
 * Used for extending the duration of existing allowances. Can also be used to
 * revoke existing allowances by setting uses to 0 or expires to a valid
 * non-zero timestamp in the past.
 *
 * @param ctx
 * @param allowances
 * @returns Promise<TokenAllowance[]>
 */
export async function refreshAllowances(
  ctx: GalaChainContext,
  allowances: AllowanceType[]
): Promise<TokenAllowance[]> {
  const results: TokenAllowance[] = [];

  for (const allowance of allowances) {
    // Resolve the embedded identities to their canonical aliases so the
    // authorization check and the record lookup use the same key as the stored
    // allowance, instead of a divergent literal reference.
    const grantedBy = await resolveUserAlias(ctx, allowance.allowanceKey.grantedBy);
    const grantedTo = await resolveUserAlias(ctx, allowance.allowanceKey.grantedTo);

    if (grantedBy !== ctx.callingUser) {
      throw new UnauthorizedAllowanceRefreshError(ctx.callingUser, grantedBy);
    }

    const resolvedAllowanceKey = Object.assign(new AllowanceKey(), allowance.allowanceKey, {
      grantedBy,
      grantedTo
    });

    const update = await refreshAllowanceProperties(
      ctx,
      resolvedAllowanceKey,
      allowance.uses,
      allowance.expires,
      allowance.expectedUses,
      allowance.expectedExpires
    );

    results.push(update);
  }

  return results;
}

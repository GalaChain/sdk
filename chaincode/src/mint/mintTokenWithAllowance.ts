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
  AllowanceType,
  TokenClassKey,
  TokenInstance,
  TokenInstanceKey,
  TokenInstanceQueryKey,
  UserAlias,
  createValidDTO
} from "@gala-chain/api";
import { BigNumber } from "bignumber.js";

import { grantAllowance } from "../allowances";
import { GalaChainContext } from "../types";
import { MintTokenWithAllowanceInstanceError } from "./MintError";
import { mintToken } from "./mintToken";

export interface MintTokenWithAllowanceParams {
  tokenClassKey: TokenClassKey;
  tokenInstance: BigNumber;
  owner: UserAlias;
  quantity: BigNumber;
}

export async function mintTokenWithAllowance(
  ctx: GalaChainContext,
  params: MintTokenWithAllowanceParams
): Promise<Array<TokenInstanceKey>> {
  const { tokenClassKey, tokenInstance, quantity, owner } = params;

  // The granted mint allowance is redeemed at the fungible instance, so the grant must
  // target the same instance. Reject a noncanonical instance instead of creating a grant
  // in an incompatible namespace.
  if (!tokenInstance.isEqualTo(TokenInstance.FUNGIBLE_TOKEN_INSTANCE)) {
    throw new MintTokenWithAllowanceInstanceError(tokenInstance);
  }

  const grantedAllowances = await grantAllowance(ctx, {
    tokenInstance: await createValidDTO(TokenInstanceQueryKey, { ...tokenClassKey, instance: tokenInstance }),
    allowanceType: AllowanceType.Mint,
    quantities: [{ user: ctx.callingUser, quantity }],
    uses: new BigNumber("1"),
    expires: 0
  });

  // Redeem the allowance just granted for this call, so the mint spends it rather than an older
  // eligible grant. That keeps the new grant from being left unused, where a later call sharing
  // the same creation time would then be rejected as an overwrite of a still-useable allowance.
  const tokenInstanceArray = await mintToken(ctx, {
    tokenClassKey: tokenClassKey,
    owner,
    quantity,
    authorizedOnBehalf: undefined,
    applicableAllowances: grantedAllowances
  });

  return tokenInstanceArray;
}

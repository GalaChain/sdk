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
  UserAlias,
  UserRef,
  UserRefValidationResult,
  ValidationFailedError,
  asValidUserAlias,
  signatures,
  validateUserRef
} from "@gala-chain/api";

import { GalaChainContext } from "../types";
import { PublicKeyService } from "./PublicKeyService";

export async function resolveUserAliases(
  ctx: GalaChainContext,
  userRefs: UserRef[] | undefined
): Promise<UserAlias[]> {
  const aliases: UserAlias[] = [];
  for (const userRef of userRefs ?? []) {
    aliases.push(await resolveUserAlias(ctx, userRef));
  }
  return aliases;
}

/**
 * Returns the user a token operation acts for: the canonical alias of the on-behalf subject when
 * one is given, otherwise the calling user. Allowance lookup, ownership comparisons, cleanup and
 * consumption must all use this one spelling, or the same user given as eth|<address> and as its
 * registered alias is treated as two different users.
 */
export async function resolveActingUser(
  ctx: GalaChainContext,
  authorizedOnBehalf: { callingOnBehalf: string } | undefined
): Promise<UserAlias> {
  if (authorizedOnBehalf === undefined) {
    return ctx.callingUser;
  }
  return resolveUserAlias(ctx, authorizedOnBehalf.callingOnBehalf);
}

export async function resolveUserAlias(ctx: GalaChainContext, userRef: string): Promise<UserAlias> {
  const res = validateUserRef(userRef);

  if (res === UserRefValidationResult.VALID_SYSTEM_USER) {
    return userRef as UserAlias;
  }

  if (res === UserRefValidationResult.VALID_USER_ALIAS) {
    if (userRef.startsWith("eth|")) {
      return await resolveAliasFromEthAddress(ctx, userRef.slice(4), { followRotatedAlias: true });
    }

    rejectInvalidatedAlias(userRef);
    return userRef as UserAlias;
  }

  if (res === UserRefValidationResult.VALID_ETH_ADDRESS) {
    return await resolveAliasFromEthAddress(ctx, userRef, { followRotatedAlias: false });
  }

  const key = UserRefValidationResult[res];
  throw new ValidationFailedError(`Invalid user reference (${key}): ${userRef}`, { userRef });
}

/**
 * Returns the stable `eth|<address>` alias for a reference that denotes an
 * Ethereum address, or undefined for any other reference. This matches the
 * form stored before the address is registered under a separate alias, so a
 * specifically stored eth| reference can be targeted directly instead of being
 * retargeted to the alias its address was later registered under.
 */
export function ethAliasFromUserRef(userRef: string): UserAlias | undefined {
  const res = validateUserRef(userRef);

  const rawEthAddress =
    res === UserRefValidationResult.VALID_ETH_ADDRESS
      ? userRef
      : res === UserRefValidationResult.VALID_USER_ALIAS && userRef.startsWith("eth|")
        ? userRef.slice(4)
        : undefined;

  if (rawEthAddress === undefined) {
    return undefined;
  }

  return asValidUserAlias(`eth|${signatures.normalizeEthAddress(rawEthAddress)}`);
}

async function resolveAliasFromEthAddress(
  ctx: GalaChainContext,
  rawEthAddress: string,
  options: { followRotatedAlias: boolean }
): Promise<UserAlias> {
  const ethAddress = signatures.normalizeEthAddress(rawEthAddress);
  const userProfile = await PublicKeyService.getUserProfile(ctx, ethAddress);
  const actualAlias = userProfile?.alias ?? asValidUserAlias(`eth|${ethAddress}`);

  if (actualAlias === invalidatedUserAlias && options.followRotatedAlias) {
    // A rotated eth| identity keeps eth|<address> as its account alias even though the
    // address profile is invalidated. Keep that alias resolvable while a public key is
    // still registered under it. The bare address is not followed: it now belongs to a
    // retired key, so it is rejected below like any other invalidated address.
    const stableAlias = asValidUserAlias(`eth|${ethAddress}`);
    const publicKey = await PublicKeyService.getPublicKey(ctx, stableAlias);
    if (publicKey !== undefined) {
      return stableAlias;
    }
  }

  rejectInvalidatedAlias(actualAlias);
  return actualAlias;
}

export const invalidatedUserAlias = "client|invalidated";

function rejectInvalidatedAlias(alias: string): void {
  if (alias === invalidatedUserAlias) {
    throw new ValidationFailedError(`Invalid user reference: ${alias}`, { userRef: alias });
  }
}

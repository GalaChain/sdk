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
  RuntimeError,
  TokenBalance,
  TokenClass,
  TokenInstanceKey,
  UserAlias,
  ValidationFailedError
} from "@gala-chain/api";
import BigNumber from "bignumber.js";

import { fetchOrCreateBalance } from "../balances";
import { InvalidDecimalError, fetchTokenClass, fetchTokenInstance } from "../token";
import { GalaChainContext } from "../types";
import { putChainObject } from "../utils";
import { MissingLockError, NonFungibleUnlockQuantityError, UnlockForbiddenUserError } from "./LockError";

export interface UnlockTokenParams {
  tokenInstanceKey: TokenInstanceKey;
  name: string | undefined;
  quantity: BigNumber | undefined;
  owner: UserAlias | undefined;
  // When false, the token class authority bypass is not used, so only holds the
  // calling user created or locks as authority are released. Defaults to true.
  useTokenAuthority?: boolean;
}

export async function unlockToken(
  ctx: GalaChainContext,
  { tokenInstanceKey, name, quantity, owner, useTokenAuthority }: UnlockTokenParams
): Promise<TokenBalance> {
  if (tokenInstanceKey.isFungible()) {
    const tokenClass = await fetchTokenClass(ctx, tokenInstanceKey);

    if (tokenClass.isNonFungible) {
      throw new NonFungibleUnlockQuantityError(tokenInstanceKey.toStringKey());
    }

    return unlockFungibleToken(
      ctx,
      { tokenInstanceKey, name, quantity, owner, useTokenAuthority },
      tokenClass
    );
  }

  const tokenInstance = await fetchTokenInstance(ctx, tokenInstanceKey);

  // owner is always present for NFT instances - throwing to detect potential issues
  if (tokenInstance.owner === undefined) {
    throw new RuntimeError(`Token instance ${tokenInstanceKey.toStringKey()} has no owner`);
  }

  const balance = await fetchOrCreateBalance(ctx, tokenInstance.owner, tokenInstanceKey.getTokenClassKey());
  // Unlike unlockFungibleToken, this matches a vesting hold even before its vesting start, so
  // the authorized releaser can cancel an NFT vesting hold early.
  const applicableHold = balance.findLockedHold(tokenInstanceKey.instance, name, ctx.txUnixTime);

  // determine if user is authorized to unlock
  const authorized =
    applicableHold !== undefined
      ? balance.isNftHoldReleasableBy(applicableHold, ctx.callingUser)
      : balance.owner === ctx.callingUser;

  // if calling user is not authorized, the token class authority can unlock, unless
  // the caller opted out of that bypass to release only its own named holds
  if (!authorized) {
    const tokenClass = await fetchTokenClass(ctx, tokenInstanceKey);
    const isTokenAuthority = (useTokenAuthority ?? true) && tokenClass.authorities.includes(ctx.callingUser);

    if (!isTokenAuthority) {
      throw new UnlockForbiddenUserError(ctx.callingUser, tokenInstanceKey.toStringKey());
    }
  }

  if (applicableHold === undefined) {
    // No hold matches the requested name. If another active hold still locks
    // this instance, reject so that a name mismatch is not reported as success.
    const stillLocked = balance
      .getUnexpiredLockedHolds(ctx.txUnixTime)
      .some((h) => h.instanceId.isEqualTo(tokenInstanceKey.instance) && !h.isVestingStarted(ctx.txUnixTime));

    if (stillLocked) {
      throw new MissingLockError(tokenInstanceKey.instance, name);
    }

    // otherwise we assume the lock may have expired or been unlocked already
    return balance;
  }

  balance.unlockInstance(applicableHold.instanceId, name, ctx.txUnixTime);

  await putChainObject(ctx, balance);

  return balance;
}

export async function unlockFungibleToken(
  ctx: GalaChainContext,
  { tokenInstanceKey, name, quantity, owner, useTokenAuthority }: UnlockTokenParams,
  tokenClass: TokenClass
): Promise<TokenBalance> {
  owner = owner ?? ctx.callingUser;
  const quantityToUnlock = quantity ?? new BigNumber("0");

  if (quantityToUnlock.isEqualTo("0")) {
    throw new ValidationFailedError(`Quantity not provided for Unlock Fungible Token Request.`);
  }

  const decimalPlaces = quantityToUnlock.decimalPlaces() ?? 0;
  if (decimalPlaces > tokenClass.decimals) {
    throw new InvalidDecimalError(quantityToUnlock, tokenClass.decimals);
  }

  // determine if user is authorized to unlock
  // if calling user is not authorized, the token class authority can unlock, unless
  // the caller opted out of that bypass to release only its own named holds
  const isTokenAuthority = (useTokenAuthority ?? true) && tokenClass.authorities.includes(ctx.callingUser);

  const balance = await fetchOrCreateBalance(ctx, owner, tokenInstanceKey.getTokenClassKey());

  balance.unlockQuantity(quantityToUnlock, ctx.txUnixTime, name, ctx.callingUser, isTokenAuthority);

  await putChainObject(ctx, balance);

  return balance;
}

export async function unlockTokens(
  ctx: GalaChainContext,
  params: UnlockTokenParams[]
): Promise<TokenBalance[]> {
  const balances: TokenBalance[] = [];

  for (const p of params) {
    const balance = await unlockToken(ctx, p);
    balances.push(balance);
  }

  return balances;
}

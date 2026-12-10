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
  ChainCallDTO,
  ChainError,
  ChainObject,
  ErrorCode,
  FeeAuthorizationDto,
  FeeAuthorizationResDto,
  FeePendingBalance,
  FeeVerificationDto,
  UnauthorizedError,
  ValidationFailedError
} from "@gala-chain/api";
import BigNumber from "bignumber.js";
import { plainToClass as plainToInstance } from "class-transformer";

import { ensureIsAuthenticatedBy } from "../contracts";
import { UniqueTransactionService, resolveUserAlias } from "../services";
import { GalaChainContext } from "../types";
import { getObjectByKey, putChainObject } from "../utils";

/**
 * @description
 *
 * For Cross-Channel Fees. Executed by an authorized channel identity.
 * This action records a pending authorization of $GALA to cover
 * in-channel fees. The pending balance represent a previously-burned
 * quantity of $GALA authorized on GalaChain's asset channel.
 *
 * This method is intended to be executed on secondary/external channels,
 * where users do not hold a $GALA balance within the channel's on-chain
 * World State. An authoriative channel identity is expected to
 * call this method, effectively verifying the burn from the asset channel
 * and asserting that validation on-chain within the secondary channel.
 *
 * This is the second phase in the two phase cross-channel flow. The
 * first phase is executed by an end user identity on GalaChain's asset
 * channel, using the `AuthorizeFee` method defined
 * on the `GalaChainFeeContract`.
 *
 * @param ctx
 * @param dto
 * @returns
 */
export async function creditFeeBalance(
  ctx: GalaChainContext,
  dto: FeeVerificationDto
): Promise<FeeAuthorizationResDto> {
  const { authorization, authority, quantity, feeAuthorizationKey } = dto;

  const authzDto: FeeAuthorizationDto = ChainCallDTO.deserialize(FeeAuthorizationDto, authorization);

  // Resolve both references to canonical aliases so channel-local spellings of the
  // same identity stay consistent across the burn and credit phases.
  const authorizedBy = await resolveUserAlias(ctx, authzDto.authority);

  const authenticatedBy = await ensureIsAuthenticatedBy(ctx, authzDto, authorizedBy, undefined, {
    allowRetiredKey: true
  });

  if ((await resolveUserAlias(ctx, authority)) !== authorizedBy) {
    throw new UnauthorizedError(
      `FeeVerificationDto.authority (${authority} !== FeeAuthorizationDto.authority (${authzDto.authority}))`
    );
  }

  if (!quantity.isEqualTo(authzDto.quantity)) {
    throw new ValidationFailedError(
      `FeeVerificationDto.quantity ${quantity.toString()} !== FeeAuthorizationDto.quantity (${authzDto.quantity.toString()})`
    );
  }

  // When the authorizing user allocated the burn to a specific destination channel, the credit
  // may only be applied on that channel. This keeps a single authorization from being credited
  // on more than one channel, since replay markers are scoped to each channel's world state.
  const boundChannel = authzDto.destinationChannel;
  if (typeof boundChannel === "string" && boundChannel.length > 0) {
    const executingChannel = ctx.stub.getChannelID();
    if (boundChannel !== executingChannel) {
      throw new ValidationFailedError(
        `Fee authorization is allocated to channel ${boundChannel} and cannot be credited on channel ${executingChannel}.`
      );
    }
  }

  const signedKey = authzDto.uniqueKey;
  if (typeof signedKey !== "string" || signedKey.length === 0) {
    throw new ValidationFailedError("Fee authorization is missing its unique key.");
  }

  // The signed proof key and the burn-reference key are reserved under the identity that
  // signed the authorization and kept in distinct roles, so independent authorizations that
  // happen to share a caller-local key, or a proof key that equals another reference key, do
  // not collide. The scope is the signing key's address, which the signature fixes, not the
  // alias the authority resolves to now: that alias changes when the user registers, and a
  // re-submitted authorization would then get fresh keys. A multisig authorization has no
  // single signing key, so it is scoped by the multisig alias, which does not change. The
  // scoped records reject a genuine duplicate of the same proof or reference, and the
  // pre-scoping single-part records stay blocking.
  const replayScope = authenticatedBy.ethAddress ? `eth|${authenticatedBy.ethAddress}` : authorizedBy;
  const proofReplayKey = `fee-authorization-proof|${replayScope}|${signedKey}`;
  const referenceReplayKey = `fee-authorization-reference|${replayScope}|${feeAuthorizationKey}`;

  await UniqueTransactionService.ensureUniqueKeyNotConsumed(ctx, signedKey);
  if (signedKey !== feeAuthorizationKey) {
    await UniqueTransactionService.ensureUniqueKeyNotConsumed(ctx, feeAuthorizationKey);
  }

  // Both keys are flagged to roll back with the credit, so a failed outer transaction does
  // not keep them while discarding the pending-balance increase they back.
  await UniqueTransactionService.ensureUniqueTransaction(ctx, proofReplayKey, {
    global: true,
    rollbackWithEffect: true
  });
  await UniqueTransactionService.ensureUniqueTransaction(ctx, referenceReplayKey, {
    global: true,
    rollbackWithEffect: true
  });

  const userPendingAuthorizationBalanceChainKeys = [authorizedBy];

  const userPendingAuthorizationBalanceChainKey = ChainObject.getCompositeKeyFromParts(
    FeePendingBalance.INDEX_KEY,
    userPendingAuthorizationBalanceChainKeys
  );

  // Only a missing record is a legitimate first credit. A read or parse failure is not proof
  // of absence, so propagate it instead of overwriting an existing pending balance with a
  // fresh zero record.
  const existingBalance: FeePendingBalance | ChainError = await getObjectByKey(
    ctx,
    FeePendingBalance,
    userPendingAuthorizationBalanceChainKey
  ).catch((e) => ChainError.from(e));

  if (existingBalance instanceof ChainError && existingBalance.code !== ErrorCode.NOT_FOUND) {
    throw existingBalance;
  }

  const userPendingAuthorizationBalance =
    (existingBalance instanceof FeePendingBalance ? existingBalance : undefined) ??
    plainToInstance(FeePendingBalance, {
      owner: authorizedBy,
      quantity: new BigNumber("0"),
      created: ctx.txUnixTime
    });

  const existingQuantity = userPendingAuthorizationBalance.quantity;

  userPendingAuthorizationBalance.quantity = quantity.plus(existingQuantity);

  await putChainObject(ctx, userPendingAuthorizationBalance);

  const created = ctx.txUnixTime;
  const txId = ctx.stub.getTxID();

  const res = plainToInstance(FeeAuthorizationResDto, {
    authority: authorizedBy,
    authorization,
    created,
    txId,
    quantity,
    feeAuthorizationKey
  });

  return res;
}

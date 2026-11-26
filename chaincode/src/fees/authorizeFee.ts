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
  ChainError,
  ConflictError,
  ErrorCode,
  FeeAuthorization,
  FeeAuthorizationDto,
  FeeAuthorizationResDto,
  FeeProperties,
  TokenInstanceKey,
  UnauthorizedError,
  createValidDTO
} from "@gala-chain/api";
import { plainToClass as plainToInstance } from "class-transformer";

import { burnTokens } from "../burns";
import { resolveUserAlias } from "../services";
import { GalaChainContext } from "../types";
import { getObjectByKey, putChainObject } from "../utils";
import { txUnixTimeToDateIndexKeys } from "../utils";
import { fetchGalaFeeProperties } from "./galaFeeProperties";

/**
 * @description
 *
 * For Cross-Channel Fees. Executed by an end user in GalaChain's
 * asset channel where the $GALA token is defined. This action
 * burns $GALA on the assets channel and writes a `FeeAuthorization` record
 * to chain.
 *
 * `FeeAuthorization` entries recorded in the ledger of the assets channel
 * represent a burn intended to cover a fee in a different channel.
 *
 * This is the first phase in the two phase cross-channel flow. The second phase
 * invovles an authorized channel authority executing `CreditFeeBalance` on the
 * cross-channel with the resulting details of a successful `authorizeFee` call.
 *
 * @param ctx
 * @param dto
 * @returns Promise<FeeAuthorizationResDto>
 */
export async function authorizeFee(
  ctx: GalaChainContext,
  dto: FeeAuthorizationDto
): Promise<FeeAuthorizationResDto> {
  const authorizingUser = ctx.callingUser;
  const requestedAuthority = await resolveUserAlias(ctx, dto.authority);

  if (authorizingUser !== requestedAuthority) {
    throw new UnauthorizedError(
      `ctx.callingUser (${authorizingUser} !== FeeAuthorizationDto.authority (${dto.authority}))`
    );
  }

  const feeTokenProperties = await fetchGalaFeeProperties(ctx);

  if (feeTokenProperties instanceof ChainError && feeTokenProperties.code === ErrorCode.NOT_FOUND) {
    // if the feeToken is not defined, no fee can be charged
    throw feeTokenProperties;
  }

  const { collection, category, type, additionalKey, instance } = feeTokenProperties as FeeProperties;
  const galaCurrencyKey: TokenInstanceKey = plainToInstance(TokenInstanceKey, {
    collection,
    category,
    type,
    additionalKey,
    instance
  });

  const burnQuantity: BurnTokenQuantity = {
    quantity: dto.quantity,
    tokenInstanceKey: galaCurrencyKey
  };

  const authority = authorizingUser;
  const { quantity } = dto;
  const created = ctx.txUnixTime;
  const txId = ctx.stub.getTxID();

  const { year, month, day } = txUnixTimeToDateIndexKeys(ctx.txUnixTime);

  const feeAuthorizationKey = FeeAuthorization.getStringKeyFromParts([authority, year, month, day, txId]);

  const authorizationCompositeKey = FeeAuthorization.getCompositeKeyFromParts(FeeAuthorization.INDEX_KEY, [
    authority,
    year,
    month,
    day,
    txId
  ]);

  // Only a missing record means no prior authorization was recorded in this transaction. A
  // read or parse failure is not proof of absence, so propagate it instead of treating the
  // slot as free and recording a second authorization over it.
  const existingAuthorization: FeeAuthorization | ChainError = await getObjectByKey(
    ctx,
    FeeAuthorization,
    authorizationCompositeKey
  ).catch((e) => ChainError.from(e));

  if (existingAuthorization instanceof ChainError && existingAuthorization.code !== ErrorCode.NOT_FOUND) {
    throw existingAuthorization;
  }

  if (existingAuthorization instanceof FeeAuthorization) {
    throw new ConflictError(
      `FeeAuthorization already recorded for authority ${authority} in transaction ${txId}. ` +
        `Repeated fee authorizations within the same transaction are not permitted.`
    );
  }

  await burnTokens(ctx, {
    owner: authorizingUser,
    toBurn: [burnQuantity]
  });

  const authorizationRecord: FeeAuthorization = plainToInstance(FeeAuthorization, {
    authority,
    year,
    month,
    day,
    txId,
    quantity,
    destinationChannel: dto.destinationChannel
  });

  await putChainObject(ctx, authorizationRecord);

  const authorization = dto.serialize();

  const res: FeeAuthorizationResDto = await createValidDTO(FeeAuthorizationResDto, {
    authorization,
    authority,
    created,
    txId,
    quantity,
    feeAuthorizationKey
  });

  return res;
}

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
import BigNumber from "bignumber.js";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  ArrayUnique,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Min,
  ValidateIf,
  ValidateNested
} from "class-validator";
import { JSONSchema } from "class-validator-jsonschema";

import { BigNumberIsNotNegative, BigNumberIsPositive, BigNumberProperty, IsUserRef } from "../validators";
import { LockTokenQuantity } from "./LockTokenQuantity";
import { TokenInstance, TokenInstanceKey } from "./TokenInstance";
import { UserRef } from "./UserRef";
import { SubmitCallDTO } from "./dtos";

function lockTokenQuantityIdentity(entry: LockTokenQuantity): string {
  const tokenInstanceKey = entry?.tokenInstanceKey;
  if (!tokenInstanceKey) {
    return "";
  }

  const instance = BigNumber.isBigNumber(tokenInstanceKey.instance)
    ? tokenInstanceKey.instance.toString()
    : `${tokenInstanceKey.instance ?? ""}`;

  const parts = [
    tokenInstanceKey.collection,
    tokenInstanceKey.category,
    tokenInstanceKey.type,
    tokenInstanceKey.additionalKey,
    instance,
    entry.owner ?? ""
  ];

  return parts
    .map((part) => {
      const value = `${part ?? ""}`;
      return `${value.length}:${value}`;
    })
    .join("|");
}

@JSONSchema({
  description: "Describes an action to lock a token."
})
export class LockTokenDto extends SubmitCallDTO {
  @JSONSchema({
    description: "The current owner of tokens. If the value is missing, chaincode caller is used."
  })
  @IsOptional()
  @IsUserRef()
  owner?: UserRef;

  @JSONSchema({
    description:
      "User who will be able to unlock token. " +
      "If the value is missing, then token owner and lock creator can unlock " +
      "in all cases token authority can unlock token. " +
      "When locking on behalf of another owner through a Lock allowance, the calling user " +
      "chooses this value; the allowance only authorizes the locked quantity and does not " +
      "bind or limit lockAuthority."
  })
  @IsOptional()
  @IsUserRef()
  lockAuthority?: UserRef;

  @JSONSchema({
    description:
      "Token instance of token to be locked. In case of fungible tokens, tokenInstance.instance field " +
      `should be set to ${TokenInstance.FUNGIBLE_TOKEN_INSTANCE}.`
  })
  @ValidateNested()
  @Type(() => TokenInstanceKey)
  @IsNotEmpty()
  tokenInstance: TokenInstanceKey;

  @JSONSchema({
    description: "The quantity of token units to be locked."
  })
  @BigNumberIsPositive()
  @BigNumberProperty()
  quantity: BigNumber;

  @JSONSchema({
    description:
      "When set, the locked quantity becomes spendable at this time. " +
      "Cancellation of a vesting hold before this time differs by token kind: on an NFT, the " +
      "owner, lock creator, lockAuthority, or token authority can still unlock it early through " +
      "the normal unlock operation; on a fungible token, the normal unlock operation always " +
      "skips vesting holds, so none of those parties can unlock or reduce it before this time."
  })
  @Min(0)
  @IsInt()
  @IsOptional()
  public vestingPeriodStart?: number | undefined;
}

@JSONSchema({
  description: "Describes an action to lock multiple tokens."
})
export class LockTokensDto extends SubmitCallDTO {
  static MAX_ARR_SIZE = 1000;

  @JSONSchema({
    description:
      "User who will be able to unlock token. " +
      "If the value is missing, then token owner and lock creator can unlock " +
      "in all cases token authority can unlock token. " +
      "When locking on behalf of another owner through a Lock allowance, the calling user " +
      "chooses this value; the allowance only authorizes the locked quantity and does not " +
      "bind or limit lockAuthority."
  })
  @IsOptional()
  @IsUserRef()
  lockAuthority?: UserRef;

  @JSONSchema({
    description:
      "Array of token instances of token to be locked. In case of fungible tokens, tokenInstance.instance field " +
      `should be set to ${TokenInstance.FUNGIBLE_TOKEN_INSTANCE}. ` +
      `Max size: ${LockTokensDto.MAX_ARR_SIZE}.`
  })
  @ArrayNotEmpty()
  @ArrayMaxSize(LockTokensDto.MAX_ARR_SIZE)
  @ArrayUnique(lockTokenQuantityIdentity)
  @Type(() => LockTokenQuantity)
  @ValidateNested({ each: true })
  tokenInstances: Array<LockTokenQuantity>;

  @JSONSchema({
    description:
      "Name for the token holds (optional). This name will be applied to all token holds created by this Lock."
  })
  @IsString()
  @IsNotEmpty()
  @IsOptional()
  name?: string;

  @JSONSchema({
    description:
      "Unix epoch timestamp in milliseconds (ms) when token holds created by this lock expire. " +
      "0 means no expiration. The optional name applies to all holds from this lock. " +
      "When locking on behalf of another owner through a Lock allowance, the calling user " +
      "chooses this value; the allowance only authorizes the locked quantity and does not " +
      "bind or limit the expiration."
  })
  @Min(0)
  @IsInt()
  @IsOptional()
  public expires?: number;
}

@JSONSchema({
  description: "Describes an action to unlock a token."
})
export class UnlockTokenDto extends SubmitCallDTO {
  @JSONSchema({
    description: "Token instance of token to be unlocked."
  })
  @ValidateNested()
  @Type(() => TokenInstanceKey)
  @IsNotEmpty()
  tokenInstance: TokenInstanceKey;

  @JSONSchema({
    description: "Optional quantity for unlocking fungible tokens. Not for use with NFT token instances."
  })
  @IsOptional()
  @ValidateIf((dto: UnlockTokenDto) => {
    const instance = dto.tokenInstance?.instance;
    return instance !== undefined && TokenInstance.isFungible(instance);
  })
  @BigNumberIsPositive()
  @BigNumberProperty()
  quantity?: BigNumber;

  @JSONSchema({
    description: "Optional. Owner of the token. Calling User by default. Usable by Token Authorities only."
  })
  @IsOptional()
  @IsUserRef()
  owner?: UserRef;

  @JSONSchema({
    description:
      "Optional. name property of the lockedHold defined on the balance. undefined by default. Usable by Token Authorities only."
  })
  @IsOptional()
  @IsNotEmpty()
  lockedHoldName?: string;
}

@JSONSchema({
  description: "Describes an action to unlock multiple tokens."
})
export class UnlockTokensDto extends SubmitCallDTO {
  static MAX_ARR_SIZE = 1000;

  @JSONSchema({
    description:
      "Array of token instances of token to be locked. In case of fungible tokens, tokenInstance.instance field " +
      `should be set to ${TokenInstance.FUNGIBLE_TOKEN_INSTANCE}. ` +
      `Max size: ${UnlockTokensDto.MAX_ARR_SIZE}.`
  })
  @ArrayNotEmpty()
  @ArrayMaxSize(UnlockTokensDto.MAX_ARR_SIZE)
  @ArrayUnique(lockTokenQuantityIdentity)
  @Type(() => LockTokenQuantity)
  @ValidateNested({ each: true })
  tokenInstances: Array<LockTokenQuantity>;

  @JSONSchema({
    description:
      "Name for the token holds (optional). Only token holds with this name will be Unlocked if provided."
  })
  @IsString()
  @IsNotEmpty()
  @IsOptional()
  name?: string;
}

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
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsPositive,
  IsString,
  Max,
  Min,
  ValidateIf,
  ValidateNested
} from "class-validator";
import { JSONSchema } from "class-validator-jsonschema";

import {
  ArrayUniqueObjects,
  BigNumberIsInteger,
  BigNumberIsIntegerOrInfinity,
  BigNumberIsNotNegative,
  BigNumberIsPositive,
  BigNumberProperty,
  EnumProperty,
  IsUserRef
} from "../validators";
import { GrantAllowanceQuantity } from "./GrantAllowance";
import { TokenAllowance } from "./TokenAllowance";
import { TokenInstance, TokenInstanceKey, TokenInstanceQueryKey } from "./TokenInstance";
import { UserRef } from "./UserRef";
import { AllowanceKey, AllowanceType } from "./common";
import { ChainCallDTO, SubmitCallDTO } from "./dtos";

@JSONSchema({
  description: "Contains parameters for fetching allowances with pagination."
})
export class FetchAllowancesDto extends ChainCallDTO {
  static readonly MAX_LIMIT = 10 * 1000;
  static readonly DEFAULT_LIMIT = 1000;

  @JSONSchema({
    description: "A user who can use an allowance."
  })
  @IsUserRef()
  grantedTo: UserRef;

  @JSONSchema({
    description: "Token collection. Optional, but required if category is provided."
  })
  @ValidateIf((o) => o.collection !== undefined || o.category !== undefined)
  @IsNotEmpty()
  collection?: string;

  @JSONSchema({
    description: "Token category. Optional, but required if type is provided."
  })
  @ValidateIf((o) => o.category !== undefined || o.type !== undefined)
  @IsNotEmpty()
  category?: string;

  @JSONSchema({
    description: "Token type. Optional, but required if additionalKey is provided."
  })
  @ValidateIf((o) => o.type !== undefined || o.additionalKey !== undefined)
  @IsNotEmpty()
  type?: string;

  @JSONSchema({
    description: "Token additionalKey. Optional, but required if instance is provided."
  })
  @ValidateIf((o) => o.additionalKey !== undefined || o.instance !== undefined)
  @IsNotEmpty()
  additionalKey?: string;

  @JSONSchema({
    description: "Token instance. Optional, but required if allowanceType is provided"
  })
  @ValidateIf((o) => o.instance !== undefined || o.allowanceType !== undefined)
  @IsNotEmpty()
  instance?: string;

  @IsOptional()
  @EnumProperty(AllowanceType)
  allowanceType?: AllowanceType;

  @JSONSchema({
    description: "User who granted allowances."
  })
  @IsOptional()
  @IsUserRef()
  grantedBy?: UserRef;

  @JSONSchema({
    description: "Page bookmark. If it is undefined, then the first page is returned."
  })
  @IsOptional()
  @IsNotEmpty()
  bookmark?: string;

  @JSONSchema({
    description:
      `Page size limit. ` +
      `Defaults to ${FetchAllowancesDto.DEFAULT_LIMIT}, max possible value ${FetchAllowancesDto.MAX_LIMIT}. ` +
      "Note you will likely get less results than the limit, because the limit is applied before additional filtering."
  })
  @IsOptional()
  @Max(FetchAllowancesDto.MAX_LIMIT)
  @Min(1)
  @IsInt()
  limit?: number;
}

@JSONSchema({
  description:
    "Contains parameters for fetching allowances. " +
    "Deprecated since 2023-05-29. Please use version with pagination."
})
/**
 * @deprecated
 */
export class FetchAllowancesLegacyDto extends ChainCallDTO {
  @JSONSchema({
    description: "A user who can use an allowance."
  })
  @IsUserRef()
  grantedTo: UserRef;

  @JSONSchema({
    description: "Token collection. Optional, but required if category is provided."
  })
  @ValidateIf((o) => o.collection !== undefined || o.category !== undefined)
  @IsNotEmpty()
  collection?: string;

  @JSONSchema({
    description: "Token category. Optional, but required if type is provided."
  })
  @ValidateIf((o) => o.category !== undefined || o.type !== undefined)
  @IsNotEmpty()
  category?: string;

  @JSONSchema({
    description: "Token type. Optional, but required if additionalKey is provided."
  })
  @ValidateIf((o) => o.type !== undefined || o.additionalKey !== undefined)
  @IsNotEmpty()
  type?: string;

  @JSONSchema({
    description: "Token additionalKey. Optional, but required if instance is provided."
  })
  @ValidateIf((o) => o.additionalKey !== undefined || o.instance !== undefined)
  @IsNotEmpty()
  additionalKey?: string;

  @JSONSchema({
    description: "Token instance. Optional, but required if allowanceType is provided"
  })
  @ValidateIf((o) => o.instance !== undefined || o.allowanceType !== undefined)
  @IsNotEmpty()
  instance?: string;

  @IsOptional()
  @EnumProperty(AllowanceType)
  allowanceType?: AllowanceType;

  @JSONSchema({
    description: "User who granted allowances."
  })
  @IsOptional()
  @IsUserRef()
  grantedBy?: UserRef;

  @JSONSchema({
    description: "Page bookmark. If it is undefined, then the first page is returned."
  })
  @IsOptional()
  @IsNotEmpty()
  bookmark?: string;
}

export class FetchAllowancesResponse extends ChainCallDTO {
  @JSONSchema({ description: "List of allowances." })
  @ValidateNested({ each: true })
  @Type(() => TokenAllowance)
  results: TokenAllowance[];

  @JSONSchema({ description: "Next page bookmark." })
  @IsOptional()
  @IsString()
  nextPageBookmark?: string;
}

@JSONSchema({
  description: "Contains parameters for deleting allowances for a calling user."
})
export class DeleteAllowancesDto extends SubmitCallDTO {
  @JSONSchema({
    description: "A user who can use an allowance."
  })
  @IsUserRef()
  grantedTo: UserRef;

  @JSONSchema({
    description: "User who granted allowances."
  })
  @IsOptional()
  @IsUserRef()
  grantedBy?: UserRef;

  @JSONSchema({
    description: "Token collection. Optional, but required if category is provided."
  })
  @ValidateIf((o) => o.collection !== undefined || o.category !== undefined)
  @IsNotEmpty()
  collection?: string;

  @JSONSchema({
    description: "Token category. Optional, but required if type is provided."
  })
  @ValidateIf((o) => o.category !== undefined || o.type !== undefined)
  @IsNotEmpty()
  category?: string;

  @JSONSchema({
    description: "Token type. Optional, but required if additionalKey is provided."
  })
  @ValidateIf((o) => o.type !== undefined || o.additionalKey !== undefined)
  @IsNotEmpty()
  type?: string;

  @JSONSchema({
    description: "Token additionalKey. Optional, but required if instance is provided."
  })
  @ValidateIf((o) => o.additionalKey !== undefined || o.instance !== undefined)
  @IsNotEmpty()
  additionalKey?: string;

  @JSONSchema({
    description: "Token instance. Optional, but required if allowanceType is provided"
  })
  @ValidateIf((o) => o.instance !== undefined || o.allowanceType !== undefined)
  @IsNotEmpty()
  instance?: string;

  @IsOptional()
  @EnumProperty(AllowanceType)
  allowanceType?: AllowanceType;

  @JSONSchema({
    description:
      "Unix epoch timestamp in milliseconds (ms) of allowance creation, for partial queries. Optional. " +
      "Providing this together with grantedBy, allowanceType, instance, additionalKey, type, category " +
      "and collection limits the lookup to the exact matching allowance instead of scanning its broader history."
  })
  @IsPositive()
  @IsInt()
  @IsOptional()
  created?: number;
}

@JSONSchema({
  description: "Defines allowances to be created."
})
export class GrantAllowanceDto extends SubmitCallDTO {
  static DEFAULT_EXPIRES = 0;

  // Caps the recipient list on a complete-key grant. A partial-key grant expands this
  // list over every matching balance and NFT instance, so chaincode/src/allowances/grantAllowance.ts
  // also checks GrantAllowanceDto.MAX_AGGREGATE_EXPANSION against that larger product.
  static MAX_ARR_SIZE = 1000;
  static MAX_AGGREGATE_EXPANSION = 10_000;

  @JSONSchema({
    description:
      "Token instance of token which the allowance concerns. " +
      "In case of fungible tokens, tokenInstance.instance field " +
      `should be set to ${TokenInstance.FUNGIBLE_TOKEN_INSTANCE}.`
  })
  @ValidateNested()
  @Type(() => TokenInstanceQueryKey)
  @IsNotEmpty()
  tokenInstance: TokenInstanceQueryKey;

  @JSONSchema({
    description:
      "List of objects with user and token quantities. " +
      "The user fields must be unique. " +
      `Max size: ${GrantAllowanceDto.MAX_ARR_SIZE}.`
  })
  @ValidateNested({ each: true })
  @Type(() => GrantAllowanceQuantity)
  @ArrayNotEmpty()
  @ArrayMaxSize(GrantAllowanceDto.MAX_ARR_SIZE)
  @ArrayUniqueObjects("user")
  quantities: Array<GrantAllowanceQuantity>;

  @IsNotEmpty()
  @EnumProperty(AllowanceType)
  allowanceType: AllowanceType;

  @JSONSchema({
    description:
      "How many times each allowance can be used. " +
      "Each use of an allowance with a finite quantity or finite uses is recorded as a TokenClaim. " +
      "Uses of an allowance with both unlimited quantity and unlimited uses are not recorded as claims; " +
      "trace them through the transaction history instead."
  })
  @BigNumberIsPositive()
  @BigNumberIsIntegerOrInfinity()
  @BigNumberProperty({ allowInfinity: true })
  uses: BigNumber;

  @JSONSchema({
    description:
      "Unix epoch timestamp in milliseconds (ms) when the allowances should expire. " +
      "0 means they never expire. " +
      `By default set to ${GrantAllowanceDto.DEFAULT_EXPIRES}.`
  })
  @IsOptional()
  @Min(0)
  @IsInt()
  expires?: number;

  @JSONSchema({
    description: "Optional caller field some clients include. Ignored; the submitting user is the grantor."
  })
  @IsOptional()
  from?: unknown;
}

@JSONSchema({
  description:
    "Fetch one or more balances, verify all owned TokenInstances have at least one available " +
    "allowance of the specified type. Any token instance key(s) with no available allowances will " +
    "be returned in the response."
})
export class FullAllowanceCheckDto extends ChainCallDTO {
  @JSONSchema({
    description: "Person who owns the balance(s). If the value is missing, chaincode caller is used."
  })
  @IsOptional()
  @IsUserRef()
  owner?: UserRef;

  @JSONSchema({
    description:
      "Person/UserId to whom allowance(s) were granted. If the value is missing, chaincode caller is used."
  })
  @IsOptional()
  @IsUserRef()
  grantedTo?: UserRef;

  @JSONSchema({
    description: "Token collection. Optional."
  })
  @ValidateIf((o) => o.collection !== undefined || o.category !== undefined)
  @IsNotEmpty()
  collection?: string;

  @JSONSchema({
    description: "Token category. Optional, and ignored if collection is not provided."
  })
  @ValidateIf((o) => o.category !== undefined || o.type !== undefined)
  @IsNotEmpty()
  category?: string;

  @JSONSchema({
    description: "Token type. Optional, and ignored if category is not provded."
  })
  @ValidateIf((o) => o.type !== undefined || o.additionalKey !== undefined)
  @IsNotEmpty()
  type?: string;

  @JSONSchema({
    description: "Token additionalKey. Optional, and ignored if type is not provided."
  })
  @IsOptional()
  additionalKey?: string;

  @JSONSchema({
    description: "AllowanceType to check. Default: Transfer (3)"
  })
  @IsOptional()
  @IsNotEmpty()
  allowanceType?: AllowanceType;
}

@JSONSchema({
  description: "Response Data Transfer Object for FullLockAllowance request."
})
export class FullAllowanceCheckResDto extends ChainCallDTO {
  public static readonly MAX_INSTANCES_CHECKED = 1_000;

  @JSONSchema({
    description: "True if all resulting token(s) have active/un-expired allowances available."
  })
  @IsBoolean()
  all: boolean;

  @JSONSchema({
    description: "TokenInstanceKey(s) of any tokens missing the requested AllowanceType."
  })
  @ValidateNested({ each: true })
  @Type(() => TokenInstanceKey)
  @ArrayNotEmpty()
  missing?: Array<TokenInstanceKey>;
}

function refreshAllowanceIdentity(entry: RefreshAllowanceDto): string {
  const allowanceKey = entry?.allowanceKey;
  if (!allowanceKey) {
    return "";
  }

  const instance = BigNumber.isBigNumber(allowanceKey.instance)
    ? allowanceKey.instance.toString()
    : `${allowanceKey.instance ?? ""}`;

  const parts = [
    allowanceKey.grantedTo,
    allowanceKey.collection,
    allowanceKey.category,
    allowanceKey.type,
    allowanceKey.additionalKey,
    instance,
    allowanceKey.allowanceType,
    allowanceKey.grantedBy,
    allowanceKey.created
  ];

  return parts
    .map((part) => {
      const value = `${part ?? ""}`;
      return `${value.length}:${value}`;
    })
    .join("|");
}

@JSONSchema({
  description:
    "Refresh the uses or expiration date of an existing allowance. " +
    "If quantity needs updating, grant a new allowance instead."
})
export class RefreshAllowanceDto extends ChainCallDTO {
  @Type(() => AllowanceKey)
  @IsNotEmpty()
  public allowanceKey: AllowanceKey;

  @BigNumberIsNotNegative()
  @BigNumberIsInteger()
  @BigNumberProperty()
  public uses: BigNumber;

  @JSONSchema({
    description:
      "Unix epoch timestamp in milliseconds (ms) when the allowance expires. " + "0 means it never expires."
  })
  @Min(0)
  @IsInt()
  public expires: number;
}

@JSONSchema({
  description:
    "Refresh the uses or expiration date of an existing allowance. " +
    "If quantity needs updating, grant a new allowance instead."
})
export class RefreshAllowancesDto extends SubmitCallDTO {
  static MAX_ARR_SIZE = 1000;

  @JSONSchema({
    description: `List of allowances to refresh. Max size: ${RefreshAllowancesDto.MAX_ARR_SIZE}.`
  })
  @ValidateNested({ each: true })
  @Type(() => RefreshAllowanceDto)
  @ArrayNotEmpty()
  @ArrayMaxSize(RefreshAllowancesDto.MAX_ARR_SIZE)
  @ArrayUnique(refreshAllowanceIdentity)
  allowances: Array<RefreshAllowanceDto>;
}

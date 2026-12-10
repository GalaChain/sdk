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
import { Exclude, Type } from "class-transformer";
import {
  ArrayMinSize,
  ArrayNotEmpty,
  ArrayUnique,
  IsDefined,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Min,
  ValidateNested
} from "class-validator";
import { JSONSchema } from "class-validator-jsonschema";

import { ChainKey } from "../utils";
import { BigNumberIsNotNegative, BigNumberProperty, IsUserAlias } from "../validators";
import { ChainObject } from "./ChainObject";
import { TokenBalance } from "./TokenBalance";
import { TokenClassKey } from "./TokenClass";
import { UserAlias } from "./UserAlias";
import { ChainCallDTO, SubmitCallDTO } from "./dtos";
import { CreateTokenClassDto } from "./token";

function allocationIdentity(allocation: Allocation): string {
  // Owners and names may both contain ":", so encode the pair unambiguously
  return JSON.stringify([allocation?.owner ?? "", allocation?.name ?? ""]);
}

export class Allocation {
  @IsString()
  name: string;

  @IsUserAlias()
  owner: UserAlias;

  @BigNumberIsNotNegative()
  @BigNumberProperty()
  quantity: BigNumber;

  @JSONSchema({
    description: "Number of full calendar days in the cliff period before linear vesting begins."
  })
  @Min(0)
  @IsInt()
  cliff: number;

  @JSONSchema({
    description: "Number of full calendar days over which the allocation vests after the cliff."
  })
  @Min(0)
  @IsInt()
  vestingDays: number;
}

export class VestingToken extends ChainObject {
  @Exclude()
  public static INDEX_KEY = "GCVT";

  @ChainKey({ position: 0 })
  @IsNotEmpty()
  public collection: string;

  @ChainKey({ position: 1 })
  @IsNotEmpty()
  public category: string;

  @ChainKey({ position: 2 })
  @IsNotEmpty()
  public type: string;

  @ChainKey({ position: 3 })
  @IsDefined()
  public additionalKey: string;

  @IsString()
  vestingName: string;

  @JSONSchema({
    description:
      "Unix epoch timestamp in milliseconds (ms) for the vesting schedule start. " +
      "Cliff and vesting use this as the base time."
  })
  @Min(0)
  @IsInt()
  startDate: number;

  @ValidateNested({ each: true })
  @Type(() => Allocation)
  @ArrayMinSize(1)
  @ArrayUnique(allocationIdentity)
  allocations: Array<Allocation>;
}

// Combines the base VestingToken data with balances for allocations
export class VestingTokenInfo {
  @ValidateNested()
  @Type(() => VestingToken)
  @IsNotEmpty()
  vestingToken: VestingToken;

  @ValidateNested({ each: true })
  @Type(() => TokenBalance)
  @ArrayNotEmpty()
  allocationBalances: Array<TokenBalance>;

  @JSONSchema({
    description:
      "Bookmark to pass to the next query to fetch the following page of allocation balances. " +
      "Empty when the final page has been returned."
  })
  @IsString()
  bookmark: string;
}

@JSONSchema({
  description: "Fetch vesting info including balances of allocations"
})
export class FetchVestingTokenDto extends ChainCallDTO {
  public static DEFAULT_LIMIT = 1000;
  public static MAX_LIMIT = 10000;

  @JSONSchema({
    description: "The Vested Token Class to be Fetched."
  })
  @ValidateNested()
  @Type(() => TokenClassKey)
  tokenClasses: TokenClassKey;

  @JSONSchema({
    description:
      "Bookmark for paginated allocation balances. Omit or provide the empty string for the first page."
  })
  @IsOptional()
  @IsString()
  bookmark?: string;

  @JSONSchema({
    description:
      "Page size used to limit the allocation balances returned. " +
      `Default: ${FetchVestingTokenDto.DEFAULT_LIMIT}. Max: ${FetchVestingTokenDto.MAX_LIMIT}.`
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  limit?: number;
}

@JSONSchema({
  description: "Contains properties of vesting token to be created."
})
export class CreateVestingTokenDto extends SubmitCallDTO {
  @JSONSchema({
    description:
      "The Token Class to be created with Vesting. Vesting supports fungible token classes only; " +
      "requests with tokenClass.isNonFungible set to true are rejected."
  })
  @ValidateNested()
  @Type(() => CreateTokenClassDto)
  @IsNotEmpty()
  tokenClass: CreateTokenClassDto;

  @JSONSchema({
    description: "Name for the token holds. This name will be applied to all token holds created."
  })
  @IsString()
  vestingName: string;

  @JSONSchema({
    description:
      "Unix epoch timestamp in milliseconds (ms) for the vesting start date. " +
      "Cliff and vesting calculations use this as the starting point."
  })
  @Min(0)
  @IsInt()
  startDate: number;

  @JSONSchema({
    description: "Allocations."
  })
  @ValidateNested({ each: true })
  @Type(() => Allocation)
  @ArrayMinSize(1)
  @ArrayUnique(allocationIdentity)
  allocations: Array<Allocation>;
}

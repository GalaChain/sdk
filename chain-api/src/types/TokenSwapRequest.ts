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
  ArrayMaxSize,
  ArrayNotEmpty,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Min,
  ValidateNested
} from "class-validator";
import { JSONSchema } from "class-validator-jsonschema";

import { ChainKey } from "../utils";
import {
  BigNumberIsInteger,
  BigNumberIsNotNegative,
  BigNumberIsPositive,
  BigNumberProperty,
  IsUserAlias
} from "../validators";
import { ChainObject } from "./ChainObject";
import { TokenInstanceQuantity } from "./TokenInstance";
import { UserAlias } from "./UserAlias";
import { compositeKeyOmittingUnset } from "./compositeKey";

export class TokenSwapRequest extends ChainObject {
  @ChainKey({ position: 0 })
  @JSONSchema({
    description: "Unix epoch timestamp in milliseconds (ms) when this swap request was created."
  })
  @IsNumber()
  public created: number;

  @ChainKey({ position: 1 })
  @IsNotEmpty()
  public txid: string;

  @ChainKey({ position: 2 })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @JSONSchema({
    description:
      "Set when more than one swap request is created in the same transaction, so each request has its own key. " +
      "Omitted on the first request."
  })
  public requestOrdinal?: string;

  public getCompositeKey(): string {
    return compositeKeyOmittingUnset(this, TokenSwapRequest.INDEX_KEY, ["requestOrdinal"]);
  }

  @IsNotEmpty()
  public swapRequestId: string;

  @ValidateNested({ each: true })
  @Type(() => TokenInstanceQuantity)
  @ArrayNotEmpty()
  @ArrayMaxSize(100)
  public offered: Array<TokenInstanceQuantity>;

  @ValidateNested({ each: true })
  @Type(() => TokenInstanceQuantity)
  @ArrayNotEmpty()
  @ArrayMaxSize(100)
  public wanted: Array<TokenInstanceQuantity>;

  @IsOptional()
  @IsUserAlias()
  public offeredTo?: UserAlias;

  @IsUserAlias()
  public offeredBy: UserAlias;

  /**
   * @deprecated This field is no longer updated. Records written by earlier versions may still
   * hold fill ids here, but new fills are no longer appended. Read `TokenSwapFill` records
   * (keyed by `swapRequestId`) instead.
   */
  @IsNotEmpty() // i.e. not null/undefined, it can be an empty array
  @JSONSchema({
    description:
      "Deprecated and no longer updated. Records written by earlier versions may still hold fill ids " +
      "here, but new fills are no longer appended. Read the TokenSwapFill records instead."
  })
  public fillIds: Array<string>;

  @BigNumberIsPositive()
  @BigNumberIsInteger()
  @BigNumberProperty()
  public uses: BigNumber;

  @BigNumberIsNotNegative()
  @BigNumberIsInteger()
  @BigNumberProperty()
  public usesSpent: BigNumber;

  @JSONSchema({
    description:
      "Unix epoch timestamp in milliseconds (ms) when this swap request expires. 0 means it never expires."
  })
  @Min(0)
  @IsInt()
  public expires: number;

  @Exclude()
  public static INDEX_KEY = "GCTSR";
}

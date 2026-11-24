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
import { BigNumber } from "bignumber.js";
import { IsDefined, IsNotEmpty, IsOptional } from "class-validator";
import { JSONSchema } from "class-validator-jsonschema";

import { ChainKey } from "../utils";
import { BigNumberIsNotNegative, BigNumberProperty, IsUserAlias } from "../validators";
import { ChainObject } from "./ChainObject";
import { RangedChainObject } from "./RangedChainObject";
import { UserAlias } from "./UserAlias";
import { TokenMintStatus } from "./common";

export class TokenMintAllowanceRequest extends RangedChainObject {
  public static INDEX_KEY = "GCTMAR";

  // Rows written before grantedBy and totalKnownMintAllowancesCount were added to this key use a
  // shorter, 6- or 7-part key. Those rows are read only by class-prefix range scans (see
  // fetchMintAllowanceSupply) and are never rewritten under the current, longer key.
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

  @ChainKey({ position: 4 })
  @IsDefined()
  public timeKey: string;

  @ChainKey({ position: 5 })
  @IsUserAlias()
  public grantedTo: UserAlias;

  @ChainKey({ position: 6 })
  @IsUserAlias()
  public grantedBy: UserAlias;

  @ChainKey({ position: 7 })
  @IsNotEmpty()
  @BigNumberProperty()
  public totalKnownMintAllowancesCount: BigNumber;

  @JSONSchema({
    description: "Unix epoch timestamp in milliseconds (ms) when this mint allowance request was created."
  })
  @IsNotEmpty()
  public created: number;

  @IsNotEmpty()
  @BigNumberIsNotNegative()
  @BigNumberProperty()
  public quantity: BigNumber;

  @IsNotEmpty()
  public state: TokenMintStatus;

  @IsNotEmpty()
  public id: string;

  @IsNotEmpty()
  @BigNumberProperty({ allowInfinity: true })
  public uses: BigNumber;

  @JSONSchema({
    description:
      "Unix epoch timestamp in milliseconds (ms) when the resulting allowance expires. 0 means never."
  })
  @IsOptional()
  public expires?: number;

  // todo: revisist epoch as chain key if/when fabric implements it beyond hard-coded 0
  // @ChainKey({ position: 4 })
  @IsNotEmpty()
  public epoch: string;

  public requestId(): string {
    const {
      collection,
      category,
      type,
      additionalKey,
      totalKnownMintAllowancesCount,
      created,
      grantedBy,
      grantedTo
    } = this;

    return ChainObject.getStringKeyFromParts([
      collection,
      category,
      type,
      additionalKey,
      totalKnownMintAllowancesCount.toString(),
      `${created}`,
      grantedBy,
      grantedTo
    ]);
  }
}

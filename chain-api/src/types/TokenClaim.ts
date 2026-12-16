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
import { Exclude } from "class-transformer";
import { IsDefined, IsInt, IsNotEmpty, IsPositive } from "class-validator";
import { JSONSchema } from "class-validator-jsonschema";

import { ChainKey } from "../utils";
import {
  BigNumberIsInteger,
  BigNumberIsNotNegative,
  BigNumberProperty,
  EnumProperty,
  IsUserAlias
} from "../validators";
import { ChainObject } from "./ChainObject";
import { UserAlias } from "./UserAlias";
import { AllowanceType } from "./common";

/**
 * @description
 *
 * A record of one use of a token allowance.
 *
 * A claim is written each time an allowance is used, but only when the allowance
 * has a finite quantity, a finite number of uses, or both. The claim key ends with
 * `claimSequence`, which is the allowance's 1-based count of uses, so every use of
 * a limited allowance has its own record.
 *
 * Using a fully unlimited allowance (unlimited quantity and unlimited uses) writes
 * no claim. Such an allowance keeps no use counter, so any claim key for it would
 * either collide across concurrent uses in one block or need a per-use counter that
 * makes those uses conflict with each other. The claim history therefore covers
 * limited allowances only. To trace how a fully unlimited allowance was used, read
 * the transaction history of the operations that consumed it (for example the
 * transfer, burn, lock or mint that the allowance authorized).
 *
 * Balances are not derived from claims; they are updated directly by each operation.
 */
export class TokenClaim extends ChainObject {
  @Exclude()
  public static INDEX_KEY = "GCTC";

  // This is the owner of the allowance, not the token
  @ChainKey({ position: 0 })
  @IsUserAlias()
  public ownerKey: UserAlias;

  @ChainKey({ position: 1 })
  @IsNotEmpty()
  public collection: string;

  @ChainKey({ position: 2 })
  @IsNotEmpty()
  public category: string;

  @ChainKey({ position: 3 })
  @IsNotEmpty()
  public type: string;

  @ChainKey({ position: 4 })
  @IsDefined()
  public additionalKey: string;

  @ChainKey({ position: 5 })
  @IsNotEmpty()
  @BigNumberIsInteger()
  @BigNumberProperty()
  public instance: BigNumber;

  @ChainKey({ position: 6 })
  @EnumProperty(AllowanceType)
  public action: AllowanceType;

  // This is the person making the claim
  @ChainKey({ position: 7 })
  @IsUserAlias()
  public issuerKey: UserAlias;

  @ChainKey({ position: 8 })
  @JSONSchema({
    description:
      "Unix epoch timestamp in milliseconds (ms) when the related allowance was created (chain key component)."
  })
  @IsPositive()
  @IsInt()
  public allowanceCreated: number;

  // A non-repeating ordinal for claims made under the same owner/issuer/allowanceCreated key.
  // A new grant landing on a spent allowance at that key is merged into it, keeping its spent
  // use counter, so this keeps counting up instead of restarting at 1 and reusing an earlier key.
  @ChainKey({ position: 9 })
  @BigNumberIsNotNegative()
  @BigNumberIsInteger()
  @BigNumberProperty()
  public claimSequence: BigNumber;

  @JSONSchema({
    description: "Unix epoch timestamp in milliseconds (ms) when this claim was recorded."
  })
  @IsPositive()
  @IsInt()
  public created: number;

  @IsNotEmpty()
  @BigNumberIsNotNegative()
  @BigNumberProperty()
  public quantity: BigNumber;
}

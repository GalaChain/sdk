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
  ArrayMaxSize,
  IsInt,
  IsOptional,
  IsString,
  Min,
  ValidateIf,
  ValidationArguments,
  registerDecorator
} from "class-validator";
import { JSONSchema } from "class-validator-jsonschema";

import { signatures } from "../utils";
import { IsUserAlias, excerptRejectedValue } from "../validators";
import { ChainObject } from "./ChainObject";
import { UserAlias } from "./UserAlias";

export enum UserRole {
  CURATOR = "CURATOR",
  REGISTRAR = "REGISTRAR",
  SUBMIT = "SUBMIT",
  EVALUATE = "EVALUATE"
}

function IsEthAddress() {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: "isEthAddress",
      target: object.constructor,
      propertyName,
      validator: {
        validate(value: unknown) {
          return (
            typeof value === "string" && !value.startsWith("0x") && signatures.isChecksumedEthAddress(value)
          );
        },
        defaultMessage(args: ValidationArguments) {
          return (
            `${args.property} must be a checksummed Ethereum address without a 0x prefix but is ` +
            excerptRejectedValue(args.value)
          );
        }
      }
    });
  };
}

export class UserProfile extends ChainObject {
  static ADMIN_ROLES = [UserRole.CURATOR, UserRole.REGISTRAR] as const;
  static DEFAULT_ROLES = [UserRole.EVALUATE, UserRole.SUBMIT] as const;
  static MAX_SIGNERS = 32;
  static MAX_ROLES = 64;

  @JSONSchema({
    description:
      "A unique identifier of the user. " +
      "It may have the following format: client|<id> or eth|<checksumed-eth-addr>."
  })
  @IsUserAlias()
  alias: UserAlias;

  @JSONSchema({
    description:
      "Address of the user's public key: the Ethereum address for a secp256k1 key. " +
      "For an ML-DSA-65 key it is derived the same way from the ML-DSA-65 public key, " +
      "and it is not an Ethereum address: do not send assets to it on Ethereum."
  })
  @IsOptional()
  @IsEthAddress()
  ethAddress?: string;

  @JSONSchema({
    description: `Signers of the virtual multisig profile. Max size: ${UserProfile.MAX_SIGNERS}.`
  })
  @IsOptional()
  @IsUserAlias({ each: true })
  @ArrayMaxSize(UserProfile.MAX_SIGNERS)
  signers?: UserAlias[];

  @JSONSchema({
    description:
      `Roles assigned to the user. Predefined roles are: ${Object.values(UserRole)
        .sort()
        .join(", ")}, but you can use arbitrary strings to define your own roles. ` +
      `Max size: ${UserProfile.MAX_ROLES}.`
  })
  @IsOptional()
  @IsString({ each: true })
  @ArrayMaxSize(UserProfile.MAX_ROLES)
  roles?: string[];

  @JSONSchema({
    description: `Minimum number of signatures required for authorization.`
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  signatureQuorum?: number;
}

export const UP_INDEX_KEY = "GCUP";

export type UserProfileStrict = UserProfile & {
  roles: string[];
  signatureQuorum: number;
};

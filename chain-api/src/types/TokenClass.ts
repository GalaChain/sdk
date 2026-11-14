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
import { Exclude, instanceToInstance } from "class-transformer";
import {
  Equals,
  IsAlphanumeric,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  Max,
  MaxLength,
  Min,
  ValidationArguments,
  registerDecorator
} from "class-validator";
import { JSONSchema } from "class-validator-jsonschema";

import { ChainKey, ValidationFailedError } from "../utils";
import { BigNumberIsNotNegative, BigNumberProperty, IsUserAlias } from "../validators";
import { ChainObject } from "./ChainObject";
import { UserAlias } from "./UserAlias";
import { GC_NETWORK_ID } from "./contract";
import { ChainCallDTO } from "./dtos";

export interface TokenClassKeyProperties {
  collection: string;
  category: string;
  type: string;
  additionalKey: string;
}

@JSONSchema({
  description: "Object representing the chain identifier of token class."
})
export class TokenClassKey extends ChainCallDTO {
  @IsNotEmpty()
  public collection: string;

  @IsNotEmpty()
  public category: string;

  @IsNotEmpty()
  public type: string;

  @IsNotEmpty()
  public additionalKey: string;

  /**
   * @deprecated Not part of the token class key. Ignored if present.
   */
  @JSONSchema({
    deprecated: true,
    description: "Not part of the token class key. Ignored if present."
  })
  @IsOptional()
  public instance?: unknown;

  public toString() {
    return this.toStringKey();
  }

  public toStringKey(): string {
    const keyList = TokenClass.buildClassKeyList(this);
    return ChainObject.getStringKeyFromParts(keyList);
  }

  public static toStringKey(props: TokenClassKeyProperties): string {
    const keyList = TokenClass.buildClassKeyList(props);
    return ChainObject.getStringKeyFromParts(keyList);
  }

  public allKeysPresent(): boolean {
    const additionalKeyPresent = typeof this.additionalKey === "string" && this.additionalKey.length > 0;
    return !!(this.collection && this.category && this.type && additionalKeyPresent);
  }

  public toB58EncodedString(): string {
    // combine the collection, category, type, and additionalKey and encode as base58
    const keyList = TokenClass.buildClassKeyList(this);
    const stringKey = ChainObject.getEncodableStringKeyFromParts(keyList);
    return ChainObject.encodeToBase58(stringKey);
  }

  public static fromB58EncodedString(base58String: string): TokenClassKey {
    const stringKey = ChainObject.decodeFromBase58(base58String);
    const parts = ChainObject.getPartsFromEncodableStringKey(stringKey, 4);
    const tokenClassKey = new TokenClassKey();
    tokenClassKey.collection = parts[0];
    tokenClassKey.category = parts[1];
    tokenClassKey.type = parts[2];
    tokenClassKey.additionalKey = parts[3];

    return tokenClassKey;
  }
}

export class TokenClass extends ChainObject {
  public static INDEX_KEY = "GCTI";

  /// ///////////////////////////////////////////////////
  // READ-ONLY PROPERTIES
  // CANNOT BE CHANGED AFTER CREATION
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
  @IsNotEmpty()
  public additionalKey: string;

  @IsNotEmpty()
  @Equals(GC_NETWORK_ID)
  public network: string;

  /// ///////////////////////////////////////////////////
  // READ-ONLY PROPERTIES
  // CAN ONLY BE MODIFIED BY CHAINCODE CALLS
  //

  @Min(0)
  @Max(32)
  @IsInt()
  @RequireZeroDecimalsForNonFungible()
  public decimals: number; // This can only be expanded after creation

  @JSONSchema({
    description: "Maximum supply. Zero and Infinity are unlimited."
  })
  @IsNotEmpty()
  @BigNumberIsNotNegative()
  @BigNumberProperty({ allowInfinity: true })
  public maxSupply: BigNumber;

  @IsBoolean()
  public isNonFungible: boolean;

  @JSONSchema({
    description: "Maximum capacity. Zero and Infinity are unlimited."
  })
  @IsNotEmpty()
  @BigNumberIsNotNegative()
  @BigNumberProperty({ allowInfinity: true })
  public maxCapacity: BigNumber;

  // IDs of authorities who can manage this token
  @IsUserAlias({ each: true })
  public authorities: UserAlias[];

  /// ///////////////////////////////////////////////////
  // Permissioned Properties (Authorities can directly modify)
  @IsNotEmpty()
  public name: string;

  @IsNotEmpty()
  @IsAlphanumeric()
  public symbol: string;

  @IsNotEmpty()
  @MaxLength(1000)
  public description: string;

  // This is for tracking external token data. We don't use it internally (I think?)
  @IsOptional()
  @MaxLength(500)
  public contractAddress?: string;

  // Contract address where the information about the NFT will live
  @IsOptional()
  @MaxLength(500)
  public metadataAddress?: string;

  // a URI to the image
  @IsNotEmpty()
  @MaxLength(500)
  public image: string;

  @JSONSchema({
    description:
      "Optional maximum quantity that may be subtracted from a balance of this class across the " +
      "current hour and the preceding 23 hourly buckets. A balance-level limit.quantity, when " +
      "present, takes precedence."
  })
  @IsOptional()
  @BigNumberIsNotNegative()
  @BigNumberProperty()
  public quantityLimit?: BigNumber;

  // Rarity of the NFT
  @IsOptional()
  @IsAlphanumeric()
  public rarity?: string;

  @BigNumberIsNotNegative()
  @BigNumberProperty()
  public totalBurned: BigNumber;

  @BigNumberProperty()
  public totalMintAllowance: BigNumber;

  @IsOptional()
  @BigNumberProperty()
  public knownMintAllowanceSupply?: BigNumber;

  /**
   * Total supply of tokens minted for class.
   *
   * @deprecated 2023-05-30, replaced with knownMintSupply for high-throughput implementation.
   */
  @BigNumberProperty()
  public totalSupply: BigNumber;

  @IsOptional()
  @BigNumberProperty()
  public knownMintSupply?: BigNumber;

  @Exclude()
  public getKey(): Promise<TokenClassKey> {
    return TokenClass.buildClassKeyObject(this);
  }

  public static buildClassKeyList(
    tokenClassKey: TokenClassKeyProperties
  ): [collection: string, category: string, type: string, additionalKey: string] {
    const { collection, category, type, additionalKey } = tokenClassKey;
    return [collection, category, type, additionalKey];
  }

  @Exclude()
  public static buildTokenClassCompositeKey(tokenClassKey: TokenClassKeyProperties): string {
    const partialClassObj = new TokenClass();
    partialClassObj.collection = tokenClassKey.collection;
    partialClassObj.category = tokenClassKey.category;
    partialClassObj.type = tokenClassKey.type;
    partialClassObj.additionalKey = tokenClassKey.additionalKey;
    return partialClassObj.getCompositeKey();
  }

  @Exclude()
  public static async buildClassKeyObject(token: TokenClassKeyProperties): Promise<TokenClassKey> {
    const tokenClassKey = new TokenClassKey();

    tokenClassKey.collection = token?.collection ?? null;
    tokenClassKey.category = token?.category ?? null;
    tokenClassKey.type = token?.type ?? null;
    tokenClassKey.additionalKey = token?.additionalKey ?? null;

    const instanceValidationErrors = await tokenClassKey.validate();

    if (instanceValidationErrors.length !== 0) {
      throw new Error(instanceValidationErrors.join(". "));
    }

    return tokenClassKey;
  }

  /**
   * Returns new token class object updated with properties that are allowed to be updated
   */
  public updatedWith(toUpdate: ToUpdate): TokenClass {
    return createUpdated(this, toUpdate);
  }
}

function RequireZeroDecimalsForNonFungible() {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: "requireZeroDecimalsForNonFungible",
      target: object.constructor,
      propertyName,
      validator: {
        validate(value: unknown, args: ValidationArguments) {
          const isNonFungible = (args.object as TokenClass).isNonFungible;

          return isNonFungible !== true || value === 0;
        },
        defaultMessage() {
          return "decimals must be 0 for a non-fungible token class";
        }
      }
    });
  };
}

interface ToUpdate {
  name?: string;
  symbol?: string;
  description?: string;
  contractAddress?: string;
  metadataAddress?: string;
  rarity?: string;
  image?: string;
  authorities?: UserAlias[];
  overwriteAuthorities?: boolean;
  quantityLimit?: BigNumber;
}

function createUpdated(existingToken: TokenClass, toUpdate: ToUpdate): TokenClass {
  const newToken = instanceToInstance(existingToken);
  newToken.name = toUpdate.name ?? existingToken.name;
  newToken.symbol = toUpdate.symbol ?? existingToken.symbol;
  newToken.description = toUpdate.description ?? existingToken.description;
  newToken.contractAddress = toUpdate.contractAddress ?? existingToken.contractAddress;
  newToken.metadataAddress = toUpdate.metadataAddress ?? existingToken.metadataAddress;
  newToken.rarity = toUpdate.rarity ?? existingToken.rarity;
  newToken.image = toUpdate.image ?? existingToken.image;
  if (toUpdate.quantityLimit !== undefined) {
    newToken.quantityLimit = toUpdate.quantityLimit;
  }

  if (Array.isArray(toUpdate.authorities) && toUpdate.authorities.length > 0) {
    newToken.authorities = normalizeTokenClassAuthorities(
      toUpdate.overwriteAuthorities === true
        ? toUpdate.authorities
        : newToken.authorities.concat(toUpdate.authorities)
    );
  }

  return newToken;
}

// Upper bound on how many authorities a single token class can hold, so the record
// stays small enough to read, update and resolve from within transaction limits.
export const MAX_TOKEN_CLASS_AUTHORITIES = 1000;

/**
 * Deduplicates and sorts token class authorities so the stored list stays canonical,
 * and rejects a list that exceeds the supported size.
 */
export function normalizeTokenClassAuthorities(authorities: UserAlias[]): UserAlias[] {
  const normalized = Array.from(new Set(authorities)).sort() as UserAlias[];

  if (normalized.length > MAX_TOKEN_CLASS_AUTHORITIES) {
    throw new ValidationFailedError(
      `Token class may define at most ${MAX_TOKEN_CLASS_AUTHORITIES} authorities, ` +
        `received ${normalized.length}`
    );
  }

  return normalized;
}

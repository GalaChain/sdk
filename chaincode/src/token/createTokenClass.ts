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
  ChainObject,
  TokenClass,
  TokenClassKey,
  TokenInstance,
  UserAlias,
  ValidationFailedError,
  createValidChainObject,
  normalizeTokenClassAuthorities
} from "@gala-chain/api";
import BigNumber from "bignumber.js";

import { GalaChainContext } from "../types";
import { objectExists, putChainObject } from "../utils";
import {
  FractionalNftBoundError,
  InvalidDecimalError,
  NftDecimalError,
  NonFungibleQuantityLimitError
} from "./TokenError";
import { TokenAlreadyExistsError } from "./TokenError";

export interface CreateTokenClassParams {
  network: string;
  tokenClass: TokenClassKey;
  isNonFungible: boolean;
  decimals: number;
  name: string;
  symbol: string;
  description: string;
  rarity?: string;
  image: string;
  contractAddress?: string;
  metadataAddress?: string;
  maxSupply: BigNumber;
  maxCapacity: BigNumber;
  totalMintAllowance: BigNumber;
  totalSupply: BigNumber;
  totalBurned: BigNumber;
  authorities: UserAlias[];
  quantityLimit?: BigNumber;
}

export async function createTokenClass(
  ctx: GalaChainContext,
  params: CreateTokenClassParams
): Promise<TokenClassKey> {
  if (params.isNonFungible && params.decimals !== 0) {
    throw new NftDecimalError(params.decimals);
  }

  // A quantity limit applies only to fungible subtractions; reject it for NFT classes.
  if (params.isNonFungible && params.quantityLimit !== undefined) {
    throw new NonFungibleQuantityLimitError();
  }

  // NFT supply and capacity bounds count whole tokens; zero and Infinity stay unlimited.
  if (params.isNonFungible) {
    for (const [field, quantity] of [
      ["maxSupply", params.maxSupply],
      ["maxCapacity", params.maxCapacity]
    ] as const) {
      if (quantity.isFinite() && !quantity.isInteger()) {
        throw new FractionalNftBoundError(field, quantity);
      }
    }
  }

  for (const quantity of [params.totalMintAllowance, params.totalSupply, params.totalBurned]) {
    const decimalPlaces = quantity.decimalPlaces() ?? 0;
    if (decimalPlaces > params.decimals) {
      throw new InvalidDecimalError(quantity, params.decimals);
    }
  }

  // String keys of a token class allow "$" only as the first character of a key field.
  for (const field of ["collection", "category", "type", "additionalKey"] as const) {
    if ((params.tokenClass[field] ?? "").indexOf(ChainObject.ID_SPLIT_CHAR) > 0) {
      throw new ValidationFailedError(
        `Token class ${field} may contain ${ChainObject.ID_SPLIT_CHAR} only as its first character`
      );
    }
  }

  const newToken: TokenClass = await createValidChainObject(TokenClass, {
    network: params.network,
    collection: params.tokenClass.collection,
    category: params.tokenClass.category,
    type: params.tokenClass.type,
    additionalKey: params.tokenClass.additionalKey,
    isNonFungible: params.isNonFungible,
    decimals: params.decimals,
    name: params.name,
    symbol: params.symbol,
    description: params.description,
    rarity: params.rarity,
    image: params.image,
    metadataAddress: params.metadataAddress,
    contractAddress: params.contractAddress,
    maxSupply: params.maxSupply,
    maxCapacity: params.maxCapacity,
    totalMintAllowance: params.totalMintAllowance,
    totalSupply: params.totalSupply,
    totalBurned: params.totalBurned,
    authorities: normalizeTokenClassAuthorities(params.authorities),
    ...(params.quantityLimit !== undefined ? { quantityLimit: params.quantityLimit } : {})
  });

  // maxSupply of 0 means unlimited, so only enforce the cap when it's a positive, finite value
  if (newToken.maxSupply.isGreaterThan(0) && newToken.totalSupply.isGreaterThan(newToken.maxSupply)) {
    throw new ValidationFailedError(
      `Token class totalSupply (${newToken.totalSupply.toFixed()}) cannot exceed maxSupply ` +
        `(${newToken.maxSupply.toFixed()})`
    );
  }

  if (newToken.totalBurned.isGreaterThan(newToken.totalSupply)) {
    throw new ValidationFailedError(
      `Token class totalBurned (${newToken.totalBurned.toFixed()}) cannot exceed totalSupply ` +
        `(${newToken.totalSupply.toFixed()})`
    );
  }

  // Token ID cannot be duplicated
  // Make sure the ID is not duplicated across networks by only querying for ID
  const tokenAlreadyExists = await objectExists(ctx, newToken.getCompositeKey());

  if (tokenAlreadyExists) {
    throw new TokenAlreadyExistsError(newToken.getCompositeKey());
  }

  // If it's a fungible token, make the default instance for it
  if (!newToken.isNonFungible) {
    const defaultInstance = await createValidChainObject(TokenInstance, {
      collection: newToken.collection,
      category: newToken.category,
      type: newToken.type,
      additionalKey: newToken.additionalKey,
      instance: TokenInstance.FUNGIBLE_TOKEN_INSTANCE,
      isNonFungible: false
    });
    await putChainObject(ctx, defaultInstance);
  }

  // Save token to chain
  await putChainObject(ctx, newToken);

  // Return token ID
  return await TokenClass.buildClassKeyObject(newToken);
}

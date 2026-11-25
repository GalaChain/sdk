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
  ChainError,
  ChainObject,
  FeeProperties,
  FeePropertiesDto,
  TokenClass,
  ValidationFailedError
} from "@gala-chain/api";
import { plainToInstance } from "class-transformer";

import { GalaChainContext } from "../types";
import { getObjectByKey, putChainObject } from "../utils";

/**
 * features like Fees are anticipated to *only* support $GALA as the currency of choice.
 * Current plans are for all fees to be paid in $GALA.
 * This hardcoded id here gives us something to use as a ChainKey for the properties
 * while keeping it effectively immutable
 * from outside assets-chaincode calls without a code change.
 */
export const galaFeePropertiesIdentifier = "galachain";

export async function fetchGalaFeeProperties(ctx: GalaChainContext): Promise<FeeProperties | ChainError> {
  const feePropertiesKey = ChainObject.getCompositeKeyFromParts(FeeProperties.INDEX_KEY, [
    galaFeePropertiesIdentifier
  ]);

  const feeProperties: FeeProperties | ChainError = await getObjectByKey(
    ctx,
    FeeProperties,
    feePropertiesKey
  ).catch((e) => e);

  return feeProperties;
}

export async function setGalaFeeProperties(ctx: GalaChainContext, dto: FeePropertiesDto) {
  const { collection, category, type, additionalKey, instance } = dto;

  // Once a fee token tuple is configured it cannot be pointed at a different token.
  // Outstanding fee authorizations and pending balances record only a numeric quantity,
  // not the token that funded them, so quantities funded by different tokens would net
  // together with no way to tell their units apart. Re-applying the same tuple, or
  // changing unrelated fields, is still allowed; first-time setup is unaffected.
  const existing = await fetchGalaFeeProperties(ctx);

  if (existing instanceof FeeProperties) {
    const sameToken =
      existing.collection === collection &&
      existing.category === category &&
      existing.type === type &&
      existing.additionalKey === additionalKey &&
      existing.instance.isEqualTo(instance);

    if (!sameToken) {
      throw new ValidationFailedError(
        `The fee currency cannot be changed in place because outstanding fee accounting is ` +
          `denominated only by quantity. Currently configured: ` +
          `${existing.collection}|${existing.category}|${existing.type}|${existing.additionalKey}|` +
          `${existing.instance.toString()}; requested: ` +
          `${collection}|${category}|${type}|${additionalKey}|${instance.toString()}`
      );
    }
  }

  // The fee currency must reference an existing token class that can settle fees.
  // Fetching the class rejects a nonexistent selection; a non-fungible class is
  // incompatible with fractional fee calculations and burn/transfer splitting.
  const tokenClassKey = TokenClass.getCompositeKeyFromParts(TokenClass.INDEX_KEY, [
    collection,
    category,
    type,
    additionalKey
  ]);
  const tokenClass = await getObjectByKey(ctx, TokenClass, tokenClassKey);

  if (tokenClass.isNonFungible) {
    throw new ValidationFailedError(
      `Fee currency must be a fungible token class, but a non-fungible class was provided: ` +
        `${collection}|${category}|${type}|${additionalKey}`
    );
  }

  const feeProperties = plainToInstance(FeeProperties, {
    id: galaFeePropertiesIdentifier,
    collection,
    category,
    type,
    additionalKey,
    instance
  });

  await feeProperties.validate();

  await putChainObject(ctx, feeProperties);

  return feeProperties;
}

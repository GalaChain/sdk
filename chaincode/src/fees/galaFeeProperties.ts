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
  ErrorCode,
  FeeProperties,
  FeePropertiesDto,
  TokenClass,
  ValidationFailedError
} from "@gala-chain/api";
import BigNumber from "bignumber.js";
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

/**
 * Resolves the decimal precision of the configured fee payment token, when it can be read on
 * the current channel. Returns undefined when either the fee properties or the token class are
 * not available here, so callers skip a precision check they cannot perform rather than block
 * a fee on a channel that does not hold the token.
 */
export async function fetchGalaFeeTokenDecimals(ctx: GalaChainContext): Promise<number | undefined> {
  const feeProperties = await fetchGalaFeeProperties(ctx);

  if (!(feeProperties instanceof FeeProperties)) {
    // Only missing fee properties mean the precision is unavailable here. A read or parse
    // failure must not silently skip the precision check.
    const error = ChainError.from(feeProperties);
    if (error.code === ErrorCode.NOT_FOUND) {
      return undefined;
    }
    throw error;
  }

  const { collection, category, type, additionalKey } = feeProperties;
  const tokenClassKey = TokenClass.getCompositeKeyFromParts(TokenClass.INDEX_KEY, [
    collection,
    category,
    type,
    additionalKey
  ]);

  const tokenClass: TokenClass | ChainError = await getObjectByKey(ctx, TokenClass, tokenClassKey).catch(
    (e) => ChainError.from(e)
  );

  if (tokenClass instanceof ChainError) {
    if (tokenClass.code === ErrorCode.NOT_FOUND) {
      return undefined;
    }
    throw tokenClass;
  }

  return tokenClass.decimals;
}

/**
 * Rejects a fee quantity that carries more decimal places than the payment token supports.
 * `description` names the amount being checked so the message points at the offending value.
 */
export function assertFeeTokenPrecision(description: string, amount: BigNumber, tokenDecimals: number): void {
  const decimalPlaces = amount.decimalPlaces() ?? 0;

  if (decimalPlaces > tokenDecimals) {
    throw new ValidationFailedError(
      `${description} ${amount.toFixed()} carries ${decimalPlaces} decimal places, more than the ` +
        `${tokenDecimals} the payment token supports.`
    );
  }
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

  if (!instance.isEqualTo(0)) {
    throw new ValidationFailedError(
      `Fee currency instance must be 0 for a fungible token class, but ${instance.toString()} was ` +
        `provided: ${collection}|${category}|${type}|${additionalKey}`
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

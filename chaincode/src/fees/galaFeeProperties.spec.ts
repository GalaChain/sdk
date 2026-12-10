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
  FeeProperties,
  FeePropertiesDto,
  NotFoundError,
  TokenClass,
  ValidationFailedError,
  createValidDTO
} from "@gala-chain/api";
import { fixture, users, writesMap } from "@gala-chain/test";
import BigNumber from "bignumber.js";
import { plainToInstance } from "class-transformer";
import { randomUUID } from "crypto";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { currency, nft } from "../testdata/index";
import { GalaChainContext } from "../types";
import {
  fetchGalaFeeTokenDecimals,
  galaFeePropertiesIdentifier,
  setGalaFeeProperties
} from "./galaFeeProperties";

describe("setGalaFeeProperties", () => {
  it("should persist fee properties for an existing fungible token class", async () => {
    // Given
    const currencyClass: TokenClass = currency.tokenClass();
    const { collection, category, type, additionalKey, instance } = currency.tokenInstance();

    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(currencyClass);

    const dto = await createValidDTO(FeePropertiesDto, {
      collection,
      category,
      type,
      additionalKey,
      instance,
      uniqueKey: randomUUID()
    });

    // When
    const result = await setGalaFeeProperties(ctx, dto);
    await ctx.stub.flushWrites();

    // Then
    expect(result).toBeInstanceOf(FeeProperties);
    expect(getWrites()).toEqual(writesMap(result));
  });

  it("should reject a token class that does not exist", async () => {
    // Given
    const { collection, category, type, additionalKey, instance } = currency.tokenInstance();

    const { ctx } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract).callingUser(
      users.testUser1
    );

    const dto = await createValidDTO(FeePropertiesDto, {
      collection,
      category,
      type,
      additionalKey,
      instance,
      uniqueKey: randomUUID()
    });

    // When
    const result = setGalaFeeProperties(ctx, dto);

    // Then
    await expect(result).rejects.toBeInstanceOf(NotFoundError);
  });

  it("should allow re-setting the same token tuple", async () => {
    // Given
    const currencyClass: TokenClass = currency.tokenClass();
    const { collection, category, type, additionalKey, instance } = currency.tokenInstance();

    const existing = plainToInstance(FeeProperties, {
      id: galaFeePropertiesIdentifier,
      collection,
      category,
      type,
      additionalKey,
      instance
    });

    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(currencyClass, existing);

    const dto = await createValidDTO(FeePropertiesDto, {
      collection,
      category,
      type,
      additionalKey,
      instance,
      uniqueKey: randomUUID()
    });

    // When
    const result = await setGalaFeeProperties(ctx, dto);
    await ctx.stub.flushWrites();

    // Then
    expect(result).toBeInstanceOf(FeeProperties);
    expect(getWrites()).toEqual(writesMap(result));
  });

  it("should reject a different token tuple once one is configured", async () => {
    // Given
    const currencyClass: TokenClass = currency.tokenClass();
    const { collection, category, type, additionalKey, instance } = currency.tokenInstance();

    const existing = plainToInstance(FeeProperties, {
      id: galaFeePropertiesIdentifier,
      collection,
      category,
      type,
      additionalKey,
      instance
    });

    const { ctx } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(currencyClass, existing);

    const dto = await createValidDTO(FeePropertiesDto, {
      collection,
      category: `${category}2`,
      type,
      additionalKey,
      instance,
      uniqueKey: randomUUID()
    });

    // When
    const result = setGalaFeeProperties(ctx, dto);

    // Then
    await expect(result).rejects.toBeInstanceOf(ValidationFailedError);
    await expect(result).rejects.toThrow("fee currency cannot be changed in place");
  });

  it("should reject a nonzero instance for a fungible token class", async () => {
    // Given
    const currencyClass: TokenClass = currency.tokenClass();
    const { collection, category, type, additionalKey } = currency.tokenInstance();

    const { ctx } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(currencyClass);

    const dto = await createValidDTO(FeePropertiesDto, {
      collection,
      category,
      type,
      additionalKey,
      instance: new BigNumber(1),
      uniqueKey: randomUUID()
    });

    // When
    const result = setGalaFeeProperties(ctx, dto);

    // Then
    await expect(result).rejects.toBeInstanceOf(ValidationFailedError);
    await expect(result).rejects.toThrow("instance must be 0");
  });

  it("should reject a non-fungible token class", async () => {
    // Given
    const nftClass: TokenClass = nft.tokenClass();
    const { collection, category, type, additionalKey, instance } = nft.tokenInstance1Key();

    const { ctx } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(nftClass);

    const dto = await createValidDTO(FeePropertiesDto, {
      collection,
      category,
      type,
      additionalKey,
      instance,
      uniqueKey: randomUUID()
    });

    // When
    const result = setGalaFeeProperties(ctx, dto);

    // Then
    await expect(result).rejects.toBeInstanceOf(ValidationFailedError);
  });
});

describe("fetchGalaFeeTokenDecimals", () => {
  it("should fail instead of skipping precision checks when stored fee properties cannot be read", async () => {
    // Given
    const { ctx } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract);
    const key = ctx.stub.createCompositeKey(FeeProperties.INDEX_KEY, [galaFeePropertiesIdentifier]);
    await ctx.stub.putState(key, Buffer.from("{not json"));
    await ctx.stub.flushWrites();

    // When
    const decimals = fetchGalaFeeTokenDecimals(ctx);

    // Then
    await expect(decimals).rejects.toThrow();
  });

  it("should report unavailable precision when no fee properties are stored", async () => {
    // Given
    const { ctx } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract);

    // When
    const decimals = await fetchGalaFeeTokenDecimals(ctx);

    // Then
    expect(decimals).toBeUndefined();
  });
});

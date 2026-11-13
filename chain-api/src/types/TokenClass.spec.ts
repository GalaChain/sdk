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
import { plainToInstance } from "class-transformer";

import { ChainObject } from "./ChainObject";
import { TokenClass, TokenClassKey } from "./TokenClass";
import { UserAlias } from "./UserAlias";

const existingToken = plainToInstance(TokenClass, {
  network: "GC",
  decimals: 32,
  maxCapacity: new BigNumber("50000000000"),
  maxSupply: new BigNumber("50000000000"),
  collection: "Platform",
  category: "Currency",
  type: "TEST123",
  additionalKey: "none",
  name: "TestCoin",
  symbol: "TEST",
  description: "string",
  isNonFungible: false,
  contractAddress: "test-address",
  metadataAddress: "test-metadata",
  rarity: "common",
  totalBurned: new BigNumber("0"),
  totalSupply: new BigNumber("50000000000"),
  totalMintAllowance: new BigNumber("50000000000"),
  image: "https://app.gala.games/_nuxt/img/gala-logo_horizontal_white.8b0409c.png",
  authorities: ["client|old-admin" as UserAlias]
});

it("should update properties that are allowed to be updated", async () => {
  // Given - an update with redundant properties
  const update = {
    network: "QQ",
    decimals: 0,
    maxCapacity: new BigNumber("1"),
    maxSupply: new BigNumber("1"),
    collection: "UpdatedPlatform",
    category: "UpdatedCurrency",
    type: "UPDTEST123",
    additionalKey: "upd-none",
    name: "UpdatedTestCoin",
    symbol: "UPDTEST",
    description: "updated-string",
    isNonFungible: true,
    contractAddress: "updated-test-address",
    metadataAddress: "updated-test-metadata",
    rarity: "updated-common",
    totalBurned: new BigNumber("999"),
    totalSupply: new BigNumber("998"),
    totalMintAllowance: new BigNumber("997"),
    image: "https://app.gala.games/_nuxt/img/updated-gala-logo_horizontal_white.8b0409c.png",
    authorities: ["client|new-admin" as UserAlias],
    quantityLimit: new BigNumber("1000")
  };

  // When
  const updatedToken = existingToken.updatedWith(update);

  // Then
  expect(updatedToken.toPlainObject()).toEqual({
    ...existingToken.toPlainObject(),
    name: update.name,
    symbol: update.symbol,
    description: update.description,
    rarity: update.rarity,
    image: update.image,
    contractAddress: update.contractAddress,
    metadataAddress: update.metadataAddress,
    authorities: ["client|new-admin", "client|old-admin"], // sorted
    quantityLimit: update.quantityLimit.toFixed()
  });
});

it("should allow to override authorities", async () => {
  // Given
  const update = {
    authorities: ["client|new-admin" as UserAlias],
    overwriteAuthorities: true
  };

  // When
  const updatedToken = existingToken.updatedWith(update);

  // Then
  expect(updatedToken.toPlainObject()).toEqual({
    ...existingToken.toPlainObject(),
    authorities: ["client|new-admin"]
  });
});

it("should augment authorities when overwriteAuthorities is the string false", async () => {
  // Given
  const update = {
    authorities: ["client|new-admin" as UserAlias],
    overwriteAuthorities: "false" as unknown as boolean
  };

  // When
  const updatedToken = existingToken.updatedWith(update);

  // Then
  expect(updatedToken.toPlainObject()).toEqual({
    ...existingToken.toPlainObject(),
    authorities: ["client|new-admin", "client|old-admin"]
  });
});

it("rejects a non-fungible token class with non-zero decimals", async () => {
  // Given
  const nonFungibleClass = plainToInstance(TokenClass, {
    ...existingToken.toPlainObject(),
    decimals: 1,
    isNonFungible: true
  });

  // When
  const errors = await nonFungibleClass.validate();

  // Then
  expect(errors[0].constraints?.requireZeroDecimalsForNonFungible).toContain(
    "decimals must be 0 for a non-fungible token class"
  );
});

it("accepts a non-fungible token class with zero decimals", async () => {
  // Given
  const nonFungibleClass = plainToInstance(TokenClass, {
    ...existingToken.toPlainObject(),
    decimals: 0,
    isNonFungible: true
  });

  // When
  const errors = await nonFungibleClass.validate();

  // Then
  expect(errors).toEqual([]);
});

it("should encode and decode token class key from base58 encoded string", async () => {
  // Given
  const classKey = new TokenClassKey();
  classKey.collection = "Test";
  classKey.category = "Class";
  classKey.type = "Key";
  classKey.additionalKey = "None";

  const base58EncodedString = classKey.toB58EncodedString();

  // When
  const decodedClassKey = TokenClassKey.fromB58EncodedString(base58EncodedString);

  // Then
  expect(decodedClassKey).toEqual(classKey);
});

it("should encode and decode successfully with $ in keys", async () => {
  // Given
  const classKey = new TokenClassKey();
  classKey.collection = "$Test";
  classKey.category = "Cl$ass";
  classKey.type = "Key$";
  classKey.additionalKey = "$No$ne$";

  const base58EncodedString = classKey.toB58EncodedString();

  // When
  const decodedClassKey = TokenClassKey.fromB58EncodedString(base58EncodedString);

  // Then
  expect(decodedClassKey).toEqual(classKey);
});

it("should encode and decode successfully with utf 0 in keys", async () => {
  // Given
  const utf0 = ChainObject.MIN_UNICODE_RUNE_VALUE;

  const classKey = new TokenClassKey();
  classKey.collection = "Test";
  classKey.category = "Class";
  classKey.type = `Ke${utf0}y`;
  classKey.additionalKey = "None";

  const invalidEncoded = ChainObject.encodeToBase58(
    [classKey.collection, classKey.category, classKey.type, classKey.additionalKey].join(utf0)
  );

  // When
  const encode = () => classKey.toB58EncodedString();
  const decode = () => TokenClassKey.fromB58EncodedString(invalidEncoded);

  // Then
  expect(encode).toThrow("Invalid part with UTF-0 at index 2 passed");
  expect(decode).toThrow("Expected 4 parts, got 5 parts");
});

it("should build a string key when a key field starts with $", () => {
  // Given
  const classKey = new TokenClassKey();
  classKey.collection = "aaa";
  classKey.category = "$bb";
  classKey.type = "Key";
  classKey.additionalKey = "none";

  // When
  const stringKey = classKey.toStringKey();

  // Then
  expect(stringKey).toEqual("aaa$$bb$Key$none");
  expect(ChainObject.getPartsFromStringKey(stringKey)).toEqual(["aaa", "$bb", "Key", "none"]);
});

it("rejects $ after the first character of a token class key field", () => {
  const classKey = new TokenClassKey();
  classKey.collection = "aaa";
  classKey.category = "Cl$ass";
  classKey.type = "Key";
  classKey.additionalKey = "none";

  expect(() => classKey.toStringKey()).toThrow(/first character/);
});

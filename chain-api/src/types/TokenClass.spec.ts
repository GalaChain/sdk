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
import { MAX_TOKEN_CLASS_AUTHORITIES, TokenClass, TokenClassKey } from "./TokenClass";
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

it("should deduplicate authorities when augmenting the list", async () => {
  // Given - an update that repeats the existing authority and a new one twice
  const update = {
    authorities: ["client|old-admin", "client|new-admin", "client|new-admin"] as UserAlias[]
  };

  // When
  const updatedToken = existingToken.updatedWith(update);

  // Then
  expect(updatedToken.authorities).toEqual(["client|new-admin", "client|old-admin"]);
});

it("should deduplicate and sort authorities when overwriting the list", async () => {
  // Given
  const update = {
    authorities: ["client|b-admin", "client|a-admin", "client|b-admin"] as UserAlias[],
    overwriteAuthorities: true
  };

  // When
  const updatedToken = existingToken.updatedWith(update);

  // Then
  expect(updatedToken.authorities).toEqual(["client|a-admin", "client|b-admin"]);
});

it("should reject an authorities list that exceeds the supported size", async () => {
  // Given - more distinct authorities than the supported maximum
  const authorities = Array.from(
    { length: MAX_TOKEN_CLASS_AUTHORITIES + 1 },
    (_unused, i) => `client|admin${i}` as UserAlias
  );
  const update = { authorities, overwriteAuthorities: true };

  // When
  const update_ = () => existingToken.updatedWith(update);

  // Then
  expect(update_).toThrow(`Token class may define at most ${MAX_TOKEN_CLASS_AUTHORITIES} authorities`);
});

it("should reject augmenting authorities past the supported size", async () => {
  // Given - one existing authority plus the maximum number of new ones
  const authorities = Array.from(
    { length: MAX_TOKEN_CLASS_AUTHORITIES },
    (_unused, i) => `client|admin${i}` as UserAlias
  );

  // When
  const update_ = () => existingToken.updatedWith({ authorities });

  // Then
  expect(update_).toThrow(`Token class may define at most ${MAX_TOKEN_CLASS_AUTHORITIES} authorities`);
});

it("should keep updating a stored class that already holds more authorities than the maximum", async () => {
  // Given
  const legacyAuthorities = Array.from(
    { length: MAX_TOKEN_CLASS_AUTHORITIES + 5 },
    (_unused, i) => `client|legacy${i}` as UserAlias
  );
  const legacyToken = plainToInstance(TokenClass, { ...existingToken, authorities: legacyAuthorities });

  // When
  const describedToken = legacyToken.updatedWith({ description: "new description" });
  const reducedToken = legacyToken.updatedWith({
    authorities: ["client|new-admin" as UserAlias],
    overwriteAuthorities: true
  });

  // Then
  expect(describedToken.authorities).toEqual(legacyAuthorities);
  expect(describedToken.description).toEqual("new description");
  expect(reducedToken.authorities).toEqual(["client|new-admin"]);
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

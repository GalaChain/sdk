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
import { CreateTokenClassDto, GalaChainResponse, UserAlias, createValidSubmitDTO } from "@gala-chain/api";
import { fixture, users, writesMap } from "@gala-chain/test";
import BigNumber from "bignumber.js";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { currency } from "../testdata/index";

it("should CreateTokenClass", async () => {
  // Given
  const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
    .caClientIdentity("test-admin", "CuratorOrg")
    .registeredUsers(users.admin);

  const tokenClassKey = currency.tokenClassKey();

  const dto: CreateTokenClassDto = await createValidSubmitDTO(CreateTokenClassDto, {
    tokenClass: tokenClassKey,
    maxCapacity: new BigNumber("1000000000"),
    maxSupply: new BigNumber("10000000000"),
    name: "TESTCURRENCY",
    description: "A mock currency for automated tests.",
    decimals: 4,
    network: "GC",
    totalMintAllowance: new BigNumber("100000000"),
    image: "http://app.gala.games/some-test-image-url",
    symbol: "AUTOTESTCOIN",
    isNonFungible: false,
    authorities: [users.admin.identityKey]
  })
    .withOperation("asset-channel_basic-asset_GalaChainToken:CreateTokenClass")
    .signed(users.admin.privateKey);

  // When
  const response = await contract.CreateTokenClass(ctx, dto);

  // Then
  expect(response).toEqual(GalaChainResponse.Success(tokenClassKey));

  const expectedInstance = currency.tokenInstance();
  const expectedClass = currency.tokenClass((defaults) => {
    const { tokenClass, signature, uniqueKey, dtoOperation, domainName, ...fromDto } = dto;
    const authorities = dto.authorities as UserAlias[];
    const missingInDto = { contractAddress: undefined, metadataAddress: undefined, rarity: undefined };
    return { ...defaults, ...fromDto, authorities, ...missingInDto, ...tokenClass };
  });
  expect(getWrites()).toEqual(writesMap(expectedInstance, expectedClass));
});

it("should CreateTokenClass when max supply is omitted", async () => {
  // Given
  const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
    .caClientIdentity("test-admin", "CuratorOrg")
    .registeredUsers(users.admin);

  const tokenClassKey = currency.tokenClassKey();

  const dto: CreateTokenClassDto = await createValidSubmitDTO(CreateTokenClassDto, {
    tokenClass: tokenClassKey,
    maxCapacity: new BigNumber("1000000000"),
    name: "TESTCURRENCY",
    description: "A mock currency for automated tests.",
    decimals: 4,
    network: "GC",
    totalMintAllowance: new BigNumber("100000000"),
    image: "http://app.gala.games/some-test-image-url",
    symbol: "AUTOTESTCOIN",
    isNonFungible: false,
    authorities: [users.admin.identityKey]
  })
    .withOperation("asset-channel_basic-asset_GalaChainToken:CreateTokenClass")
    .signed(users.admin.privateKey);

  // When
  const response = await contract.CreateTokenClass(ctx, dto);

  // Then
  expect(response).toEqual(GalaChainResponse.Success(tokenClassKey));

  const expectedInstance = currency.tokenInstance();
  const expectedClass = currency.tokenClass((defaults) => {
    const { tokenClass, signature, uniqueKey, dtoOperation, domainName, ...fromDto } = dto;
    const authorities = dto.authorities as UserAlias[];
    const missingInDto = { contractAddress: undefined, metadataAddress: undefined, rarity: undefined };
    return {
      ...defaults,
      ...fromDto,
      authorities,
      ...missingInDto,
      ...tokenClass,
      maxSupply: CreateTokenClassDto.DEFAULT_MAX_SUPPLY
    };
  });
  expect(getWrites()).toEqual(writesMap(expectedInstance, expectedClass));
});

it("should reject totalSupply greater than a finite maxSupply", async () => {
  // Given
  const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
    .caClientIdentity("test-admin", "CuratorOrg")
    .registeredUsers(users.admin);

  const tokenClassKey = currency.tokenClassKey();

  const dto: CreateTokenClassDto = await createValidSubmitDTO(CreateTokenClassDto, {
    tokenClass: tokenClassKey,
    maxCapacity: new BigNumber("1000000000"),
    maxSupply: new BigNumber("100"),
    totalSupply: new BigNumber("110"),
    name: "TESTCURRENCY",
    description: "A mock currency for automated tests.",
    decimals: 4,
    network: "GC",
    image: "http://app.gala.games/some-test-image-url",
    symbol: "AUTOTESTCOIN",
    isNonFungible: false,
    authorities: [users.admin.identityKey]
  })
    .withOperation("asset-channel_basic-asset_GalaChainToken:CreateTokenClass")
    .signed(users.admin.privateKey);

  // When
  const response = await contract.CreateTokenClass(ctx, dto);

  // Then
  expect(response).toEqual(
    expect.objectContaining({ Status: 0, Message: expect.stringContaining("cannot exceed maxSupply") })
  );
  expect(getWrites()).toEqual({});
});

it("should reject totalBurned greater than totalSupply", async () => {
  // Given
  const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
    .caClientIdentity("test-admin", "CuratorOrg")
    .registeredUsers(users.admin);

  const tokenClassKey = currency.tokenClassKey();

  const dto: CreateTokenClassDto = await createValidSubmitDTO(CreateTokenClassDto, {
    tokenClass: tokenClassKey,
    maxCapacity: new BigNumber("1000000000"),
    totalSupply: new BigNumber("0"),
    totalBurned: new BigNumber("5"),
    name: "TESTCURRENCY",
    description: "A mock currency for automated tests.",
    decimals: 4,
    network: "GC",
    image: "http://app.gala.games/some-test-image-url",
    symbol: "AUTOTESTCOIN",
    isNonFungible: false,
    authorities: [users.admin.identityKey]
  })
    .withOperation("asset-channel_basic-asset_GalaChainToken:CreateTokenClass")
    .signed(users.admin.privateKey);

  // When
  const response = await contract.CreateTokenClass(ctx, dto);

  // Then
  expect(response).toEqual(
    expect.objectContaining({ Status: 0, Message: expect.stringContaining("cannot exceed totalSupply") })
  );
  expect(getWrites()).toEqual({});
});

it("should reject an initial totalSupply with more decimal places than the class allows", async () => {
  // Given
  const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
    .caClientIdentity("test-admin", "CuratorOrg")
    .registeredUsers(users.admin);

  const tokenClassKey = currency.tokenClassKey();

  const dto: CreateTokenClassDto = await createValidSubmitDTO(CreateTokenClassDto, {
    tokenClass: tokenClassKey,
    maxCapacity: new BigNumber("1000000000"),
    maxSupply: new BigNumber("1000000000"),
    totalSupply: new BigNumber("1.2345"),
    name: "TESTCURRENCY",
    description: "A mock currency for automated tests.",
    decimals: 2,
    network: "GC",
    image: "http://app.gala.games/some-test-image-url",
    symbol: "AUTOTESTCOIN",
    isNonFungible: false,
    authorities: [users.admin.identityKey]
  })
    .withOperation("asset-channel_basic-asset_GalaChainToken:CreateTokenClass")
    .signed(users.admin.privateKey);

  // When
  const response = await contract.CreateTokenClass(ctx, dto);

  // Then
  expect(response).toEqual(
    expect.objectContaining({
      Status: 0,
      Message: expect.stringContaining("has more than 2 decimal places")
    })
  );
  expect(getWrites()).toEqual({});
});

it.each([
  ["maxSupply", new BigNumber("0.5"), new BigNumber("Infinity")],
  ["maxCapacity", new BigNumber("10"), new BigNumber("0.5")]
])("should reject a fractional NFT %s bound", async (field, maxSupply, maxCapacity) => {
  // Given
  const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
    .caClientIdentity("test-admin", "CuratorOrg")
    .registeredUsers(users.admin);

  const tokenClassKey = currency.tokenClassKey();

  const dto: CreateTokenClassDto = await createValidSubmitDTO(CreateTokenClassDto, {
    tokenClass: tokenClassKey,
    maxCapacity,
    maxSupply,
    name: "TESTNFT",
    description: "A mock NFT for automated tests.",
    decimals: 0,
    network: "GC",
    image: "http://app.gala.games/some-test-image-url",
    symbol: "AUTOTESTNFT",
    isNonFungible: true,
    authorities: [users.admin.identityKey]
  })
    .withOperation("asset-channel_basic-asset_GalaChainToken:CreateTokenClass")
    .signed(users.admin.privateKey);

  // When
  const response = await contract.CreateTokenClass(ctx, dto);

  // Then
  expect(response).toEqual(
    expect.objectContaining({
      Status: 0,
      Message: expect.stringContaining(`Token class ${field} for an NFT must be a whole number`)
    })
  );
  expect(getWrites()).toEqual({});
});

it("should reject a non-fungible token class with non-zero decimals", async () => {
  // Given
  const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
    .caClientIdentity("test-admin", "CuratorOrg")
    .registeredUsers(users.admin);

  const tokenClassKey = currency.tokenClassKey();

  const dto: CreateTokenClassDto = await createValidSubmitDTO(CreateTokenClassDto, {
    tokenClass: tokenClassKey,
    maxCapacity: new BigNumber("1000000000"),
    maxSupply: new BigNumber("10000000000"),
    name: "TESTNFT",
    description: "A mock NFT for automated tests.",
    decimals: 1,
    network: "GC",
    image: "http://app.gala.games/some-test-image-url",
    symbol: "AUTOTESTNFT",
    isNonFungible: true,
    authorities: [users.admin.identityKey]
  })
    .withOperation("asset-channel_basic-asset_GalaChainToken:CreateTokenClass")
    .signed(users.admin.privateKey);

  // When
  const response = await contract.CreateTokenClass(ctx, dto);

  // Then
  expect(response).toEqual(
    expect.objectContaining({
      Status: 0,
      Message: expect.stringContaining("Decimals for NFT should be 0")
    })
  );
  expect(getWrites()).toEqual({});
});

it("should reject a non-fungible token class with a quantity limit", async () => {
  // Given
  const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
    .caClientIdentity("test-admin", "CuratorOrg")
    .registeredUsers(users.admin);

  const tokenClassKey = currency.tokenClassKey();

  const dto: CreateTokenClassDto = await createValidSubmitDTO(CreateTokenClassDto, {
    tokenClass: tokenClassKey,
    maxCapacity: new BigNumber("1000000000"),
    maxSupply: new BigNumber("10000000000"),
    name: "TESTNFT",
    description: "A mock NFT for automated tests.",
    decimals: 0,
    network: "GC",
    image: "http://app.gala.games/some-test-image-url",
    symbol: "AUTOTESTNFT",
    isNonFungible: true,
    authorities: [users.admin.identityKey],
    quantityLimit: new BigNumber("5")
  })
    .withOperation("asset-channel_basic-asset_GalaChainToken:CreateTokenClass")
    .signed(users.admin.privateKey);

  // When
  const response = await contract.CreateTokenClass(ctx, dto);

  // Then
  expect(response).toEqual(
    expect.objectContaining({
      Status: 0,
      Message: expect.stringContaining("quantity limit cannot be set for a non-fungible token class")
    })
  );
  expect(getWrites()).toEqual({});
});

it("should allow zero and Infinity NFT supply and capacity bounds", async () => {
  // Given
  const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
    .caClientIdentity("test-admin", "CuratorOrg")
    .registeredUsers(users.admin);

  const tokenClassKey = currency.tokenClassKey();

  const dto: CreateTokenClassDto = await createValidSubmitDTO(CreateTokenClassDto, {
    tokenClass: tokenClassKey,
    maxCapacity: new BigNumber("0"),
    maxSupply: new BigNumber("Infinity"),
    name: "TESTNFT",
    description: "A mock NFT for automated tests.",
    decimals: 0,
    network: "GC",
    image: "http://app.gala.games/some-test-image-url",
    symbol: "AUTOTESTNFT",
    isNonFungible: true,
    authorities: [users.admin.identityKey]
  })
    .withOperation("asset-channel_basic-asset_GalaChainToken:CreateTokenClass")
    .signed(users.admin.privateKey);

  // When
  const response = await contract.CreateTokenClass(ctx, dto);

  // Then
  expect(response).toEqual(GalaChainResponse.Success(tokenClassKey));
  expect(getWrites()).not.toEqual({});
});

it.each([
  ["at the start of", "$Currency", "Success"],
  ["inside", "Curr$ency", "Error"],
  ["at the start of and inside", "$Curr$ency", "Error"]
])("should handle $ %s a token class key field", async (_where, category, outcome) => {
  // Given
  const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
    .caClientIdentity("test-admin", "CuratorOrg")
    .registeredUsers(users.admin);

  const tokenClassKey = currency.tokenClassKey();
  tokenClassKey.category = category;

  const dto: CreateTokenClassDto = await createValidSubmitDTO(CreateTokenClassDto, {
    tokenClass: tokenClassKey,
    maxCapacity: new BigNumber("1000000000"),
    name: "TESTCURRENCY",
    description: "A mock currency for automated tests.",
    decimals: 4,
    network: "GC",
    image: "http://app.gala.games/some-test-image-url",
    symbol: "AUTOTESTCOIN",
    isNonFungible: false,
    authorities: [users.admin.identityKey]
  })
    .withOperation("asset-channel_basic-asset_GalaChainToken:CreateTokenClass")
    .signed(users.admin.privateKey);

  // When
  const response = await contract.CreateTokenClass(ctx, dto);

  // Then
  if (outcome === "Success") {
    expect(response).toEqual(GalaChainResponse.Success(tokenClassKey));
  } else {
    expect(response).toEqual(
      expect.objectContaining({ Status: 0, Message: expect.stringContaining("only as its first character") })
    );
    expect(getWrites()).toEqual({});
  }
});

it("should deduplicate authorities on create", async () => {
  // Given
  const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
    .caClientIdentity("test-admin", "CuratorOrg")
    .registeredUsers(users.admin);

  const tokenClassKey = currency.tokenClassKey();

  const dto: CreateTokenClassDto = await createValidSubmitDTO(CreateTokenClassDto, {
    tokenClass: tokenClassKey,
    maxCapacity: new BigNumber("1000000000"),
    maxSupply: new BigNumber("10000000000"),
    name: "TESTCURRENCY",
    description: "A mock currency for automated tests.",
    decimals: 4,
    network: "GC",
    totalMintAllowance: new BigNumber("100000000"),
    image: "http://app.gala.games/some-test-image-url",
    symbol: "AUTOTESTCOIN",
    isNonFungible: false,
    authorities: [users.admin.identityKey, users.admin.identityKey] as UserAlias[]
  })
    .withOperation("asset-channel_basic-asset_GalaChainToken:CreateTokenClass")
    .signed(users.admin.privateKey);

  // When
  const response = await contract.CreateTokenClass(ctx, dto);

  // Then
  expect(response).toEqual(GalaChainResponse.Success(tokenClassKey));

  const expectedInstance = currency.tokenInstance();
  const expectedClass = currency.tokenClass((defaults) => {
    const { tokenClass, signature, uniqueKey, dtoOperation, domainName, ...fromDto } = dto;
    const missingInDto = { contractAddress: undefined, metadataAddress: undefined, rarity: undefined };
    return {
      ...defaults,
      ...fromDto,
      authorities: [users.admin.identityKey],
      ...missingInDto,
      ...tokenClass
    };
  });
  expect(getWrites()).toEqual(writesMap(expectedInstance, expectedClass));
});

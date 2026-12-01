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
import { plainToClass as plainToInstance } from "class-transformer";

import { createValidDTO } from "../types";
import {
  CreateNftCollectionDto,
  FetchNftCollectionAuthorizationDto,
  GrantNftCollectionAuthorizationDto,
  RevokeNftCollectionAuthorizationDto
} from "./nftCollection";

describe("NFT Collection DTOs", () => {
  describe("GrantNftCollectionAuthorizationDto", () => {
    it("should parse valid grant authorization DTO", async () => {
      // Given
      const valid = {
        collection: "TestCollection",
        authorizedUser: "client|testuser"
      };

      // When
      const dto = await createValidDTO<GrantNftCollectionAuthorizationDto>(
        GrantNftCollectionAuthorizationDto,
        valid as any
      );

      // Then
      expect(dto.collection).toEqual("TestCollection");
      expect(dto.authorizedUser).toEqual("client|testuser");
    });

    it("should fail validation when collection is missing", async () => {
      // Given
      const invalid = {
        authorizedUser: "client|testuser"
      };

      // When
      const dto = plainToInstance(GrantNftCollectionAuthorizationDto, invalid);
      const errors = await dto.validate();

      // Then
      expect(errors.length).toBeGreaterThan(0);
      expect(errors.some((e) => e.property === "collection")).toBe(true);
    });

    it("should fail validation when authorizedUser is missing", async () => {
      // Given
      const invalid = {
        collection: "TestCollection"
      };

      // When
      const dto = plainToInstance(GrantNftCollectionAuthorizationDto, invalid);
      const errors = await dto.validate();

      // Then
      expect(errors.length).toBeGreaterThan(0);
      expect(errors.some((e) => e.property === "authorizedUser")).toBe(true);
    });

    it("should fail validation when collection contains $ after the first character", async () => {
      // Given
      const invalid = {
        collection: "Mi$randus",
        authorizedUser: "client|testuser"
      };

      // When
      const dto = plainToInstance(GrantNftCollectionAuthorizationDto, invalid);
      const errors = await dto.validate();

      // Then
      expect(errors.some((e) => e.property === "collection")).toBe(true);
    });

    it("should fail validation when collection is longer than 200 characters", async () => {
      // Given
      const invalid = {
        collection: "a".repeat(201),
        authorizedUser: "client|testuser"
      };

      // When
      const dto = plainToInstance(GrantNftCollectionAuthorizationDto, invalid);
      const errors = await dto.validate();

      // Then
      expect(errors.some((e) => e.property === "collection")).toBe(true);
    });

    it("should fail validation when collection contains a non-ASCII character", async () => {
      // Given
      const invalid = {
        collection: "Straße",
        authorizedUser: "client|testuser"
      };

      // When
      const dto = plainToInstance(GrantNftCollectionAuthorizationDto, invalid);
      const errors = await dto.validate();

      // Then
      expect(errors.some((e) => e.property === "collection")).toBe(true);
    });

    it("should allow a leading $ in collection", async () => {
      // Given
      const valid = {
        collection: "$TestCollection",
        authorizedUser: "client|testuser"
      };

      // When
      const dto = await createValidDTO<GrantNftCollectionAuthorizationDto>(
        GrantNftCollectionAuthorizationDto,
        valid as any
      );

      // Then
      expect(dto.collection).toEqual("$TestCollection");
    });
  });

  describe("RevokeNftCollectionAuthorizationDto", () => {
    it("should parse valid revoke authorization DTO", async () => {
      // Given
      const valid = {
        collection: "TestCollection",
        authorizedUser: "client|testuser"
      };

      // When
      const dto = await createValidDTO<RevokeNftCollectionAuthorizationDto>(
        RevokeNftCollectionAuthorizationDto,
        valid as any
      );

      // Then
      expect(dto.collection).toEqual("TestCollection");
      expect(dto.authorizedUser).toEqual("client|testuser");
    });

    it("should fail validation when collection is missing", async () => {
      // Given
      const invalid = {
        authorizedUser: "client|testuser"
      };

      // When
      const dto = plainToInstance(RevokeNftCollectionAuthorizationDto, invalid);
      const errors = await dto.validate();

      // Then
      expect(errors.length).toBeGreaterThan(0);
      expect(errors.some((e) => e.property === "collection")).toBe(true);
    });
  });

  describe("FetchNftCollectionAuthorizationDto", () => {
    it("should parse valid fetch authorization DTO", async () => {
      // Given
      const valid = {
        collection: "TestCollection"
      };

      // When
      const dto = await createValidDTO(FetchNftCollectionAuthorizationDto, valid);

      // Then
      expect(dto.collection).toEqual("TestCollection");
    });

    it("should fail validation when collection is missing", async () => {
      // Given
      const invalid = {};

      // When
      const dto = plainToInstance(FetchNftCollectionAuthorizationDto, invalid);
      const errors = await dto.validate();

      // Then
      expect(errors.length).toBeGreaterThan(0);
      expect(errors.some((e) => e.property === "collection")).toBe(true);
    });
  });

  describe("CreateNftCollectionDto", () => {
    it("should parse valid create collection DTO with required fields", async () => {
      // Given
      const valid = {
        collection: "TestCollection",
        category: "Weapon",
        type: "Sword",
        additionalKey: "none",
        name: "Test Sword",
        symbol: "TSW",
        description: "A test sword",
        image: "https://example.com/image.png"
      };

      // When
      const dto = await createValidDTO<CreateNftCollectionDto>(CreateNftCollectionDto, valid as any);

      // Then
      expect(dto.collection).toEqual("TestCollection");
      expect(dto.category).toEqual("Weapon");
      expect(dto.type).toEqual("Sword");
      expect(dto.additionalKey).toEqual("none");
      expect(dto.name).toEqual("Test Sword");
      expect(dto.symbol).toEqual("TSW");
      expect(dto.description).toEqual("A test sword");
      expect(dto.image).toEqual("https://example.com/image.png");
    });

    it("should reject an empty additional key", async () => {
      // Given
      const invalid = {
        collection: "TestCollection",
        category: "Weapon",
        type: "Sword",
        additionalKey: "",
        name: "Test Sword",
        symbol: "TSW",
        description: "A test sword",
        image: "https://example.com/image.png"
      };

      // When
      const dto = plainToInstance(CreateNftCollectionDto, invalid);
      const errors = await dto.validate();

      // Then
      expect(errors.some((e) => e.property === "additionalKey")).toBe(true);
    });

    it("should reject an empty authority list", async () => {
      // Given
      const invalid = {
        collection: "TestCollection",
        category: "Weapon",
        type: "Sword",
        additionalKey: "none",
        name: "Test Sword",
        symbol: "TSW",
        description: "A test sword",
        image: "https://example.com/image.png",
        authorities: []
      };

      // When
      const dto = plainToInstance(CreateNftCollectionDto, invalid);
      const errors = await dto.validate();

      // Then
      expect(errors.some((e) => e.property === "authorities")).toBe(true);
    });

    it("should parse valid create collection DTO with optional fields", async () => {
      // Given
      const valid = {
        collection: "TestCollection",
        category: "Weapon",
        type: "Sword",
        additionalKey: "none",
        name: "Test Sword",
        symbol: "TSW",
        description: "A test sword",
        image: "https://example.com/image.png",
        metadataAddress: "0x123",
        contractAddress: "0x456",
        rarity: "Common",
        maxSupply: new BigNumber(1000),
        maxCapacity: new BigNumber(1000),
        authorities: ["client|user1", "client|user2"]
      };

      // When
      const dto = await createValidDTO<CreateNftCollectionDto>(CreateNftCollectionDto, valid as any);

      // Then
      expect(dto.collection).toEqual("TestCollection");
      expect(dto.description).toEqual("A test sword");
      expect(dto.image).toEqual("https://example.com/image.png");
      expect(dto.metadataAddress).toEqual("0x123");
      expect(dto.contractAddress).toEqual("0x456");
      expect(dto.rarity).toEqual("Common");
      expect(dto.maxSupply).toEqual(new BigNumber(1000));
      expect(dto.maxCapacity).toEqual(new BigNumber(1000));
      expect(dto.authorities).toEqual(["client|user1", "client|user2"]);
    });

    it("should fail validation when required fields are missing", async () => {
      // Given
      const invalid = {
        collection: "TestCollection"
        // Missing category, type, additionalKey, name, symbol, description, image
      };

      // When
      const dto = plainToInstance(CreateNftCollectionDto, invalid);
      const errors = await dto.validate();

      // Then
      expect(errors.length).toBeGreaterThan(0);
      const errorProperties = errors.map((e) => e.property);
      expect(errorProperties).toContain("category");
      expect(errorProperties).toContain("type");
      expect(errorProperties).toContain("additionalKey");
      expect(errorProperties).toContain("name");
      expect(errorProperties).toContain("symbol");
      expect(errorProperties).toContain("description");
      expect(errorProperties).toContain("image");
    });

    it("should serialize and deserialize correctly", async () => {
      // Given
      const valid = {
        collection: "TestCollection",
        category: "Weapon",
        type: "Sword",
        additionalKey: "none",
        name: "Test Sword",
        symbol: "TSW",
        description: "A test sword",
        image: "https://example.com/image.png",
        maxSupply: new BigNumber(1000),
        maxCapacity: new BigNumber(1000)
      };

      const dto = await createValidDTO<CreateNftCollectionDto>(CreateNftCollectionDto, valid as any);

      // When
      const serialized = dto.serialize();
      const deserialized = plainToInstance(CreateNftCollectionDto, JSON.parse(serialized));
      await deserialized.validate();

      // Then
      expect(deserialized.collection).toEqual("TestCollection");
      expect(deserialized.category).toEqual("Weapon");
      expect(deserialized.type).toEqual("Sword");
      expect(deserialized.description).toEqual("A test sword");
      expect(deserialized.image).toEqual("https://example.com/image.png");
      expect(deserialized.maxSupply).toEqual(new BigNumber(1000));
      expect(deserialized.maxCapacity).toEqual(new BigNumber(1000));
    });
  });
});

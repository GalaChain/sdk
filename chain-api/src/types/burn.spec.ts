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
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

import { BurnAndMintDto, BurnTokensDto, FetchBurnCountersWithPaginationDto, FetchBurnsDto } from "./burn";

const tokenInstance = {
  collection: "CC",
  category: "Currency",
  type: "TEST",
  additionalKey: "none",
  instance: "0"
};

describe("BurnTokensDto", () => {
  it("rejects more token instances than the max array size", async () => {
    // Given
    const tokenInstances = new Array(BurnTokensDto.MAX_ARR_SIZE + 1).fill({
      tokenInstanceKey: tokenInstance,
      quantity: "1"
    });
    const dto = plainToInstance(BurnTokensDto, { tokenInstances, uniqueKey: "burn-key" });

    // When
    const errors = await validate(dto);

    // Then
    expect(errors.some((e) => e.property === "tokenInstances")).toBe(true);
  });

  it("accepts token instances up to the max array size", async () => {
    // Given
    const tokenInstances = Array.from({ length: BurnTokensDto.MAX_ARR_SIZE }, (_, i) => ({
      tokenInstanceKey: { ...tokenInstance, instance: `${i}` },
      quantity: "1"
    }));
    const dto = plainToInstance(BurnTokensDto, { tokenInstances, uniqueKey: "burn-key" });

    // When
    const errors = await validate(dto);

    // Then
    expect(errors.some((e) => e.property === "tokenInstances")).toBe(false);
  });

  it("rejects duplicate token instance keys", async () => {
    // Given
    const tokenInstances = [
      { tokenInstanceKey: tokenInstance, quantity: "1" },
      { tokenInstanceKey: { ...tokenInstance }, quantity: "2" }
    ];
    const dto = plainToInstance(BurnTokensDto, { tokenInstances, uniqueKey: "burn-key" });

    // When
    const errors = await validate(dto);

    // Then
    expect(errors.some((e) => e.property === "tokenInstances")).toBe(true);
  });
});

describe("BurnAndMintDto", () => {
  it("keeps a deprecated MAX_ARR_SIZE constant for compatibility", () => {
    // When & Then
    expect(BurnAndMintDto.MAX_ARR_SIZE).toBe(1000);
  });
});

describe("FetchBurnsDto", () => {
  it("rejects created when a preceding key field is missing", async () => {
    // Given
    const dto = plainToInstance(FetchBurnsDto, {
      burnedBy: "client|user1",
      collection: "Test",
      created: 1700000000000
    });

    // When
    const errors = await validate(dto);

    // Then
    expect(errors.map((e) => e.property)).toEqual(
      expect.arrayContaining(["category", "type", "additionalKey", "instance"])
    );
  });

  it("accepts created when all preceding key fields are present", async () => {
    // Given
    const dto = plainToInstance(FetchBurnsDto, {
      burnedBy: "client|user1",
      collection: "Test",
      category: "Item",
      type: "Sword",
      additionalKey: "none",
      instance: "1",
      created: 1700000000000
    });

    // When
    const errors = await validate(dto);

    // Then
    expect(errors).toHaveLength(0);
  });
});

describe("FetchBurnCountersWithPaginationDto", () => {
  it("rejects an empty string category even when collection is missing", async () => {
    // Given
    const dto = plainToInstance(FetchBurnCountersWithPaginationDto, { category: "" });

    // When
    const errors = await validate(dto);

    // Then
    expect(errors.some((e) => e.property === "category")).toBe(true);
    expect(errors.some((e) => e.property === "collection")).toBe(true);
  });

  it("does not flag a valid collection-only prefix", async () => {
    // Given
    const dto = plainToInstance(FetchBurnCountersWithPaginationDto, { collection: "CC" });

    // When
    const errors = await validate(dto);

    // Then
    const prefixProps = ["collection", "category", "type", "additionalKey"];
    expect(errors.some((e) => prefixProps.includes(e.property))).toBe(false);
  });
});

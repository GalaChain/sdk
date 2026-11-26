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

import { generateSchema } from "../utils/generate-schema";
import {
  DeleteAllowancesDto,
  FetchAllowancesDto,
  FetchAllowancesLegacyDto,
  FullAllowanceCheckDto,
  RefreshAllowancesDto
} from "./allowance";

const allowanceKey = {
  grantedTo: "client|user1",
  collection: "CC",
  category: "Currency",
  type: "TEST",
  additionalKey: "none",
  instance: "0",
  allowanceType: 0,
  grantedBy: "client|admin"
};

describe("RefreshAllowancesDto", () => {
  it("rejects more allowances than the max array size", async () => {
    // Given
    const allowances = new Array(RefreshAllowancesDto.MAX_ARR_SIZE + 1).fill({
      allowanceKey,
      uses: "1",
      expires: 0
    });
    const dto = plainToInstance(RefreshAllowancesDto, { allowances, uniqueKey: "refresh-key" });

    // When
    const errors = await validate(dto);

    // Then
    expect(errors.some((e) => e.property === "allowances")).toBe(true);
  });

  it("accepts allowances up to the max array size", async () => {
    // Given
    const allowances = Array.from({ length: RefreshAllowancesDto.MAX_ARR_SIZE }, (_, i) => ({
      allowanceKey: { ...allowanceKey, instance: `${i}` },
      uses: "1",
      expires: 0
    }));
    const dto = plainToInstance(RefreshAllowancesDto, { allowances, uniqueKey: "refresh-key" });

    // When
    const errors = await validate(dto);

    // Then
    expect(errors.some((e) => e.property === "allowances")).toBe(false);
  });

  it("rejects duplicate allowance keys", async () => {
    // Given
    const allowances = [
      { allowanceKey, uses: "1", expires: 0 },
      { allowanceKey: { ...allowanceKey }, uses: "2", expires: 0 }
    ];
    const dto = plainToInstance(RefreshAllowancesDto, { allowances, uniqueKey: "refresh-key" });

    // When
    const errors = await validate(dto);

    // Then
    expect(errors.some((e) => e.property === "allowances")).toBe(true);
  });

  it("accepts the same token key for different grantedTo users", async () => {
    // Given
    const allowances = [
      { allowanceKey: { ...allowanceKey, grantedTo: "client|user1" }, uses: "1", expires: 0 },
      { allowanceKey: { ...allowanceKey, grantedTo: "client|user2" }, uses: "1", expires: 0 }
    ];
    const dto = plainToInstance(RefreshAllowancesDto, { allowances, uniqueKey: "refresh-key" });

    // When
    const errors = await validate(dto);

    // Then
    expect(errors.some((e) => e.property === "allowances")).toBe(false);
  });
});

describe("FullAllowanceCheckDto", () => {
  it("documents the allowanceType default used when the field is omitted", () => {
    // Given
    const schema = generateSchema(FullAllowanceCheckDto);

    // When
    const allowanceTypeSchema = schema.properties?.allowanceType as { description?: string };
    const description = allowanceTypeSchema?.description;

    // Then
    expect(description).toBe("AllowanceType to check. Default: Transfer (3)");
  });
});

describe("FetchAllowancesDto", () => {
  it("rejects an empty string category even when collection is missing", async () => {
    // Given
    const dto = plainToInstance(FetchAllowancesDto, {
      grantedTo: "client|user1",
      category: ""
    });

    // When
    const errors = await validate(dto);

    // Then
    expect(errors.some((e) => e.property === "category")).toBe(true);
  });

  it("rejects collection missing when category is an empty string", async () => {
    // Given
    const dto = plainToInstance(FetchAllowancesDto, {
      grantedTo: "client|user1",
      category: ""
    });

    // When
    const errors = await validate(dto);

    // Then
    expect(errors.some((e) => e.property === "collection")).toBe(true);
  });

  it("accepts a valid collection-only prefix", async () => {
    // Given
    const dto = plainToInstance(FetchAllowancesDto, {
      grantedTo: "client|user1",
      collection: "CC"
    });

    // When
    const errors = await validate(dto);

    // Then
    expect(errors).toEqual([]);
  });
});

const prefixProps = ["collection", "category", "type", "additionalKey", "instance"];

describe("FetchAllowancesLegacyDto", () => {
  it("rejects an empty string category even when collection is missing", async () => {
    // Given
    const dto = plainToInstance(FetchAllowancesLegacyDto, { grantedTo: "client|user1", category: "" });

    // When
    const errors = await validate(dto);

    // Then
    expect(errors.some((e) => e.property === "category")).toBe(true);
    expect(errors.some((e) => e.property === "collection")).toBe(true);
  });

  it("does not flag a valid collection-only prefix", async () => {
    // Given
    const dto = plainToInstance(FetchAllowancesLegacyDto, { grantedTo: "client|user1", collection: "CC" });

    // When
    const errors = await validate(dto);

    // Then
    expect(errors.some((e) => prefixProps.includes(e.property))).toBe(false);
  });
});

describe("DeleteAllowancesDto", () => {
  it("rejects an empty string category even when collection is missing", async () => {
    // Given
    const dto = plainToInstance(DeleteAllowancesDto, { grantedTo: "client|user1", category: "" });

    // When
    const errors = await validate(dto);

    // Then
    expect(errors.some((e) => e.property === "category")).toBe(true);
    expect(errors.some((e) => e.property === "collection")).toBe(true);
  });

  it("does not flag a valid collection-only prefix", async () => {
    // Given
    const dto = plainToInstance(DeleteAllowancesDto, { grantedTo: "client|user1", collection: "CC" });

    // When
    const errors = await validate(dto);

    // Then
    expect(errors.some((e) => prefixProps.includes(e.property))).toBe(false);
  });
});

describe("FullAllowanceCheckDto", () => {
  it("rejects an empty string category even when collection is missing", async () => {
    // Given
    const dto = plainToInstance(FullAllowanceCheckDto, { category: "" });

    // When
    const errors = await validate(dto);

    // Then
    expect(errors.some((e) => e.property === "category")).toBe(true);
    expect(errors.some((e) => e.property === "collection")).toBe(true);
  });

  it("does not flag a valid collection-only prefix", async () => {
    // Given
    const dto = plainToInstance(FullAllowanceCheckDto, { collection: "CC" });

    // When
    const errors = await validate(dto);

    // Then
    expect(errors.some((e) => prefixProps.includes(e.property))).toBe(false);
  });
});

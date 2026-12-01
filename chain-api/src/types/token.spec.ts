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

import { FetchTokenClassesDto, FetchTokenInstancesDto } from "./token";

const tokenClassKey = {
  collection: "CC",
  category: "Currency",
  type: "TEST",
  additionalKey: "none"
};

const tokenInstanceKey = {
  ...tokenClassKey,
  instance: "0"
};

describe("FetchTokenClassesDto", () => {
  it("rejects more token classes than the max array size", async () => {
    // Given
    const tokenClasses = new Array(FetchTokenClassesDto.MAX_ARR_SIZE + 1).fill(tokenClassKey);
    const dto = plainToInstance(FetchTokenClassesDto, { tokenClasses });

    // When
    const errors = await validate(dto);

    // Then
    expect(errors.some((e) => e.property === "tokenClasses")).toBe(true);
  });

  it("accepts token classes up to the max array size", async () => {
    // Given
    const tokenClasses = new Array(FetchTokenClassesDto.MAX_ARR_SIZE).fill(tokenClassKey);
    const dto = plainToInstance(FetchTokenClassesDto, { tokenClasses });

    // When
    const errors = await validate(dto);

    // Then
    expect(errors.some((e) => e.property === "tokenClasses")).toBe(false);
  });
});

describe("FetchTokenInstancesDto", () => {
  it("rejects more token instances than the max array size", async () => {
    // Given
    const tokenInstances = new Array(FetchTokenInstancesDto.MAX_ARR_SIZE + 1).fill(tokenInstanceKey);
    const dto = plainToInstance(FetchTokenInstancesDto, { tokenInstances });

    // When
    const errors = await validate(dto);

    // Then
    expect(errors.some((e) => e.property === "tokenInstances")).toBe(true);
  });

  it("accepts token instances up to the max array size", async () => {
    // Given
    const tokenInstances = new Array(FetchTokenInstancesDto.MAX_ARR_SIZE).fill(tokenInstanceKey);
    const dto = plainToInstance(FetchTokenInstancesDto, { tokenInstances });

    // When
    const errors = await validate(dto);

    // Then
    expect(errors.some((e) => e.property === "tokenInstances")).toBe(false);
  });
});

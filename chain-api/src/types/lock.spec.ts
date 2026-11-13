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

import { LockTokensDto, UnlockTokensDto } from "./lock";

const tokenInstance = {
  collection: "CC",
  category: "Currency",
  type: "TEST",
  additionalKey: "none",
  instance: "0"
};

describe("LockTokensDto", () => {
  it("rejects more token instances than the max array size", async () => {
    // Given
    const tokenInstances = new Array(LockTokensDto.MAX_ARR_SIZE + 1).fill({
      tokenInstanceKey: tokenInstance,
      quantity: "1"
    });
    const dto = plainToInstance(LockTokensDto, { tokenInstances, uniqueKey: "lock-key" });

    // When
    const errors = await validate(dto);

    // Then
    expect(errors.some((e) => e.property === "tokenInstances")).toBe(true);
  });

  it("accepts token instances up to the max array size", async () => {
    // Given
    const tokenInstances = new Array(LockTokensDto.MAX_ARR_SIZE).fill({
      tokenInstanceKey: tokenInstance,
      quantity: "1"
    });
    const dto = plainToInstance(LockTokensDto, { tokenInstances, uniqueKey: "lock-key" });

    // When
    const errors = await validate(dto);

    // Then
    expect(errors.some((e) => e.property === "tokenInstances")).toBe(false);
  });
});

describe("UnlockTokensDto", () => {
  it("rejects more token instances than the max array size", async () => {
    // Given
    const tokenInstances = new Array(UnlockTokensDto.MAX_ARR_SIZE + 1).fill({
      tokenInstanceKey: tokenInstance,
      quantity: "1"
    });
    const dto = plainToInstance(UnlockTokensDto, { tokenInstances, uniqueKey: "unlock-key" });

    // When
    const errors = await validate(dto);

    // Then
    expect(errors.some((e) => e.property === "tokenInstances")).toBe(true);
  });

  it("accepts token instances up to the max array size", async () => {
    // Given
    const tokenInstances = new Array(UnlockTokensDto.MAX_ARR_SIZE).fill({
      tokenInstanceKey: tokenInstance,
      quantity: "1"
    });
    const dto = plainToInstance(UnlockTokensDto, { tokenInstances, uniqueKey: "unlock-key" });

    // When
    const errors = await validate(dto);

    // Then
    expect(errors.some((e) => e.property === "tokenInstances")).toBe(false);
  });
});

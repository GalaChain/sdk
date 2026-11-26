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
import { LockTokenDto, LockTokensDto, UnlockTokensDto } from "./lock";

const tokenInstance = {
  collection: "CC",
  category: "Currency",
  type: "TEST",
  additionalKey: "none",
  instance: "0"
};

describe("LockTokenDto", () => {
  it("documents that lockAuthority is chosen by the caller and not bound by the Lock allowance", () => {
    // Given
    const schema = generateSchema(LockTokenDto);

    // When
    const lockAuthoritySchema = schema.properties?.lockAuthority as { description?: string };
    const description = lockAuthoritySchema?.description;

    // Then
    expect(description).toContain("the allowance only authorizes the locked quantity and does not");
    expect(description).toContain("bind or limit lockAuthority");
  });

  it("documents that vesting hold cancellation differs between NFTs and fungible tokens", () => {
    // Given
    const schema = generateSchema(LockTokenDto);

    // When
    const vestingPeriodStartSchema = schema.properties?.vestingPeriodStart as { description?: string };
    const description = vestingPeriodStartSchema?.description;

    // Then
    expect(description).toContain("on an NFT, the owner, lock creator, lockAuthority, or token authority");
    expect(description).toContain(
      "on a fungible token, the normal unlock operation always skips vesting holds"
    );
  });
});

describe("LockTokensDto", () => {
  it("documents that lockAuthority is chosen by the caller and not bound by the Lock allowance", () => {
    // Given
    const schema = generateSchema(LockTokensDto);

    // When
    const lockAuthoritySchema = schema.properties?.lockAuthority as { description?: string };
    const description = lockAuthoritySchema?.description;

    // Then
    expect(description).toContain("the allowance only authorizes the locked quantity and does not");
    expect(description).toContain("bind or limit lockAuthority");
  });

  it("documents that expires is chosen by the caller and not bound by the Lock allowance", () => {
    // Given
    const schema = generateSchema(LockTokensDto);

    // When
    const expiresSchema = schema.properties?.expires as { description?: string };
    const description = expiresSchema?.description;

    // Then
    expect(description).toContain("the allowance only authorizes the locked quantity and does not");
    expect(description).toContain("bind or limit the expiration");
  });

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
    const tokenInstances = Array.from({ length: LockTokensDto.MAX_ARR_SIZE }, (_, i) => ({
      tokenInstanceKey: { ...tokenInstance, instance: `${i}` },
      quantity: "1"
    }));
    const dto = plainToInstance(LockTokensDto, { tokenInstances, uniqueKey: "lock-key" });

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
    const dto = plainToInstance(LockTokensDto, { tokenInstances, uniqueKey: "lock-key" });

    // When
    const errors = await validate(dto);

    // Then
    expect(errors.some((e) => e.property === "tokenInstances")).toBe(true);
  });

  it("accepts the same token instance key for different owners", async () => {
    // Given
    const tokenInstances = [
      { tokenInstanceKey: tokenInstance, quantity: "1", owner: "client|user1" },
      { tokenInstanceKey: tokenInstance, quantity: "1", owner: "client|user2" }
    ];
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
    const tokenInstances = Array.from({ length: UnlockTokensDto.MAX_ARR_SIZE }, (_, i) => ({
      tokenInstanceKey: { ...tokenInstance, instance: `${i}` },
      quantity: "1"
    }));
    const dto = plainToInstance(UnlockTokensDto, { tokenInstances, uniqueKey: "unlock-key" });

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
    const dto = plainToInstance(UnlockTokensDto, { tokenInstances, uniqueKey: "unlock-key" });

    // When
    const errors = await validate(dto);

    // Then
    expect(errors.some((e) => e.property === "tokenInstances")).toBe(true);
  });
});

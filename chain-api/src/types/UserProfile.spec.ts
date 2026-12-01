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
import { UserProfile } from "./UserProfile";
import { createValidChainObject } from "./createValidChainObject";

const validEthAddress = "0abB6F637a51eb26665e0DeBc5CE8A84e1fa8AC3";

describe("UserProfile ethAddress", () => {
  it("should accept a checksummed Ethereum address", async () => {
    // Given
    const plain = { alias: "client|123", ethAddress: validEthAddress };

    // When
    const profile = await createValidChainObject(UserProfile, plain as unknown as UserProfile);

    // Then
    expect(profile.ethAddress).toBe(validEthAddress);
  });

  it("should accept a missing ethAddress (e.g. multisig profiles)", async () => {
    // Given
    const plain = { alias: "client|123" };

    // When
    const profile = await createValidChainObject(UserProfile, plain as unknown as UserProfile);

    // Then
    expect(profile.ethAddress).toBeUndefined();
  });

  it("should reject a non-checksummed Ethereum address", async () => {
    // Given
    const plain = { alias: "client|123", ethAddress: validEthAddress.toLowerCase() };

    // When & Then
    await expect(createValidChainObject(UserProfile, plain as unknown as UserProfile)).rejects.toThrow();
  });

  it("should reject a checksummed Ethereum address with a 0x prefix", async () => {
    // Given
    const plain = { alias: "client|123", ethAddress: `0x${validEthAddress}` };

    // When & Then
    await expect(createValidChainObject(UserProfile, plain as unknown as UserProfile)).rejects.toThrow();
  });

  it("should reject a value that is not a valid Ethereum address at all", async () => {
    // Given
    const plain = { alias: "client|123", ethAddress: "not-an-eth-address" };

    // When & Then
    await expect(createValidChainObject(UserProfile, plain as unknown as UserProfile)).rejects.toThrow();
  });

  it("should bound an oversized ethAddress in the error message", async () => {
    // Given
    const oversizedValue = "a".repeat(200);
    const plain = { alias: "client|123", ethAddress: oversizedValue };

    // When
    const failed = createValidChainObject(UserProfile, plain as unknown as UserProfile);

    // Then
    await expect(failed).rejects.toThrow(`${"a".repeat(64)}...`);
    await expect(failed).rejects.not.toThrow(oversizedValue);
  });
});

describe("UserProfile signers and roles", () => {
  it("should accept signers at the maximum count", async () => {
    // Given
    const plain = {
      alias: "client|123",
      signers: Array.from({ length: UserProfile.MAX_SIGNERS }, (_, i) => `client|signer-${i}`)
    };

    // When & Then
    await expect(createValidChainObject(UserProfile, plain as unknown as UserProfile)).resolves.toBeDefined();
  });

  it("should reject signers beyond the maximum count", async () => {
    // Given
    const plain = {
      alias: "client|123",
      signers: Array.from({ length: UserProfile.MAX_SIGNERS + 1 }, (_, i) => `client|signer-${i}`)
    };

    // When & Then
    await expect(createValidChainObject(UserProfile, plain as unknown as UserProfile)).rejects.toThrow();
  });

  it("should accept roles at the maximum count", async () => {
    // Given
    const plain = {
      alias: "client|123",
      roles: Array.from({ length: UserProfile.MAX_ROLES }, (_, i) => `role-${i}`)
    };

    // When & Then
    await expect(createValidChainObject(UserProfile, plain as unknown as UserProfile)).resolves.toBeDefined();
  });

  it("should reject roles beyond the maximum count", async () => {
    // Given
    const plain = {
      alias: "client|123",
      roles: Array.from({ length: UserProfile.MAX_ROLES + 1 }, (_, i) => `role-${i}`)
    };

    // When & Then
    await expect(createValidChainObject(UserProfile, plain as unknown as UserProfile)).rejects.toThrow();
  });
});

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
import { GetMyProfileDto, RegisterUserDto, signatures } from "@gala-chain/api";
import { instanceToInstance } from "class-transformer";

import { ChainUser } from "./ChainUser";
import { genKeyPair, getEthAddress, getPublicKey } from "./keys";

describe("ChainUser", () => {
  describe("constructor", () => {
    it("should create a ChainUser with eth prefix when name is not provided", () => {
      // Given
      const { privateKey, publicKey } = genKeyPair();
      const ethAddress = getEthAddress(publicKey);

      // When
      const chainUser = new ChainUser({ privateKey });

      // Then
      expect(chainUser).toEqual(
        expect.objectContaining({
          prefix: "eth",
          name: ethAddress,
          identityKey: `eth|${ethAddress}`,
          ethAddress,
          publicKey
        })
      );
    });

    it("should create a ChainUser with client prefix when name is provided", () => {
      // Given
      const { privateKey, publicKey } = genKeyPair();
      const ethAddress = getEthAddress(publicKey);
      const name = "some-name";

      // When
      const chainUser = new ChainUser({ name, privateKey });

      // Then
      expect(chainUser).toEqual(
        expect.objectContaining({
          prefix: "client",
          name,
          identityKey: `client|${name}`,
          ethAddress,
          publicKey
        })
      );
    });
  });

  describe("withRandomKeys", () => {
    it("should create a ChainUser with random keys and eth prefix when name is not provided", () => {
      // When
      const chainUser = ChainUser.withRandomKeys();

      // Then
      expect(chainUser).toEqual(
        expect.objectContaining({
          prefix: "eth",
          name: chainUser.ethAddress,
          identityKey: `eth|${chainUser.ethAddress}`
        })
      );
    });

    it("should create a ChainUser with random keys and client prefix when name is provided", () => {
      // Given
      const name = "some-name";

      // When
      const chainUser = ChainUser.withRandomKeys(name);

      // Then
      expect(chainUser).toEqual(
        expect.objectContaining({
          prefix: "client",
          name,
          identityKey: `client|${name}`
        })
      );
    });

    it("strips only a leading client prefix", () => {
      const { privateKey } = genKeyPair();
      const chainUser = new ChainUser({ name: "client|some-name", privateKey });

      expect(chainUser.identityKey).toEqual("client|some-name");
      expect(chainUser.name).toEqual("some-name");
    });

    it("rejects a name that is not a valid alias", () => {
      const { privateKey } = genKeyPair();

      expect(() => new ChainUser({ name: "", privateKey })).toThrow(/Invalid user alias/);
      expect(() => new ChainUser({ name: "xclient|y", privateKey })).toThrow(/Invalid user alias/);
    });
  });

  describe("sign", () => {
    // private key with 3 leading zero nibbles, so stripping 0-3 of them covers
    // every accepted hex length (61-64) while padding back to the same bytes
    const canonicalHex = "0000000000000000000000000000000000000000000000000000000000000001";
    const base64 = Buffer.from(canonicalHex, "hex").toString("base64");
    const expectedPublicKey = getPublicKey(canonicalHex);

    it.each([
      ["64-digit hex", canonicalHex],
      ["63-digit hex", canonicalHex.slice(1)],
      ["62-digit hex", canonicalHex.slice(2)],
      ["61-digit hex", canonicalHex.slice(3)],
      ["0x-prefixed 61-digit hex", `0x${canonicalHex.slice(3)}`],
      ["base64", base64]
    ])("derives the identity and signs with %s private key", (_, privateKey) => {
      // Given
      const user = new ChainUser({ privateKey });

      // When
      const signed = user.sign(new GetMyProfileDto());
      const signedInPlace = user.signInPlace(new GetMyProfileDto());
      const signedPublicKey = user.signPublicKey(new RegisterUserDto());

      // Then
      expect(user.publicKey).toEqual(expectedPublicKey);
      expect(signed.isSignatureValid(user.publicKey)).toBe(true);
      expect(signedInPlace.isSignatureValid(user.publicKey)).toBe(true);

      const payload = instanceToInstance(signedPublicKey);
      delete payload.publicKeySignature;
      const isValid = signatures.isValidSignature(
        signedPublicKey.publicKeySignature as string,
        payload,
        user.publicKey
      );
      expect(isValid).toBe(true);
    });

    it.each([
      ["60-digit hex", canonicalHex.slice(4)],
      ["65-digit hex", `0${canonicalHex}`]
    ])("rejects a %s private key", (_, privateKey) => {
      // When & Then
      expect(() => new ChainUser({ privateKey })).toThrow("Cannot normalize secp256k1 private key");
    });
  });
});

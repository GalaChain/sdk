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
import { signatures } from "@gala-chain/api";

import { genKeyPair } from "../generic/keys";
import { serialize } from "./serialize";
import { signPlain } from "./sign";

describe("signPlain", () => {
  // Rebuild the DTO as it reaches the verifier: data fields plus the produced
  // signature, without the in-memory serialize helper.
  const asTransported = (dto: Record<string, unknown>, signature: string) => ({ ...dto, signature });

  it("should produce a signature the verifier accepts for a plain DTO", () => {
    // Given
    const { privateKey, publicKey } = genKeyPair();
    const dto = { user: "client|alice", quantity: "1", uniqueKey: "key-1" };

    // When
    const signed = signPlain(dto, privateKey);

    // Then
    const transported = asTransported(dto, signed.signature as string);
    expect(signatures.isValidSignature(signed.signature as string, transported, publicKey)).toBe(true);
  });

  it("should serialize the latest payload and signature when a signed result is signed again", () => {
    // Given an earlier signed result reused as input with a changed field
    const { privateKey, publicKey } = genKeyPair();
    const first = signPlain({ user: "client|alice", quantity: "1", uniqueKey: "key-1" }, privateKey);
    const changed = { ...first, quantity: "2", uniqueKey: "key-2" };

    // When
    const second = signPlain(changed, privateKey);

    // Then
    const sent = JSON.parse(serialize(second));
    expect(sent.quantity).toBe("2");
    expect(sent.uniqueKey).toBe("key-2");
    expect(sent.signature).toBe(second.signature);
    expect(sent.signature).not.toBe(first.signature);
    expect(signatures.isValidSignature(sent.signature, { ...sent }, publicKey)).toBe(true);
  });

  it("should keep the signed preimage aligned with the verifier when trace is present", () => {
    // Given
    const { privateKey, publicKey } = genKeyPair();
    const dto = { user: "client|alice", quantity: "1", uniqueKey: "key-1", trace: { id: "t-1" } };

    // When
    const signed = signPlain(dto, privateKey);

    // Then
    const transported = asTransported(dto, signed.signature as string);
    expect(signatures.isValidSignature(signed.signature as string, transported, publicKey)).toBe(true);
  });

  it("should keep the signed preimage aligned with the verifier when a prefix is present", () => {
    // Given
    const { privateKey, publicKey } = genKeyPair();
    const dto = { user: "client|alice", quantity: "1", uniqueKey: "key-1", prefix: "0x1234" };

    // When
    const signed = signPlain(dto, privateKey);

    // Then
    const transported = asTransported(dto, signed.signature as string);
    expect(signatures.isValidSignature(signed.signature as string, transported, publicKey)).toBe(true);
  });

  it("should serialize the returned DTO through the transport serializer", () => {
    // Given
    const { privateKey } = genKeyPair();
    const dto = { user: "client|alice", quantity: "1", uniqueKey: "key-1" };
    const signed = signPlain(dto, privateKey);

    // When
    const wire = serialize(signed);

    // Then
    expect(JSON.parse(wire)).toEqual({ ...dto, signature: signed.signature });
  });

  it("should serialize the returned DTO through its own serialize method", () => {
    // Given
    const { privateKey } = genKeyPair();
    const dto = { user: "client|alice", quantity: "1", uniqueKey: "key-1" };
    const signed = signPlain(dto, privateKey);

    // When
    const wire = signed.serialize();

    // Then
    expect(JSON.parse(wire)).toEqual({ ...dto, signature: signed.signature });
  });

  describe("signing domain", () => {
    const previousNetwork = process.env.GC_NETWORK;
    afterEach(() => {
      if (previousNetwork === undefined) {
        delete process.env.GC_NETWORK;
      } else {
        process.env.GC_NETWORK = previousNetwork;
      }
    });

    it("should sign over the configured domainName", () => {
      // Given
      process.env.GC_NETWORK = "STG";
      const { privateKey, publicKey } = genKeyPair();
      const dto = { user: "client|alice", uniqueKey: "key-1" };

      // When
      const signed = signPlain(dto, privateKey);

      // Then
      expect(signed.domainName).toEqual("GalaChainStage");
      const transported = { ...dto, domainName: "GalaChainStage", signature: signed.signature as string };
      expect(signatures.isValidSignature(signed.signature as string, transported, publicKey)).toBe(true);
    });

    it("should refuse to add the domainName to a payload carrying a new-key proof", () => {
      // Given
      process.env.GC_NETWORK = "STG";
      const { privateKey } = genKeyPair();
      const dto = { user: "client|alice", publicKeySignature: "proof-made-without-domain" };

      // When & Then
      expect(() => signPlain(dto, privateKey)).toThrow(/already carries a signature or new-key proof/);
    });
  });
});

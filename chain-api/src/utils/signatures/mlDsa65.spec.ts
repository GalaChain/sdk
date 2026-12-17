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
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { instanceToInstance } from "class-transformer";

import { normalizePublicKey } from "../../types/PublicKey";
import { ChainCallDTO } from "../../types/dtos";
import { getPayloadToSign } from "./getPayloadToSign";
import signatures from "./index";
import mlDsa65 from "./mlDsa65";

class TestDto extends ChainCallDTO {
  public amount: string;
}

function unsignedDto(signerAddress: string): TestDto {
  const dto = new TestDto();
  dto.amount = "100";
  dto.domainName = "GalaChainDev";
  dto.signerAddress = signerAddress as TestDto["signerAddress"];
  return dto;
}

const { privateKey, publicKey } = mlDsa65.genKeyPair();
const address = mlDsa65.getAddress(publicKey);

describe("key material", () => {
  it("has FIPS 204 sizes and is detected by length", () => {
    const signature = signatures.getSignature(unsignedDto(address), privateKey);

    expect(Buffer.from(publicKey, "base64")).toHaveLength(1952);
    expect(Buffer.from(privateKey, "base64")).toHaveLength(4032);
    expect(Buffer.from(signature, "base64")).toHaveLength(3309);

    expect(mlDsa65.isPublicKey(publicKey)).toBe(true);
    expect(mlDsa65.isSecretKey(privateKey)).toBe(true);
    expect(mlDsa65.isSignature(signature)).toBe(true);
  });

  it("never mistakes secp256k1 material for ML-DSA-65, nor the reverse", () => {
    const secp = signatures.genKeyPair();
    const secpSignature = signatures.getSignature(unsignedDto(address), secp.privateKey);

    expect(mlDsa65.isPublicKey(secp.publicKey)).toBe(false);
    expect(mlDsa65.isSecretKey(secp.privateKey)).toBe(false);
    expect(mlDsa65.isSignature(secpSignature)).toBe(false);

    expect(mlDsa65.isPublicKey(privateKey)).toBe(false);
    expect(mlDsa65.isSecretKey(publicKey)).toBe(false);
    expect(() => signatures.normalizePublicKey(publicKey)).toThrow(); // secp256k1 normalizer
  });

  it("rejects input of a wrong length", () => {
    expect(mlDsa65.isPublicKey(publicKey + "AAAA")).toBe(false);
    expect(mlDsa65.isPublicKey(publicKey.slice(0, -4))).toBe(false);
    expect(mlDsa65.isPublicKey("A".repeat(1_000_000))).toBe(false);
  });

  it("accepts hex and base64 keys, and normalizes them to the same base64", () => {
    const hex = Buffer.from(publicKey, "base64").toString("hex");

    expect(normalizePublicKey(hex)).toEqual(publicKey);
    expect(normalizePublicKey("0x" + hex)).toEqual(publicKey);
    expect(normalizePublicKey(publicKey)).toEqual(publicKey);
    expect(mlDsa65.getAddress(hex)).toEqual(address);
  });

  it("derives the address as keccak256 of the raw key, last 20 bytes, checksummed", () => {
    // known-answer vector: key from a fixed seed, address computed independently with ethers
    const fixed = ml_dsa65.keygen(new Uint8Array(32).fill(7)).publicKey;
    const fixedBase64 = Buffer.from(fixed).toString("base64");

    expect(mlDsa65.getAddress(fixedBase64)).toEqual("179BA192743fA6b40eB9052FCe6038472d762282");
  });
});

describe("signing DTOs", () => {
  it("signs with signerAddress and verifies with the public key", () => {
    const dto = unsignedDto(address).signed(privateKey);

    expect(dto.isSignatureValid(publicKey)).toBe(true);
    expect(signatures.isValidSignature(dto.signature as string, dto, publicKey)).toBe(true);
  });

  it("rejects a tampered payload", () => {
    const dto = unsignedDto(address).signed(privateKey);
    dto.amount = "1000";

    expect(dto.isSignatureValid(publicKey)).toBe(false);
  });

  it("rejects a different signing domain", () => {
    const dto = unsignedDto(address).signed(privateKey);
    dto.domainName = "GalaChain";

    expect(dto.isSignatureValid(publicKey)).toBe(false);
  });

  it("rejects a different signerAddress, which is part of the payload", () => {
    const dto = unsignedDto(address).signed(privateKey);
    dto.signerAddress = "client|someone-else" as TestDto["signerAddress"];

    expect(dto.isSignatureValid(publicKey)).toBe(false);
  });

  it("uses the signing domain as the FIPS 204 context", () => {
    // Given
    const dto = unsignedDto(address);
    const message = new Uint8Array(getPayloadToSign(dto));
    const sk = new Uint8Array(Buffer.from(privateKey, "base64"));
    const sign = (context?: string) =>
      Buffer.from(
        ml_dsa65.sign(message, sk, context ? { context: new Uint8Array(Buffer.from(context)) } : undefined)
      ).toString("base64");

    // When & Then
    expect(mlDsa65.isValid(sign("GalaChainDev"), dto, publicKey)).toBe(true);
    expect(mlDsa65.isValid(sign("GalaChain"), dto, publicKey)).toBe(false);
    expect(mlDsa65.isValid(sign(), dto, publicKey)).toBe(false);
  });

  it("requires domainName to sign and to verify", () => {
    // Given
    const signed = unsignedDto(address).signed(privateKey);
    const noDomain = instanceToInstance(signed);
    delete noDomain.domainName;

    // When & Then
    expect(() => mlDsa65.getSignature(noDomain, privateKey)).toThrow("requires domainName");
    expect(mlDsa65.isValid(signed.signature!, noDomain, publicKey)).toBe(false);
  });

  it("rejects a signature by a different ML-DSA-65 key", () => {
    const other = mlDsa65.genKeyPair();
    const dto = unsignedDto(address).signed(other.privateKey);

    expect(dto.isSignatureValid(publicKey)).toBe(false);
  });

  it("requires signerAddress, and refuses DER", () => {
    const noSigner = unsignedDto(address);
    delete noSigner.signerAddress;

    expect(() => noSigner.signed(privateKey)).toThrow("require signerAddress");
    expect(() => unsignedDto(address).signed(privateKey, true)).toThrow("cannot sign with DER");
  });

  it("adds multisig votes, one per key", () => {
    // Given
    const other = mlDsa65.genKeyPair();
    const dto = unsignedDto("client|multisig");
    dto.dtoOperation = "test-operation";
    dto.dtoExpiresAt = Date.now() + 60_000;

    // When
    const signed = dto.signed(privateKey).signed(other.privateKey);

    // Then
    expect(signed.signature).toBeUndefined();
    expect(signed.multisig).toHaveLength(2);
    expect(mlDsa65.isValid(signed.multisig![0], signed, publicKey)).toBe(true);
    expect(mlDsa65.isValid(signed.multisig![1], signed, other.publicKey)).toBe(true);
  });
});

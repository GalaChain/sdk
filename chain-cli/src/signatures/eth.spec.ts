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
import signatures from "./eth";

describe("private key", () => {
  const privateKey = "3b19099e96dccf44e1dfc13c89c7e490d902a96b0791faf185e194ae0e71786d";

  it("should normalize private key", () => {
    // When
    const normalized = signatures.normalizePrivateKey(privateKey);

    // Then
    expect(normalized.toString("hex")).toEqual(privateKey);
  });

  it("should accept a base64 private key beginning with the letters 0x", () => {
    // Given
    const hexKey = "d316b58596cb29ff3adf3e181c4f648f6853bb3e00bdd3a0a7cae3c3310b2c32";
    const base64Key = Buffer.from(hexKey, "hex").toString("base64");

    // When
    const normalized = signatures.normalizePrivateKey(base64Key);

    // Then
    expect(base64Key.startsWith("0x")).toBe(true);
    expect(normalized.toString("hex")).toEqual(hexKey);
  });

  // leading zero bytes so that stripping 0-3 leading characters still yields the same key once padded
  const fullHexKey = "0001e2d3c4b5a69788796a5b4c3d2e1f00112233445566778899aabbccddeeff";

  it.each([
    ["64", fullHexKey],
    ["63", fullHexKey.slice(1)],
    ["62", fullHexKey.slice(2)],
    ["61", fullHexKey.slice(3)]
  ])("should normalize a %s-digit hex private key to the same 32-byte key", (_, key) => {
    // When
    const normalized = signatures.normalizePrivateKey(key);

    // Then
    expect(normalized.length).toEqual(32);
    expect(normalized.toString("hex")).toEqual(fullHexKey);
  });

  it("should reject a hex private key shorter than 61 digits", () => {
    // Given
    const tooShort = fullHexKey.slice(4);

    // When & Then
    expect(() => signatures.normalizePrivateKey(tooShort)).toThrow("Cannot normalize secp256k1 private key");
  });

  it("should reject a hex private key longer than 64 digits", () => {
    // Given
    const tooLong = `0${fullHexKey}`;

    // When & Then
    expect(() => signatures.normalizePrivateKey(tooLong)).toThrow("Cannot normalize secp256k1 private key");
  });
});

describe("signature", () => {
  it("should parse short DER signatures recognized by structure", () => {
    // Given
    // A DER signature with a 31-byte r and a 30-byte s, i.e. 134 hex characters -
    // a valid length outside the previously recognized hex length list.
    const shortDerHex =
      "3041021f30ef238065ff606bcb59ce9b40923bb1f86777056eabbf77ecbefd101d207f" +
      "021e14d3aed3bf7e07cb3bf2ef2c06cfde6db461eea8f58827df5b0fa4185d65";

    // When
    const fromHex = signatures.parseSecp256k1Signature(shortDerHex);
    const fromBase64 = signatures.parseSecp256k1Signature(Buffer.from(shortDerHex, "hex").toString("base64"));

    // Then
    expect(fromHex.r.toString("hex")).toEqual(
      "30ef238065ff606bcb59ce9b40923bb1f86777056eabbf77ecbefd101d207f"
    );
    expect(fromHex.s.toString("hex")).toEqual("14d3aed3bf7e07cb3bf2ef2c06cfde6db461eea8f58827df5b0fa4185d65");
    expect(fromHex.recoveryParam).toBeUndefined();
    expect(fromBase64).toEqual(fromHex);
  });

  it("should parse a recoverable signature whose body begins with DER-like bytes", () => {
    // Given
    // A raw 65-byte recoverable signature whose r starts 0x30 0x3f 0x02, matching
    // the DER SEQUENCE tag, a length equal to the remaining bytes, and the INTEGER
    // tag. Structure-based detection must not route it to the DER parser.
    const rawSigHex = "303f02" + "00".repeat(29) + "00".repeat(31) + "01" + "1b";

    // When
    const fromHex = signatures.parseSecp256k1Signature(rawSigHex);
    const fromBase64 = signatures.parseSecp256k1Signature(Buffer.from(rawSigHex, "hex").toString("base64"));

    // Then
    expect(fromHex.r.toString("hex")).toEqual("303f02" + "00".repeat(29));
    expect(fromHex.s.toString("hex")).toEqual("1");
    expect(fromHex.recoveryParam).toBe(0);
    expect(fromBase64).toEqual(fromHex);
  });

  describe("chain id prefix", () => {
    const keys = signatures.genKeyPair();
    const body = signatures.getSignature({ value: "x" }, signatures.normalizePrivateKey(keys.privateKey));

    it("should read a decimal chain id prefix", () => {
      // When
      const parsed = signatures.parseSecp256k1Signature(`1:${body}`);

      // Then
      expect(parsed.chainId).toBe(1);
    });

    it("should reject a trailing colon component", () => {
      // When & Then
      expect(() => signatures.parseSecp256k1Signature(`1:${body}:extra`)).toThrow();
    });

    it("should reject a chain id prefix that is not purely decimal", () => {
      // When & Then
      expect(() => signatures.parseSecp256k1Signature(`1x:${body}`)).toThrow("Invalid chain id");
    });
  });
});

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
import BN from "bn.js";
import { keccak256 } from "js-sha3";
import * as secp256k1 from "secp256k1";

import signatures, {
  InvalidSignatureFormatError,
  flipSignatureParity,
  normalizeSecp256k1Signature
} from "./eth";
import { getPayloadToSign } from "./getPayloadToSign";

function recoverPublicKeyTestFunction(signature: string, obj: object, prefix = ""): string {
  const signatureObj = normalizeSecp256k1Signature(signature);
  const recoveryParam = signatureObj.recoveryParam;
  if (recoveryParam === undefined) {
    const message = "Signature must contain recovery part (typically 1b or 1c as the last two characters)";
    throw new InvalidSignatureFormatError(message, { signature });
  }

  const data = Buffer.concat([Buffer.from(prefix), Buffer.from(getPayloadToSign(obj))]);
  const dataHash = new Uint8Array(keccak256.digest(new Uint8Array(data)));

  // Convert signature to 64-byte format for recovery
  const signatureBuffer = new Uint8Array(64);
  signatureBuffer.set(signatureObj.r.toArray("be", 32), 0);
  signatureBuffer.set(signatureObj.s.toArray("be", 32), 32);

  const publicKey = secp256k1.ecdsaRecover(signatureBuffer, recoveryParam, dataHash, false);
  return Buffer.from(publicKey).toString("hex");
}

describe("ethAddress", () => {
  it("should calculate eth address from public key", () => {
    // Given
    const key =
      "04a6eea22483bc0c512f3d3ce3ed9448aeba66ea353f0a832e3dd5d17fac38ee8149ae6e13ef5b2e37b1ed5fd23f7b23e07ecad9b70f9f01a0d852f702ff6f668a";
    const expectedAddr = "Af76AE5df7E92903043Aac92c8Af43C9806c44f2";

    // When
    const addr = signatures.getEthAddress(key);

    // Then
    expect(addr).toEqual(expectedAddr);
  });
});

describe("private key", () => {
  const invalidPrivateKey = "xxx9099e\\dccf44e1dfc13c89xxx490d902a9xXx791faf185e19XXX0e71786d";
  const privateKey = "3b19099e96dccf44e1dfc13c89c7e490d902a96b0791faf185e194ae0e71786d";

  it("should throw an error for invalid private key", () => {
    expect(() => signatures.normalizePrivateKey(invalidPrivateKey)).toThrow(/Invalid private key/);
    try {
      signatures.normalizePrivateKey(invalidPrivateKey);
    } catch (e) {
      expect((e as Error).message).not.toContain(invalidPrivateKey);
    }
  });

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
});

describe("public key", () => {
  // https://privatekeys.pw/key/313871326028141e0bdeef59fe32a6fc51bce449e44907c191558cb6fdca1341#public
  const nonCompact =
    "04651b1e822f794444fbc96424da6b3536e725c92dbe0047f357cec15fbe5ff148ef0d0d37affaf4ee1d6d0da680bdbd177240913353c6792a60be6ddfb1ce25fb";
  const invalidNonCompact =
    "04651b1e822f794444xxx96424da6b3536e725c92dbe00xxx357cec15fbe5ff148ef0d0d37affaf4ee1d6d0xxx80bdbd177240913353c6792a60be6ddfb1ce25fb";
  const compact = "03651b1e822f794444fbc96424da6b3536e725c92dbe0047f357cec15fbe5ff148";
  const normalized = "A2UbHoIveURE+8lkJNprNTbnJcktvgBH81fOwV++X/FI";

  it("should throw an error for invalid public key", () => {
    expect(() => signatures.normalizePublicKey(invalidNonCompact)).toThrow(/Invalid public key/);
  });

  // Legacy - on prod we keep all public keys as compact base64
  it("should normalize public key", () => {
    // When
    const normalizedKey = signatures.normalizePublicKey(nonCompact).toString("base64");

    // Then
    expect(normalizedKey).toEqual(normalized);
  });

  it("should get public key from hex compact", () => {
    // When
    const normalizedKey = signatures.getCompactBase64PublicKey(compact);

    // Then
    expect(normalizedKey).toEqual(normalized);
  });

  it("should get public key from base64 compact", () => {
    // When
    const normalizedKey = signatures.getCompactBase64PublicKey(normalized);

    // Then
    expect(normalizedKey).toEqual(normalized);
  });

  it("should tolerate private key beginning with 0x", () => {
    const keyWithPrefix = "0x0000000000000000000000000000000000000000000000000000000000000001";
    const ketWithoutPrefix = keyWithPrefix.slice(2);

    const publicKeyWithPrefix = signatures.getPublicKey(keyWithPrefix);
    const publicKeyWithoutPrefix = signatures.getPublicKey(ketWithoutPrefix);

    expect(publicKeyWithPrefix).toEqual(publicKeyWithoutPrefix);
  });

  it("derives a public key from base64 and shortened hex", () => {
    const privateKey = "0000000000000000000000000000000000000000000000000000000000000001";
    const fromHex = signatures.getPublicKey(privateKey);
    const fromBase64 = signatures.getPublicKey(Buffer.from(privateKey, "hex").toString("base64"));
    const fromShortHex = signatures.getPublicKey(privateKey.slice(1));

    expect(fromBase64).toEqual(fromHex);
    expect(fromShortHex).toEqual(fromHex);
  });
});

describe("signatures", () => {
  // see: https://privatekeys.pw/key/3b19099e96dccf44e1dfc13c89c7e490d902a96b0791faf185e194ae0e71786d
  const privateKey = "3b19099e96dccf44e1dfc13c89c7e490d902a96b0791faf185e194ae0e71786d";
  const publicKey =
    "04fa7d9e30902207fd821a1518ce777e1935a45e52180d6a6339f37c3e3f759d1a64e33ed1e334070d37731f6ce3f4a5daa6ee4c9884f21860601fed892d40b2a9";
  const publicKeyCompact = "03fa7d9e30902207fd821a1518ce777e1935a45e52180d6a6339f37c3e3f759d1a";
  const ethAddress = "28C6eB52a018CD3fc34dfbcBFF06Af1f9952Ab6E";

  const payload = { c: 8, b: [{ z: 6, y: 5, x: 4 }, 7], a: 3 };
  const keccak = "79dd0efca18dd25aecc5aa5b5c6e89c1ea0ba96a04280cb7cb9a617e771d702b";

  const signature =
    "b7244d62671319583ea8f30c8ef3b343cf28e7b7bd56e32b21a5920752dc95b94a9d202b2919581bcf776f0637462cb67170828ddbcc1ea63505f6a211f9ac5b1b";
  const derSignature =
    "3045022100b7244d62671319583ea8f30c8ef3b343cf28e7b7bd56e32b21a5920752dc95b902204a9d202b2919581bcf776f0637462cb67170828ddbcc1ea63505f6a211f9ac5b";

  it("should explain the origin of pre-defined constants", () => {
    // Generate public key from private key using secp256k1-node
    const privateKeyBuffer = Buffer.from(privateKey, "hex");
    const publicKeyUncompressed = secp256k1.publicKeyCreate(privateKeyBuffer, false);
    const publicKeyCompressed = secp256k1.publicKeyCreate(privateKeyBuffer, true);

    expect(Buffer.from(publicKeyUncompressed).toString("hex")).toEqual(publicKey);
    expect(Buffer.from(publicKeyCompressed).toString("hex")).toEqual(publicKeyCompact);

    const pkKeccak = signatures.calculateKeccak256(Buffer.from(publicKey.slice(2), "hex"));
    expect(pkKeccak.toString("hex")).toEqual(
      "908004370d2800147b38cf7628c6eb52a018cd3fc34dfbcbff06af1f9952ab6e"
    );
    expect(pkKeccak.slice(-20).toString("hex")).toEqual(ethAddress.toLowerCase());

    const payloadBuffer = Buffer.from(getPayloadToSign(payload));
    expect(signatures.calculateKeccak256(payloadBuffer).toString("hex")).toEqual(keccak);
  });

  it("should get signature", async () => {
    // Given
    const privateKeyBuffer = Buffer.from(privateKey, "hex");

    // When
    const actualSignature = signatures.getSignature(payload, privateKeyBuffer);

    // Then
    expect(actualSignature).toEqual(signature);
  });

  it("should get DER signature", async () => {
    // Given
    const privateKeyBuffer = Buffer.from(privateKey, "hex");

    // When
    const actualSignature = signatures.getDERSignature(payload, privateKeyBuffer);

    // Then
    expect(actualSignature).toEqual(derSignature);
  });

  it("should parse signature", async () => {
    // When
    const parsed = signatures.parseSecp256k1Signature(signature);

    // Then
    expect(parsed).toEqual({
      r: new BN("b7244d62671319583ea8f30c8ef3b343cf28e7b7bd56e32b21a5920752dc95b9", "hex"),
      s: new BN("4a9d202b2919581bcf776f0637462cb67170828ddbcc1ea63505f6a211f9ac5b", "hex"),
      recoveryParam: 0
    });
  });

  it("should parse DER signature", async () => {
    // When
    const parsed = signatures.parseSecp256k1Signature(derSignature);

    // Then
    expect(parsed).toEqual({
      r: new BN("b7244d62671319583ea8f30c8ef3b343cf28e7b7bd56e32b21a5920752dc95b9", "hex"),
      s: new BN("4a9d202b2919581bcf776f0637462cb67170828ddbcc1ea63505f6a211f9ac5b", "hex"),
      recoveryParam: undefined
    });
  });

  it("should parse uppercase signature", async () => {
    // When
    const parsed = signatures.parseSecp256k1Signature(signature.toUpperCase());

    // Then
    expect(parsed).toEqual({
      r: new BN("b7244d62671319583ea8f30c8ef3b343cf28e7b7bd56e32b21a5920752dc95b9", "hex"),
      s: new BN("4a9d202b2919581bcf776f0637462cb67170828ddbcc1ea63505f6a211f9ac5b", "hex"),
      recoveryParam: 0
    });
  });

  it("should parse uppercase DER signature", async () => {
    // When
    const parsed = signatures.parseSecp256k1Signature(derSignature.toUpperCase());

    // Then
    expect(parsed).toEqual({
      r: new BN("b7244d62671319583ea8f30c8ef3b343cf28e7b7bd56e32b21a5920752dc95b9", "hex"),
      s: new BN("4a9d202b2919581bcf776f0637462cb67170828ddbcc1ea63505f6a211f9ac5b", "hex"),
      recoveryParam: undefined
    });
  });

  it("should verify signature", async () => {
    // When
    const actual = signatures.isValid(signature, payload, publicKey);

    // Then
    expect(actual).toEqual(true);
  });

  it("should fail to verify signature (invalid payload)", async () => {
    // Given
    const invalidPayload = { ...payload, c: 9 };

    // When
    const actual = signatures.isValid(signature, invalidPayload, publicKey);

    // Then
    expect(actual).toEqual(false);
  });

  it("should fail to verify signature (invalid signature)", async () => {
    // Given
    const invalidSignature = "aa" + signature.substring(2, signature.length);

    // When
    const actual = signatures.isValid(invalidSignature, payload, publicKey);

    // Then
    expect(actual).toEqual(false);
  });

  it("should fail to verify signature (invalid public key)", async () => {
    // Given
    const invalidPublicKey = publicKey.substring(0, publicKey.length - 2) + "00";

    // When
    const actual = signatures.isValid(signature, payload, invalidPublicKey);

    // Then
    expect(actual).toEqual(false);
  });

  it("should verify signature with compact public key", async () => {
    // When
    const actual = signatures.isValid(signature, payload, publicKeyCompact);

    // Then
    expect(actual).toEqual(true);
  });

  it("should verify DER signature", async () => {
    // When
    const actual = signatures.isValid(derSignature, payload, publicKey);

    // Then
    expect(actual).toEqual(true);
  });

  it("should recover public key from signature", async () => {
    // When
    const actual = signatures.recoverPublicKey(signature, payload);

    // Then
    expect(actual).toEqual(publicKey);
  });

  it("should fail to recover public key from DER signature", async () => {
    // When
    const actual = new Promise((res) => res(signatures.recoverPublicKey(derSignature, payload)));

    // Then
    await expect(actual).rejects.toThrowError(/Signature must contain recovery part/);
  });

  it("Test multiple formats for each der signature length", async () => {
    // when
    const derSignatures = [
      // der138Signature
      "3043022030ef238065ff606bcb59ce9b40923bb1f86777056eabbf77ecbefd101d207fbd021f14d3aed3bf7e07cb3bf2ef2c06cfde6db461eea8f58827df5b0fa4185d6535",
      // der140signature
      "304402205139bc0c17ffef0056b4f22c4f0feb577e02d484d03087d5daba8551d30c99d702207700e118778e264c975731606bc9aecd440ae8e0a4a7b1b3bd51820e8cc0da29",
      // der142Signature
      "3045022100b7244d62671319583ea8f30c8ef3b343cf28e7b7bd56e32b21a5920752dc95b902204a9d202b2919581bcf776f0637462cb67170828ddbcc1ea63505f6a211f9ac5b",
      // der144Signature
      "3045022100f6d3aefb132b74e879a937dc6a28003d6c2acee6e27291bfb24834aa2cd2a610022003a06b8f150ab71b3e19621114f98416417bea4fbc5b3b4a30b610fea9f281e1"
    ];

    const testMultipleFormats = (dersignature: string) => {
      // normalize der signature to generate standard format
      const normalizedSig = signatures.parseSecp256k1Signature(dersignature);
      delete normalizedSig.recoveryParam;
      const { r, s } = normalizedSig;
      const standardHex = r.toString("hex", 32) + s.toString("hex", 32) + "1c";

      const sigDict = {
        // der format
        dersignature,
        base64Der: Buffer.from(dersignature, "hex").toString("base64"),
        prefixDer: `0x${dersignature}`,
        // standard format
        standardHex,
        base64StandardHex: Buffer.from(standardHex, "hex").toString("base64"),
        prefixHex: `0x${standardHex}`
      };

      for (const [, value] of Object.entries(sigDict)) {
        const derivedSig = signatures.parseSecp256k1Signature(value);
        delete derivedSig.recoveryParam;
        expect(derivedSig).toEqual(normalizedSig);
      }
    };

    for (const val of derSignatures) {
      testMultipleFormats(val);
    }

    // test old failure case:
    const shortSig = signatures.parseSecp256k1Signature(
      "MEMCIDDvI4Bl/2Bry1nOm0CSO7H4Z3cFbqu/d+y+/RAdIH+9Ah8U067Tv34Hyzvy7ywGz95ttGHuqPWIJ99bD6QYXWU1"
    );

    expect(shortSig).toEqual({
      r: new BN("30ef238065ff606bcb59ce9b40923bb1f86777056eabbf77ecbefd101d207fbd", "hex"),
      recoveryParam: undefined,
      s: new BN("14d3aed3bf7e07cb3bf2ef2c06cfde6db461eea8f58827df5b0fa4185d6535", "hex")
    });

    // test 136 length der case:
    const weirdDer = signatures.parseSecp256k1Signature(
      "3042021e638cd4b430a0e3e343e30601284eaea6d929e9c660c8e11ad3fe68fe95b102207f4e7c048a36564e60e56f093e0f7353de9a6f902afa10870f77a2fb4ce0efab"
    );

    expect(weirdDer).toEqual({
      r: new BN("638cd4b430a0e3e343e30601284eaea6d929e9c660c8e11ad3fe68fe95b1", "hex"),
      recoveryParam: undefined,
      s: new BN("7f4e7c048a36564e60e56f093e0f7353de9a6f902afa10870f77a2fb4ce0efab", "hex")
    });
  });

  it("should parse short DER signatures recognized by structure", async () => {
    // Given
    // A DER signature with a 31-byte r and a 30-byte s, i.e. 134 hex characters -
    // a valid length outside the previously recognized hex length list.
    const shortDerHex =
      "3041021f30ef238065ff606bcb59ce9b40923bb1f86777056eabbf77ecbefd101d207f" +
      "021e14d3aed3bf7e07cb3bf2ef2c06cfde6db461eea8f58827df5b0fa4185d65";
    const expected = {
      r: new BN("30ef238065ff606bcb59ce9b40923bb1f86777056eabbf77ecbefd101d207f", "hex"),
      s: new BN("14d3aed3bf7e07cb3bf2ef2c06cfde6db461eea8f58827df5b0fa4185d65", "hex"),
      recoveryParam: undefined
    };

    // When
    const fromHex = signatures.parseSecp256k1Signature(shortDerHex);
    const fromPrefixedHex = signatures.parseSecp256k1Signature(`0x${shortDerHex}`);
    const fromBase64 = signatures.parseSecp256k1Signature(Buffer.from(shortDerHex, "hex").toString("base64"));

    // Then
    expect(fromHex).toEqual(expected);
    expect(fromPrefixedHex).toEqual(expected);
    expect(fromBase64).toEqual(expected);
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
    expect(fromHex.r.eq(new BN("303f02" + "00".repeat(29), "hex"))).toBe(true);
    expect(fromHex.s.eq(new BN(1))).toBe(true);
    expect(fromHex.recoveryParam).toBe(0);
    expect(fromBase64).toEqual(fromHex);
  });

  it("test metamask signatures vs galachain signatures", async () => {
    // Given
    // Note: uniqueKey will be different for each payload
    const metamask =
      "5078520b05186d8babacee43d061f14b3575ad2999e561772b57032aa019bc2a7b01eb5ec412c9330d343025697e9449a0766995e3646941948e4acf0d0dff501c";
    const metamaskPayload = {
      prefix: "\u0019Ethereum Signed Message:\n214", // note it's the value that was signed by metamask
      quantity: "1",
      to: "client|63580d94c574ad78b121c267",
      tokenInstance: {
        additionalKey: "none",
        category: "Unit",
        collection: "GALA",
        instance: "0",
        type: "none"
      },
      uniqueKey: "26d4122e-34c8-4639-baa6-4382b398e68e"
    };

    const galachain =
      "4ae122398fb2e69f95d7322043d72d18fce83a0a034c8faa5643d673693ae0c259334fb6020072dddffea0df9ca0934631b016d8bc84f1dd0deca7abe7bde44f1b";
    const galachainPayload = {
      quantity: "1",
      to: "client|63580d94c574ad78b121c267",
      tokenInstance: {
        additionalKey: "none",
        category: "Unit",
        collection: "GALA",
        instance: "0",
        type: "none"
      },
      uniqueKey: "8ad19f56-453a-40c8-aee5-11c0f753c7d8"
    };

    // When
    const metamaskPubKey = signatures.recoverPublicKey(metamask, metamaskPayload);
    const galachainPubKey = signatures.recoverPublicKey(galachain, galachainPayload);

    // Then
    expect(metamaskPubKey).toEqual(galachainPubKey);
  });

  it("flipped signature should recover to same public key", async () => {
    // Given
    const originalSig =
      "N9aRUvGUedrnOrZch0o0bHUyHHXIUDvV6xOhKsja7j63/eyWDoilWW35iTXFXFQ8uSP3mejoRS4NkVVcd13xchs=";
    const payload = {
      firstName: "Tom",
      id: "1",
      lastName: "Cruise",
      photo: "https://jsonformatter.org/img/tom-cruise.jpg"
    };
    const originalPubKey = recoverPublicKeyTestFunction(originalSig, payload);

    // When
    const flippedSigObj = flipSignatureParity(normalizeSecp256k1Signature(originalSig));

    // Then
    const flippedSig =
      flippedSigObj.r.toString("hex", 32) +
      flippedSigObj.s.toString("hex", 32) +
      new BN(flippedSigObj.recoveryParam === 1 ? 28 : 27).toString("hex", 1);

    const newPubKey = recoverPublicKeyTestFunction(flippedSig, payload);

    expect(originalPubKey).toEqual(newPubKey);
  });
});

describe("eth addr validation", () => {
  it("should validate lowercased eth address", () => {
    const valid = "a8c6eb52a018cd3fc34dfbcbff06af1f9952ab6e";
    expect(signatures.isLowercasedEthAddress(`0x${valid}`)).toEqual(true);
    expect(signatures.isLowercasedEthAddress(valid)).toEqual(true);

    // some characters are uppercased
    const upp = "A" + valid.slice(1);
    expect(signatures.isLowercasedEthAddress(`0x${upp}`)).toEqual(false);
    expect(signatures.isLowercasedEthAddress(upp)).toEqual(false);

    // too short
    const short = valid.slice(1);
    expect(signatures.isLowercasedEthAddress(`0x${short}`)).toEqual(false);
    expect(signatures.isLowercasedEthAddress(short)).toEqual(false);

    // too long
    const long = valid + "2";
    expect(signatures.isLowercasedEthAddress(`0x${long}`)).toEqual(false);
    expect(signatures.isLowercasedEthAddress(long)).toEqual(false);

    // invalid characters
    const invalid = valid.replace("a", "g");
    expect(signatures.isLowercasedEthAddress(`0x${invalid}`)).toEqual(false);
    expect(signatures.isLowercasedEthAddress(invalid)).toEqual(false);

    // wrong prefix
    expect(signatures.isLowercasedEthAddress(`1x${valid}`)).toEqual(false);
  });

  it("should validate checksumed eth address", () => {
    const valid = "999999cf1046e68e36E1aA2E0E07105eDDD1f08E";
    expect(signatures.isChecksumedEthAddress(`0x${valid}`)).toEqual(true);
    expect(signatures.isChecksumedEthAddress(valid)).toEqual(true);

    // wrong checksum (last character lower-cased)
    const wrongCh = valid.slice(0, -1) + valid.slice(-1).toLowerCase();
    expect(signatures.isChecksumedEthAddress(`0x${wrongCh}`)).toEqual(false);
    expect(signatures.isChecksumedEthAddress(wrongCh)).toEqual(false);

    // no checksum (all lowercased)
    const lower = valid.toLowerCase();
    expect(signatures.isChecksumedEthAddress(`0x${lower}`)).toEqual(false);
    expect(signatures.isChecksumedEthAddress(lower)).toEqual(false);

    // too short
    const short = valid.slice(1);
    expect(signatures.isChecksumedEthAddress(`0x${short}`)).toEqual(false);
    expect(signatures.isChecksumedEthAddress(short)).toEqual(false);

    // too long
    const long = valid + "2";
    expect(signatures.isChecksumedEthAddress(`0x${long}`)).toEqual(false);
    expect(signatures.isChecksumedEthAddress(long)).toEqual(false);

    // invalid characters
    const invalid = valid.replace("9", "g");
    expect(signatures.isChecksumedEthAddress(`0x${invalid}`)).toEqual(false);
    expect(signatures.isChecksumedEthAddress(invalid)).toEqual(false);

    // wrong prefix
    expect(signatures.isChecksumedEthAddress(`1x${valid}`)).toEqual(false);
  });
});

describe("EIP-712", () => {
  const sampleDto = () => ({
    prefix: "\u0019Ethereum Signed Message:\n367",
    tokenInstance: {
      collection: "GALA",
      category: "Unit",
      type: "none",
      additionalKey: "none",
      instance: "0"
    },
    quantities: [
      {
        user: "eth|C79A9370e09899BDdc1095eFDb011918AEb559c2",
        quantity: "Infinity"
      }
    ],
    allowanceType: 6,
    uses: "9007199254740991",
    types: {
      GrantAllowance: [
        {
          name: "allowanceType",
          type: "uint256"
        },
        {
          name: "quantities",
          type: "quantities[]"
        },
        {
          name: "tokenInstance",
          type: "tokenInstance"
        },
        {
          name: "uses",
          type: "string"
        },
        {
          name: "uniqueKey",
          type: "string"
        }
      ],
      quantities: [
        {
          name: "quantity",
          type: "string"
        },
        {
          name: "user",
          type: "string"
        }
      ],
      tokenInstance: [
        {
          name: "additionalKey",
          type: "string"
        },
        {
          name: "category",
          type: "string"
        },
        {
          name: "collection",
          type: "string"
        },
        {
          name: "type",
          type: "string"
        },
        {
          name: "instance",
          type: "string"
        }
      ]
    },
    domain: {
      name: "GalaChain",
      chainId: undefined as number | undefined
    },
    uniqueKey: "sweepstakes-burn-allowance-0.9039872987694923-1759080110786",
    trace: {
      traceId: "4417579481222335154",
      spanId: "677950533619774931"
    }
  });

  const sampleKeyPair = () => ({
    privateKey: "77da8dc5fab0828f8295ca17f7af062b890cabeea3a5d9b72b1a40673b675a0",
    publicKey:
      "04fc1ac1e4459eecaac724d0cb43da0f1a81736c40c72d218083524e16455b9347eec88514eb48df32f90864198a93f21e89c525d63d3c1f0f0cc056e56a965447",
    ethAddress: "A0a104598fF82f1d7A87c1752d7A19b0c6F83fB9"
  });

  it("should sign and recover public key from EIP-712 signature", () => {
    // Given
    const keyPair = sampleKeyPair();
    const dto = sampleDto();

    const expectedSignature =
      "a38757a2bdd0d31692cdc5413524d5b8a6bb65b2b938ea11bccb043fda6b7aaa7db38c764795acbfe2e7e13bca05a40a4163dcb605e3e18718ae6e2edc932cbe1c";

    // When
    const signature = signatures.getSignature(dto, signatures.normalizePrivateKey(keyPair.privateKey));
    const recoveredPublicKey = signatures.recoverPublicKey(signature, dto);
    const recoveredAddress = signatures.getEthAddress(recoveredPublicKey);

    // Then
    expect([signature, recoveredPublicKey, recoveredAddress]).toEqual([
      expectedSignature,
      keyPair.publicKey,
      keyPair.ethAddress
    ]);
  });

  it("should sign and recover public key from EIP-712 signature with chainId", () => {
    // Given
    const keyPair = sampleKeyPair();
    const privateKey = signatures.normalizePrivateKey(keyPair.privateKey);

    const dto = sampleDto();

    const isValid = (signature: string, dto: object) => signatures.isValid(signature, dto, keyPair.publicKey);
    const recoverPubKey = (signature: string, dto: object) => signatures.recoverPublicKey(signature, dto);
    const dtoWithChainId = (chainId: number | undefined) => ({ ...dto, domain: { ...dto.domain, chainId } });

    // When
    dto.domain.chainId = 1;
    const signature1 = signatures.getSignature(dto, privateKey);

    const dtoNoChainId = JSON.parse(JSON.stringify(dto));
    delete dtoNoChainId.domain.chainId;
    const signatureNoChainId = signatures.getSignature(dtoNoChainId, privateKey);

    dto.domain.chainId = 42;
    const signature42 = signatures.getSignature(dto, privateKey);

    // Then
    expect(signature1).not.toEqual(signatureNoChainId);
    expect(signature1).not.toEqual(signature42);
    expect(signatureNoChainId).not.toEqual(signature42);

    expect(isValid(signature1, dto)).toEqual(false);
    expect(isValid(signature1, dtoWithChainId(1))).toEqual(true);
    expect(isValid(`1:${signature1}`, dto)).toEqual(true);

    expect(isValid(signatureNoChainId, dto)).toEqual(false);
    expect(isValid(signatureNoChainId, dtoNoChainId)).toEqual(true);
    expect(isValid(signatureNoChainId, dtoWithChainId(undefined))).toEqual(true);
    expect(isValid(`:${signatureNoChainId}`, dto)).toEqual(true);

    expect(isValid(signature42, dto)).toEqual(true);
    expect(isValid(`42:${signature42}`, dto)).toEqual(true);

    expect(recoverPubKey(signature1, dto)).not.toEqual(keyPair.publicKey);
    expect(recoverPubKey(signature1, dtoWithChainId(1))).toEqual(keyPair.publicKey);
    expect(recoverPubKey(`1:${signature1}`, dtoWithChainId(1))).toEqual(keyPair.publicKey);

    expect(recoverPubKey(signatureNoChainId, dto)).not.toEqual(keyPair.publicKey);
    expect(recoverPubKey(signatureNoChainId, dtoWithChainId(undefined))).toEqual(keyPair.publicKey);
    expect(recoverPubKey(`:${signatureNoChainId}`, dtoWithChainId(undefined))).toEqual(keyPair.publicKey);

    expect(recoverPubKey(signature42, dtoWithChainId(42))).toEqual(keyPair.publicKey);
    expect(recoverPubKey(`42:${signature42}`, dtoWithChainId(42))).toEqual(keyPair.publicKey);
  });

  it("should verify a prefixed signature with a chainId above the safe-integer range", () => {
    // Given
    const keyPair = sampleKeyPair();
    const privateKey = signatures.normalizePrivateKey(keyPair.privateKey);
    const largeChainId = "9007199254740993"; // Number.MAX_SAFE_INTEGER + 2

    const dto = sampleDto();
    const dtoWithLargeChainId = { ...dto, domain: { ...dto.domain, chainId: largeChainId } };
    const signature = signatures.getSignature(dtoWithLargeChainId, privateKey);

    // When
    const isValid = signatures.isValid(
      `${largeChainId}:${signature}`,
      dtoWithLargeChainId,
      keyPair.publicKey
    );
    const recovered = signatures.recoverPublicKey(`${largeChainId}:${signature}`, dtoWithLargeChainId);

    // Then
    expect(isValid).toEqual(true);
    expect(recovered).toEqual(keyPair.publicKey);
  });

  it("should keep the caller's domain intact when a chainId prefix overrides it", () => {
    // Given
    const keyPair = sampleKeyPair();
    const privateKey = signatures.normalizePrivateKey(keyPair.privateKey);

    const dto = sampleDto();
    dto.domain.chainId = 1;
    const signatureChainId1 = signatures.getSignature(dto, privateKey);

    // the DTO visible to the verifier reports a different chain id than the one signed
    dto.domain.chainId = 42;

    // When
    const isValid = signatures.isValid(`1:${signatureChainId1}`, dto, keyPair.publicKey);
    const recovered = signatures.recoverPublicKey(`1:${signatureChainId1}`, dto);

    // Then
    expect(isValid).toEqual(true);
    expect(recovered).toEqual(keyPair.publicKey);
    // the override is applied to a copy, so the caller's DTO still reports its own domain
    expect(dto.domain.chainId).toEqual(42);
  });

  it("should keep the caller's domain intact when a chainId prefix clears it", () => {
    // Given
    const keyPair = sampleKeyPair();
    const privateKey = signatures.normalizePrivateKey(keyPair.privateKey);

    const dtoNoChainId = sampleDto();
    delete dtoNoChainId.domain.chainId;
    const signatureNoChainId = signatures.getSignature(dtoNoChainId, privateKey);

    const dto = sampleDto();
    dto.domain.chainId = 7;

    // When
    const isValid = signatures.isValid(`:${signatureNoChainId}`, dto, keyPair.publicKey);

    // Then
    expect(isValid).toEqual(true);
    // clearing the chain id for verification does not remove it from the caller's DTO
    expect(dto.domain.chainId).toEqual(7);
  });

  it("should reject a signature with a malformed chainId prefix", () => {
    // Given
    const keyPair = sampleKeyPair();
    const privateKey = signatures.normalizePrivateKey(keyPair.privateKey);
    const signature = signatures.getSignature(sampleDto(), privateKey);

    // When & Then
    expect(() => signatures.parseSecp256k1Signature(`abc:${signature}`)).toThrow();
    expect(() => signatures.parseSecp256k1Signature(`12xyz:${signature}`)).toThrow();
  });

  it("should reject a signature with an over-long chainId prefix", () => {
    // Given
    const keyPair = sampleKeyPair();
    const privateKey = signatures.normalizePrivateKey(keyPair.privateKey);
    const signature = signatures.getSignature(sampleDto(), privateKey);
    const overLongPrefix = "9".repeat(79); // one digit beyond the uint256 bound

    // When & Then
    expect(() => signatures.parseSecp256k1Signature(`${overLongPrefix}:${signature}`)).toThrow(
      InvalidSignatureFormatError
    );
  });

  it("should reject a signature longer than the supported wrapper", () => {
    // Given
    const keyPair = sampleKeyPair();
    const privateKey = signatures.normalizePrivateKey(keyPair.privateKey);
    const signature = signatures.getSignature(sampleDto(), privateKey);
    const oversized = `1:${signature}${"0".repeat(500)}`;

    // When & Then
    expect(() => signatures.parseSecp256k1Signature(oversized)).toThrow(InvalidSignatureFormatError);
  });

  it("should reject a signature body longer than the supported wrapper", () => {
    // Given
    const oversizedBody = "0".repeat(500);

    // When & Then
    expect(() => normalizeSecp256k1Signature(oversizedBody)).toThrow(InvalidSignatureFormatError);
  });

  it("should not carry the whole oversized signature in the error message or payload", () => {
    // Given
    const keyPair = sampleKeyPair();
    const privateKey = signatures.normalizePrivateKey(keyPair.privateKey);
    const signature = signatures.getSignature(sampleDto(), privateKey);
    const oversized = `1:${signature}${"0".repeat(500)}`;

    // When
    let caught: unknown;
    try {
      signatures.parseSecp256k1Signature(oversized);
    } catch (e) {
      caught = e;
    }

    // Then
    const error = caught as InstanceType<typeof InvalidSignatureFormatError>;
    expect(error).toBeInstanceOf(InvalidSignatureFormatError);
    expect(error.message).not.toContain(oversized);
    expect(JSON.stringify(error.payload)).not.toContain(oversized);
    expect(error.payload?.length).toEqual(oversized.length);
    expect(error.payload?.prefix).toEqual(oversized.slice(0, 16));
  });

  it("should not carry the whole oversized signature body in the error message or payload", () => {
    // Given
    const oversizedBody = "0".repeat(500);

    // When
    let caught: unknown;
    try {
      normalizeSecp256k1Signature(oversizedBody);
    } catch (e) {
      caught = e;
    }

    // Then
    const error = caught as InstanceType<typeof InvalidSignatureFormatError>;
    expect(error).toBeInstanceOf(InvalidSignatureFormatError);
    expect(error.message).not.toContain(oversizedBody);
    expect(JSON.stringify(error.payload)).not.toContain(oversizedBody);
    expect(error.payload?.length).toEqual(oversizedBody.length);
    expect(error.payload?.prefix).toEqual(oversizedBody.slice(0, 16));
  });
});

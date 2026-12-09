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
import type { ml_dsa65 as MlDsa65 } from "@noble/post-quantum/ml-dsa.js";
import { keccak256 } from "js-sha3";

import { ValidationFailedError } from "../error";
import eth from "./eth";
import { getPayloadToSign } from "./getPayloadToSign";

/**
 * ML-DSA-65 (NIST FIPS 204, security level 3) signatures.
 *
 * The scheme is detected from the decoded length of keys and signatures, which is
 * fixed by FIPS 204 and never overlaps with secp256k1. Keys and signatures are
 * base64 on output; hex (optionally 0x-prefixed) is also accepted on input.
 *
 * Signing covers the raw `getPayloadToSign` bytes (pure ML-DSA, no pre-hash), with
 * the fixed FIPS 204 context string "GalaChain". Network separation comes from the
 * `domainName` field inside the payload, as for secp256k1.
 */

export const ML_DSA_65_PUBLIC_KEY_BYTES = 1952;
export const ML_DSA_65_SECRET_KEY_BYTES = 4032;
export const ML_DSA_65_SIGNATURE_BYTES = 3309;
export const ML_DSA_65_CONTEXT = "GalaChain";

// Loaded on first use, not at import time: the package is ESM-only, so loading it
// eagerly would break Jest suites of every @gala-chain/api consumer, including
// those that never use ML-DSA.
function mlDsa(): typeof MlDsa65 {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  return require("@noble/post-quantum/ml-dsa.js").ml_dsa65;
}

function context(): Uint8Array {
  return new Uint8Array(Buffer.from(ML_DSA_65_CONTEXT, "utf8"));
}

function decode(input: string, expectedBytes: number): Uint8Array | undefined {
  // Check the length first: the input may be caller-controlled and of any size
  const hexLength = expectedBytes * 2;
  const base64Length = Math.ceil(expectedBytes / 3) * 4;
  if (input.length !== hexLength && input.length !== hexLength + 2 && input.length !== base64Length) {
    return undefined;
  }

  const noPrefix = input.startsWith("0x") ? input.slice(2) : input;

  if (noPrefix.length === expectedBytes * 2 && /^[0-9a-fA-F]+$/.test(noPrefix)) {
    return new Uint8Array(Buffer.from(noPrefix, "hex"));
  }

  if (/^[A-Za-z0-9+/]+={0,2}$/.test(input)) {
    const buffer = Buffer.from(input, "base64");
    if (buffer.length === expectedBytes && buffer.toString("base64") === input) {
      return new Uint8Array(buffer);
    }
  }

  return undefined;
}

function decodeOrThrow(input: string, expectedBytes: number, what: string): Uint8Array {
  const decoded = decode(input, expectedBytes);
  if (decoded === undefined) {
    throw new ValidationFailedError(
      `Invalid ML-DSA-65 ${what}: expected ${expectedBytes} bytes, hex or base64`
    );
  }
  return decoded;
}

function isPublicKey(input: string): boolean {
  return decode(input, ML_DSA_65_PUBLIC_KEY_BYTES) !== undefined;
}

function isSecretKey(input: string): boolean {
  return decode(input, ML_DSA_65_SECRET_KEY_BYTES) !== undefined;
}

function isSignature(input: string): boolean {
  return decode(input, ML_DSA_65_SIGNATURE_BYTES) !== undefined;
}

function genKeyPair(): { privateKey: string; publicKey: string } {
  const { secretKey, publicKey } = mlDsa().keygen();
  return {
    privateKey: Buffer.from(secretKey).toString("base64"),
    publicKey: Buffer.from(publicKey).toString("base64")
  };
}

/** Canonical form of an ML-DSA-65 public key: base64 of the raw 1952 bytes. */
function normalizePublicKey(publicKey: string): string {
  return Buffer.from(decodeOrThrow(publicKey, ML_DSA_65_PUBLIC_KEY_BYTES, "public key")).toString("base64");
}

/**
 * Address of an ML-DSA-65 key: the last 20 bytes of keccak256 over the raw public key,
 * checksummed like an Ethereum address. Same formula as for secp256k1 keys, so the
 * address works as a user profile index and as a UserRef. It is only an index:
 * authentication always verifies against the full key stored for the user.
 */
function getAddress(publicKey: string): string {
  const raw = decodeOrThrow(publicKey, ML_DSA_65_PUBLIC_KEY_BYTES, "public key");
  const addressLowerCased = Buffer.from(keccak256.digest(raw).slice(-20)).toString("hex");
  return eth.normalizeEthAddress(addressLowerCased);
}

function getSignature(obj: object, secretKey: string): string {
  const sk = decodeOrThrow(secretKey, ML_DSA_65_SECRET_KEY_BYTES, "secret key");
  const message = new Uint8Array(getPayloadToSign(obj));
  const signature = mlDsa().sign(message, sk, { context: context() });
  return Buffer.from(signature).toString("base64");
}

function isValid(signature: string, obj: object | string, publicKey: string): boolean {
  try {
    const sig = decode(signature, ML_DSA_65_SIGNATURE_BYTES);
    const pk = decode(publicKey, ML_DSA_65_PUBLIC_KEY_BYTES);
    if (sig === undefined || pk === undefined) {
      return false;
    }
    const message = new Uint8Array(typeof obj === "string" ? Buffer.from(obj) : getPayloadToSign(obj));
    return mlDsa().verify(sig, message, pk, { context: context() });
  } catch (e) {
    return false;
  }
}

export default {
  genKeyPair,
  getAddress,
  getSignature,
  isPublicKey,
  isSecretKey,
  isSignature,
  isValid,
  normalizePublicKey
} as const;

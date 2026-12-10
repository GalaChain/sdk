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
import { instanceToPlain } from "class-transformer";

import { TypedDataEncoder, TypedDataField } from "../../ethers/hash/typed-data";
import serialize from "../serialize";

// Type definitions
type EIP712Domain = Record<string, any>;
type EIP712Types = Record<string, any>;
type EIP712Value = Record<string, any>;

interface EIP712Object {
  domain: EIP712Domain;
  types: EIP712Types;
  value: EIP712Value;
}

// Type guard to check if an object is EIP712Object.
// Require actual objects: optional `domain`/`types` on ChainCallDTO are undefined
// when unset, and `"domain" in plain` would otherwise be true after instanceToPlain.
function isEIP712Object(obj: object): obj is EIP712Object {
  if (!obj || typeof obj !== "object") {
    return false;
  }
  const record = obj as Record<string, unknown>;
  return (
    record.domain !== null &&
    typeof record.domain === "object" &&
    !Array.isArray(record.domain) &&
    record.types !== null &&
    typeof record.types === "object" &&
    !Array.isArray(record.types)
  );
}

/**
 * Guards against EIP-712 unsigned-field injection.
 *
 * The signed payload is `TypedDataEncoder.encode(domain, types, value)`, which hashes
 * ONLY the fields enumerated in `types` — and `types` travels inside the DTO, supplied
 * by the caller. Any DTO field that is not declared in `types[primaryType]` (or the
 * corresponding struct type, recursively) is therefore NOT covered by the signature.
 *
 * That lets a signature produced for one DTO type be replayed against another: e.g. a
 * GalaSwap `Swap`/`AddLiquidity` signature (whose `types` omit `to`/`quantity`/
 * `tokenInstance`) replayed into `TransferToken` with attacker-injected `to`/`quantity`.
 * The recovered signer is unchanged (the victim), so the move is authorized and the
 * victim is drained. This is the mechanism behind the 2026-08-18 mainnet drain.
 *
 * The fix: require the signed `types` to cover EVERY message field of the DTO. If any
 * field is present on the value but not declared in its struct type, refuse to produce
 * the payload — on the signing side (a client cannot omit a field from its own signature)
 * and, critically, on the verifying side (a replayed cross-type signature carries `types`
 * that do not match the DTO it was replayed into, so the injected fields are undeclared
 * and this throws before the signer is trusted).
 */
function assertNoUnsignedFields(
  types: Record<string, Array<TypedDataField>>,
  typeName: string,
  value: unknown,
  ignoredKeys: Set<string>,
  path: string
): void {
  const fields = types[typeName];
  // Atomic type: nothing to enumerate.
  if (!Array.isArray(fields)) {
    return;
  }
  // A declared struct only covers a plain record. A primitive, array or byte value
  // would be hashed through the struct's members instead of its own value.
  if (!isPlainRecord(value)) {
    const where = path ? `"${path.slice(0, -1)}"` : "root";
    throw new Error(
      `EIP-712 payload value at ${where} is declared as struct "${typeName}" and must be an object.`
    );
  }
  const record = value as Record<string, unknown>;
  const declared = new Set(fields.map((f) => f.name));
  for (const key of Object.keys(record)) {
    if (ignoredKeys.has(key)) continue;
    if (!declared.has(key)) {
      throw new Error(
        `EIP-712 payload field "${path}${key}" is not declared in the signed type "${typeName}". ` +
          `Refusing to produce/verify a signature that does not cover every DTO field ` +
          `(prevents unsigned-field injection / cross-type signature replay).`
      );
    }
  }
  // EIP-712 has no absent value, so every declared field must be set. Objects in one array
  // share a struct type and therefore must all set the same fields.
  for (const f of fields) {
    if (!Object.prototype.hasOwnProperty.call(record, f.name) || record[f.name] === undefined) {
      throw new Error(
        `EIP-712 payload field "${path}${f.name}" is declared in the signed type "${typeName}" but ` +
          "not set. Objects in one array must all set the same fields."
      );
    }
  }
  // Recurse into struct-typed fields so nested injection is caught too.
  for (const f of fields) {
    const base = stripArraySuffix(f.type);
    const values = structValues(f.type, record[f.name], `${path}${f.name}`);
    if (!types[base]) {
      for (const item of values) {
        if (item !== null && typeof item === "object" && !(item instanceof Uint8Array)) {
          throw new Error(
            `EIP-712 payload field "${path}${f.name}" is declared as type "${f.type}" and must be a primitive value.`
          );
        }
        assertScalarTypeMatches(base, item, `${path}${f.name}`);
      }
      continue;
    }
    for (const item of values) {
      assertNoUnsignedFields(types, base, item, new Set(), `${path}${f.name}.`);
    }
  }
}

/**
 * Require every scalar value to be declared with the EIP-712 type that matches its JSON
 * type, so the signed commitment binds the exact DTO value with no lossy re-encoding
 * (hex letter case, leading zeros, or integer re-parsing of a textual value):
 *   - a JSON string may only be signed as `string`;
 *   - a JSON boolean may only be signed as `bool`;
 *   - a JSON number may only be signed as a `string` or as an integer type (`uintN`/`intN`)
 *     wide enough to hold it; a fractional number has no integer type (clients sign those
 *     as strings).
 * This rejects, for example, a string declared as `address`, `bytes`, `bytes32` or
 * `uint256`. Non-primitive values (null, undefined, byte arrays) are left to the struct
 * guard above and the encoder.
 */
function assertScalarTypeMatches(declaredType: string, value: unknown, fieldPath: string): void {
  if (typeof value === "string") {
    if (declaredType !== "string") {
      throw new Error(
        `EIP-712 payload field "${fieldPath}" has a string value but is declared as "${declaredType}"; ` +
          `a string must be signed as "string".`
      );
    }
    return;
  }
  if (typeof value === "boolean") {
    if (declaredType !== "bool") {
      throw new Error(
        `EIP-712 payload field "${fieldPath}" has a boolean value but is declared as "${declaredType}"; ` +
          `a boolean must be signed as "bool".`
      );
    }
    return;
  }
  if (typeof value === "number") {
    // A number is signed as a string on the fractional path; otherwise it must fit an
    // integer type wide enough to hold it.
    if (declaredType === "string") {
      return;
    }
    const intType = declaredType.match(/^(u?)int(\d+)$/);
    if (!intType || !Number.isInteger(value)) {
      throw new Error(
        `EIP-712 payload field "${fieldPath}" has a number value but is declared as "${declaredType}"; ` +
          `a number must be signed as an integer type that can hold it, or as "string".`
      );
    }
    const unsigned = intType[1] === "u";
    const width = Number(intType[2]);
    const upper = unsigned ? 2 ** width - 1 : 2 ** (width - 1) - 1;
    const lower = unsigned ? 0 : -(2 ** (width - 1));
    if (value < lower || value > upper) {
      throw new Error(
        `EIP-712 payload field "${fieldPath}" has value ${value}, which does not fit its declared ` +
          `type "${declaredType}".`
      );
    }
  }
}

/** Fields whose signed representation is reused verbatim as a literal replay identifier. */
const replayKeyFields = ["uniqueKey"];

/**
 * The replay cache indexes the literal `uniqueKey` string, so its signed representation
 * must match that literal exactly. A numeric EIP-712 declaration would hash different
 * textual forms of the same number identically (e.g. "5", "05", "0x5"), letting a single
 * signed commitment stand for several distinct replay keys. Require every replay key to be
 * signed as a `string` and to carry a string value, so the signed commitment and the replay
 * cache agree on identifier equality.
 */
function assertReplayKeysSignedAsStrings(
  types: Record<string, Array<TypedDataField>>,
  primaryType: string,
  value: EIP712Object
): void {
  const fields = types[primaryType];
  if (!Array.isArray(fields)) {
    return;
  }
  const record = value as unknown as Record<string, unknown>;
  for (const field of fields) {
    if (!replayKeyFields.includes(field.name)) {
      continue;
    }
    if (field.type !== "string") {
      throw new Error(
        `EIP-712 payload field "${field.name}" must be signed as "string", not "${field.type}", ` +
          `so the signed replay identifier matches its stored literal key.`
      );
    }
    if (record[field.name] !== undefined && typeof record[field.name] !== "string") {
      throw new Error(`EIP-712 payload field "${field.name}" must be a string value.`);
    }
  }
}

function stripArraySuffix(type: string): string {
  let end = type.length;
  while (end >= 2 && type[end - 1] === "]") {
    const close = end - 1;
    let i = close - 1;
    while (i >= 0 && type[i] >= "0" && type[i] <= "9") {
      i--;
    }
    if (i < 0 || type[i] !== "[") break;
    end = i;
  }
  return type.slice(0, end);
}

function arrayDepth(type: string): number {
  const base = stripArraySuffix(type);
  if (base.length === type.length) return 0;
  let depth = 0;
  for (let i = base.length; i < type.length; i++) {
    if (type[i] === "[") depth++;
  }
  return depth;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return (
    value !== null && typeof value === "object" && !Array.isArray(value) && !(value instanceof Uint8Array)
  );
}

function structValues(type: string, value: unknown, path: string): unknown[] {
  const depth = arrayDepth(type);
  if (depth === 0) {
    return [value];
  }
  return flattenArrays(value, depth, path, type);
}

function flattenArrays(value: unknown, depth: number, path: string, type: string): unknown[] {
  if (depth === 0) {
    return [value];
  }
  if (!Array.isArray(value)) {
    throw new Error(`EIP-712 payload field "${path}" is declared as type "${type}" and must be an array.`);
  }
  const leaves: unknown[] = [];
  for (const item of value) {
    for (const leaf of flattenArrays(item, depth - 1, path, type)) {
      leaves.push(leaf);
    }
  }
  return leaves;
}

const proofExcludedKeys = [
  "publicKeySignature",
  "signature",
  "multisig",
  "trace",
  "prefix",
  "domain",
  "types"
];

/**
 * The canonical payload a new-key proof covers. Both the signer
 * (withPublicKeySignedBy) and the chaincode verifier must use this
 * function so that the signed bytes match the verified bytes.
 *
 * The proof is taken before the account's main signature is added, so
 * the proof itself and the main signature's own fields are left out.
 * Class-transformer metadata is applied before stripping so that
 * decorated fields (e.g. BigNumber) serialize the same way on both sides.
 */
export function newKeyProofPayload(dto: object): Record<string, unknown> {
  const plain = instanceToPlain(dto) as Record<string, unknown>;
  for (const key of proofExcludedKeys) {
    delete plain[key];
  }
  return plain;
}

const personalSignExcludedKeys = ["signature", "multisig", "trace", "prefix", "domain", "types"];

/**
 * JSON signed by personal_sign. Domain and types are omitted so typed-data
 * metadata cannot change the message or select EIP-712 verification.
 */
export function personalSignMessage(obj: object): string {
  const plain = { ...(instanceToPlain(obj) as Record<string, unknown>) };
  for (const key of personalSignExcludedKeys) {
    delete plain[key];
  }
  return serialize(plain);
}

function utf8ByteLength(message: string): number {
  if (typeof Buffer !== "undefined") {
    return Buffer.byteLength(message, "utf8");
  }
  return new TextEncoder().encode(message).length;
}

/** Ethereum message prefix for the UTF-8 length of a personal-sign message. */
export function ethereumPersonalSignPrefix(message: string): string {
  return "\u0019Ethereum Signed Message:\n" + utf8ByteLength(message);
}

// The EIP-712 domain chain id is a uint256, so its text form needs at most 78 decimal digits
// or "0x" followed by 64 hex digits (the same bound as the chain-id prefix of a signature).
// Check the length before the encoder parses the value as a BigInt.
const MAX_DOMAIN_CHAIN_ID_DECIMAL_LENGTH = 78;
const MAX_DOMAIN_CHAIN_ID_HEX_LENGTH = 2 + 64;

function assertDomainChainIdBounded(chainId: unknown): void {
  if (typeof chainId !== "string") {
    return;
  }
  const isHex = /^0[xX]/.test(chainId);
  const max = isHex ? MAX_DOMAIN_CHAIN_ID_HEX_LENGTH : MAX_DOMAIN_CHAIN_ID_DECIMAL_LENGTH;
  if (chainId.length > max) {
    throw new Error(
      `EIP-712 domain.chainId is too long: ${chainId.length} characters. ` +
        `Use a chain id of at most ${MAX_DOMAIN_CHAIN_ID_DECIMAL_LENGTH} decimal digits ` +
        `or "0x" followed by at most 64 hex digits.`
    );
  }
}

// `obj` is the plain copy built by `getPayloadToSign`, never the caller's DTO. Applying
// the chain-id override from a signature wrapper here therefore changes only the domain
// used to reconstruct the signed payload; the caller's DTO keeps reporting its original
// `domain.chainId`. The effective domain that is actually verified can differ from the
// DTO's visible domain for this reason. See `parseSecp256k1Signature` for the wrapper
// format and semantics.
function getEIP712PayloadToSign(
  obj: EIP712Object,
  eipOverride: { chainId?: number | string | "delete" }
): string {
  if (eipOverride.chainId === "delete") {
    delete obj.domain.chainId;
  } else if (eipOverride.chainId !== undefined) {
    obj.domain.chainId = eipOverride.chainId;
  }
  assertDomainChainIdBounded(obj.domain.chainId);
  // Enforce full-DTO coverage BEFORE trusting the signature. `domain` and `types` are
  // envelope members of the EIP-712 object, not message fields, so they are exempt.
  const encoder = TypedDataEncoder.from(obj.types);
  // Read the normalized type map once; the coverage traversal reuses it instead of
  // reparsing the schema on every struct and field access.
  const types = encoder.types;
  assertReplayKeysSignedAsStrings(types, encoder.primaryType, obj);
  assertNoUnsignedFields(types, encoder.primaryType, obj, new Set(["domain", "types"]), "");
  return TypedDataEncoder.encodeWith(encoder, obj.domain, obj);
}

export function getPayloadToSign(
  obj: object,
  eipOverride: { chainId?: number | string | "delete" } = {}
): Buffer {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { signature, multisig, trace, prefix, ...plain } = instanceToPlain(obj);

  if (isEIP712Object(plain)) {
    const dataString = getEIP712PayloadToSign(plain, eipOverride);
    return dataString.startsWith("0x") ? Buffer.from(dataString.slice(2), "hex") : Buffer.from(dataString);
  }

  const serialized = personalSignMessage(obj);
  if (typeof prefix === "string" && prefix.startsWith("0x")) {
    const hex = prefix.slice(2);
    if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
      throw new Error("Invalid hexadecimal signing prefix");
    }
    return Buffer.concat([Buffer.from(hex, "hex"), Buffer.from(serialized, "utf8")]);
  }

  return Buffer.from(`${prefix ?? ""}${serialized}`);
}

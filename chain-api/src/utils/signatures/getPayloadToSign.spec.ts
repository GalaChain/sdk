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
import { TypedDataEncoder } from "../../ethers/hash/typed-data";
import {
  ethereumPersonalSignPrefix,
  getPayloadToSign,
  newKeyProofPayload,
  personalSignMessage
} from "./getPayloadToSign";

describe("getPayloadToSign", () => {
  it("should sort keys", () => {
    // Given
    const obj = { c: 8, b: [{ z: 6, y: 5, x: 4 }, 7], a: 3 };

    // When
    const toSign = getPayloadToSign(obj).toString();

    // Then
    expect(toSign).toEqual('{"a":3,"b":[{"x":4,"y":5,"z":6},7],"c":8}');
  });

  it("does not treat unset domain/types as EIP-712", () => {
    const obj = { uniqueKey: "k", quantity: "1", domain: undefined, types: undefined };

    expect(getPayloadToSign(obj).toString()).toEqual('{"quantity":"1","uniqueKey":"k"}');
  });

  it("should ignore 'signature', 'multisig' and 'trace' fields", () => {
    // Given
    const obj = {
      c: 8,
      signature: "to-be-ignored",
      multisig: ["to-be-ignored"],
      trace: 3
    };

    // When
    const toSign = getPayloadToSign(obj).toString();

    // Then
    expect(toSign).toEqual('{"c":8}');
  });

  it("should include 'dtoOperation' field", () => {
    // Given
    const obj = {
      c: 8,
      dtoOperation: "test",
      signature: "to-be-ignored"
    };

    // When
    const toSign = getPayloadToSign(obj).toString();

    // Then
    expect(toSign).toEqual('{"c":8,"dtoOperation":"test"}');
  });

  describe("EIP-712 unsigned-field injection guard", () => {
    const domain = { name: "GalaChain" };

    // A well-formed EIP-712 DTO whose `types` cover every message field.
    const legitTransfer = () => ({
      domain,
      types: {
        TransferToken: [
          { name: "quantity", type: "string" },
          { name: "to", type: "string" },
          { name: "tokenInstance", type: "tokenInstance" },
          { name: "uniqueKey", type: "string" }
        ],
        tokenInstance: [
          { name: "collection", type: "string" },
          { name: "category", type: "string" },
          { name: "type", type: "string" },
          { name: "additionalKey", type: "string" },
          { name: "instance", type: "string" }
        ]
      },
      quantity: "1",
      to: "client|owner",
      tokenInstance: {
        collection: "GALA",
        category: "Unit",
        type: "none",
        additionalKey: "none",
        instance: "0"
      },
      uniqueKey: "legit-1"
    });

    it("produces a payload for a DTO whose types cover every field", () => {
      // Given a legit, fully-declared EIP-712 DTO
      const obj = legitTransfer();

      // When
      const toSign = getPayloadToSign(obj).toString("hex");

      // Then it produces the EIP-712 preimage (0x1901 ‖ domainSeparator ‖ hashStruct
      // = 66 bytes = 132 hex chars), no throw — legit fully-declared DTOs are unaffected.
      expect(toSign).toHaveLength(132);
    });

    it("REJECTS a cross-type replay: a Swap signature's types with injected transfer fields", () => {
      // Given a DTO carrying a GalaSwap `Swap` types block (which does NOT declare
      // `to`/`quantity`/`tokenInstance`) but with attacker-injected transfer fields —
      // the exact shape of the 2026-08-18 drain.
      const obj = {
        domain,
        types: {
          Swap: [
            { name: "token0", type: "string" },
            { name: "token1", type: "string" },
            { name: "amount", type: "string" },
            { name: "uniqueKey", type: "string" }
          ]
        },
        token0: "GALA",
        token1: "GUSDC",
        amount: "1",
        uniqueKey: "harvested-swap-sig",
        // injected, undeclared, attacker-controlled:
        to: "client|attacker",
        quantity: "999999999",
        tokenInstance: {
          collection: "GALA",
          category: "Unit",
          type: "none",
          additionalKey: "none",
          instance: "0"
        }
      };

      // When / Then
      expect(() => getPayloadToSign(obj)).toThrow(/not declared in the signed type "Swap"/);
    });

    it("REJECTS a field injected into a nested struct", () => {
      // Given a legit-looking transfer whose nested tokenInstance carries an undeclared field
      const obj = legitTransfer();
      (obj.tokenInstance as Record<string, unknown>).injected = "attacker";

      // When / Then
      expect(() => getPayloadToSign(obj)).toThrow(/"tokenInstance\.injected" is not declared/);
    });

    it("rejects an undeclared field inside a multidimensional struct array", () => {
      const obj = {
        domain,
        types: {
          Batch: [{ name: "rows", type: "Row[][]" }],
          Row: [{ name: "id", type: "string" }]
        },
        rows: [[{ id: "1", extra: "undeclared" }]]
      };

      expect(() => getPayloadToSign(obj)).toThrow(/"rows\.extra" is not declared/);
    });

    it("rejects an array object that does not set a field declared for the array", () => {
      // Given
      const obj = {
        domain,
        types: {
          Lock: [{ name: "tokenInstances", type: "Item[]" }],
          Item: [
            { name: "quantity", type: "string" },
            { name: "owner", type: "string" }
          ]
        },
        tokenInstances: [{ quantity: "1" }, { quantity: "2", owner: "eth|abc" }]
      };

      // When & Then
      expect(() => getPayloadToSign(obj)).toThrow(
        'EIP-712 payload field "tokenInstances.owner" is declared in the signed type "Item" but not set. ' +
          "Objects in one array must all set the same fields."
      );
    });

    it("produces a payload for a fully declared multidimensional struct array", () => {
      const obj = {
        domain,
        types: {
          Batch: [{ name: "rows", type: "Row[][]" }],
          Row: [{ name: "id", type: "string" }]
        },
        rows: [[{ id: "1" }], [{ id: "2" }]]
      };

      expect(getPayloadToSign(obj).toString("hex")).toHaveLength(132);
    });

    it("rejects an object value for a field declared as bool", () => {
      const obj = {
        domain,
        types: {
          Flag: [
            { name: "enabled", type: "bool" },
            { name: "uniqueKey", type: "string" }
          ]
        },
        enabled: { nested: true },
        uniqueKey: "bool-obj-1"
      };

      expect(() => getPayloadToSign(obj)).toThrow(
        /"enabled" is declared as type "bool" and must be a primitive value/
      );
    });

    it("produces a payload when bool is an actual boolean", () => {
      const obj = {
        domain,
        types: {
          Flag: [
            { name: "enabled", type: "bool" },
            { name: "uniqueKey", type: "string" }
          ]
        },
        enabled: true,
        uniqueKey: "bool-true-1"
      };

      expect(getPayloadToSign(obj).toString("hex")).toHaveLength(132);
    });

    it("rejects a primitive value for a field declared as a struct", () => {
      // Given
      const obj = {
        domain,
        types: {
          Transfer: [
            { name: "to", type: "Boxed" },
            { name: "uniqueKey", type: "string" }
          ],
          Boxed: [{ name: "length", type: "uint256" }]
        },
        to: "client|recipient",
        uniqueKey: "boxed-1"
      };

      // When & Then
      expect(() => getPayloadToSign(obj)).toThrow(
        /value at "to" is declared as struct "Boxed" and must be an object/
      );
    });

    it("rejects a primitive value for a field declared as an empty struct", () => {
      // Given
      const obj = {
        domain,
        types: {
          Transfer: [
            { name: "quantity", type: "Empty" },
            { name: "uniqueKey", type: "string" }
          ],
          Empty: []
        },
        quantity: "1000",
        uniqueKey: "empty-1"
      };

      // When & Then
      expect(() => getPayloadToSign(obj)).toThrow(/value at "quantity" is declared as struct "Empty"/);
    });

    it("rejects primitive elements in a struct array", () => {
      // Given
      const obj = {
        domain,
        types: {
          Batch: [{ name: "rows", type: "Row[]" }],
          Row: [{ name: "id", type: "string" }]
        },
        rows: ["1", "2"]
      };

      // When & Then
      expect(() => getPayloadToSign(obj)).toThrow(/value at "rows" is declared as struct "Row"/);
    });

    it("rejects a uniqueKey declared as a numeric type", () => {
      // Given a DTO that declares the replay key as a number, so different textual forms
      // of the same value ("5", "05", "0x5") would collapse to one signed representation.
      const obj = {
        domain,
        types: {
          Transfer: [
            { name: "quantity", type: "string" },
            { name: "uniqueKey", type: "uint256" }
          ]
        },
        quantity: "1",
        uniqueKey: "5"
      };

      // When & Then
      expect(() => getPayloadToSign(obj)).toThrow(/"uniqueKey" must be signed as "string", not "uint256"/);
    });

    it("rejects a non-string uniqueKey value", () => {
      // Given a DTO that declares the replay key as a string but carries a numeric value
      const obj = {
        domain,
        types: {
          Transfer: [
            { name: "quantity", type: "string" },
            { name: "uniqueKey", type: "string" }
          ]
        },
        quantity: "1",
        uniqueKey: 5
      };

      // When & Then
      expect(() => getPayloadToSign(obj)).toThrow(/"uniqueKey" must be a string value/);
    });

    it("rejects a string value declared as a numeric type", () => {
      // Given a quantity string declared as uint256, which would re-parse "05", "5" and
      // "0x5" to the same signed integer and so not bind the literal string.
      const obj = {
        domain,
        types: {
          Transfer: [
            { name: "quantity", type: "uint256" },
            { name: "uniqueKey", type: "string" }
          ]
        },
        quantity: "5",
        uniqueKey: "scalar-1"
      };

      // When & Then
      expect(() => getPayloadToSign(obj)).toThrow(
        /"quantity" has a string value but is declared as "uint256"/
      );
    });

    it("rejects a string value declared as address", () => {
      // Given an address string declared as `address`, whose hex case is not preserved
      const obj = {
        domain,
        types: {
          Transfer: [
            { name: "to", type: "address" },
            { name: "uniqueKey", type: "string" }
          ]
        },
        to: "0x8ba1f109551bD432803012645Ac136ddd64DBA72",
        uniqueKey: "scalar-2"
      };

      // When & Then
      expect(() => getPayloadToSign(obj)).toThrow(/"to" has a string value but is declared as "address"/);
    });

    it("rejects a string value declared as bytes32", () => {
      // Given
      const obj = {
        domain,
        types: {
          Transfer: [
            { name: "hash", type: "bytes32" },
            { name: "uniqueKey", type: "string" }
          ]
        },
        hash: "0x0000000000000000000000000000000000000000000000000000000000000001",
        uniqueKey: "scalar-3"
      };

      // When & Then
      expect(() => getPayloadToSign(obj)).toThrow(/"hash" has a string value but is declared as "bytes32"/);
    });

    it("rejects a boolean value declared as a string", () => {
      // Given
      const obj = {
        domain,
        types: {
          Flag: [
            { name: "enabled", type: "string" },
            { name: "uniqueKey", type: "string" }
          ]
        },
        enabled: true,
        uniqueKey: "scalar-4"
      };

      // When & Then
      expect(() => getPayloadToSign(obj)).toThrow(
        /"enabled" has a boolean value but is declared as "string"/
      );
    });

    it("rejects a numeric value declared as bool", () => {
      // Given
      const obj = {
        domain,
        types: {
          Flag: [
            { name: "count", type: "bool" },
            { name: "uniqueKey", type: "string" }
          ]
        },
        count: 1,
        uniqueKey: "scalar-5"
      };

      // When & Then
      expect(() => getPayloadToSign(obj)).toThrow(/"count" has a number value but is declared as "bool"/);
    });

    it("rejects a fractional number declared as an integer type", () => {
      // Given a non-integer number declared as uint256; clients sign fractions as strings
      const obj = {
        domain,
        types: {
          Amount: [
            { name: "value", type: "uint256" },
            { name: "uniqueKey", type: "string" }
          ]
        },
        value: 0.5,
        uniqueKey: "scalar-6"
      };

      // When & Then
      expect(() => getPayloadToSign(obj)).toThrow(/"value" has a number value but is declared as "uint256"/);
    });

    it("rejects an integer that does not fit its declared width", () => {
      // Given a value beyond the uint8 range
      const obj = {
        domain,
        types: {
          Amount: [
            { name: "value", type: "uint8" },
            { name: "uniqueKey", type: "string" }
          ]
        },
        value: 256,
        uniqueKey: "scalar-7"
      };

      // When & Then
      expect(() => getPayloadToSign(obj)).toThrow(
        /"value" has value 256, which does not fit its declared type "uint8"/
      );
    });

    it("rejects a negative value declared as an unsigned type", () => {
      // Given
      const obj = {
        domain,
        types: {
          Amount: [
            { name: "value", type: "uint256" },
            { name: "uniqueKey", type: "string" }
          ]
        },
        value: -1,
        uniqueKey: "scalar-8"
      };

      // When & Then
      expect(() => getPayloadToSign(obj)).toThrow(
        /"value" has value -1, which does not fit its declared type "uint256"/
      );
    });

    it("produces a payload for an integer declared as a matching integer type", () => {
      // Given
      const obj = {
        domain,
        types: {
          Amount: [
            { name: "count", type: "uint256" },
            { name: "delta", type: "int256" },
            { name: "uniqueKey", type: "string" }
          ]
        },
        count: 7,
        delta: -3,
        uniqueKey: "scalar-ok-1"
      };

      // When & Then
      expect(getPayloadToSign(obj).toString("hex")).toHaveLength(132);
    });

    it("produces a payload for a fractional number declared as a string", () => {
      // Given a number value declared as string (the fractional signing path)
      const obj = {
        domain,
        types: {
          Amount: [
            { name: "percentage", type: "string" },
            { name: "uniqueKey", type: "string" }
          ]
        },
        percentage: 0.9,
        uniqueKey: "scalar-ok-2"
      };

      // When & Then
      expect(getPayloadToSign(obj).toString("hex")).toHaveLength(132);
    });

    it("rejects an undeclared scalar type nested inside a struct array", () => {
      // Given a string element declared as uint256 within an array of structs
      const obj = {
        domain,
        types: {
          Batch: [{ name: "rows", type: "Row[]" }],
          Row: [{ name: "amount", type: "uint256" }]
        },
        rows: [{ amount: "5" }]
      };

      // When & Then
      expect(() => getPayloadToSign(obj)).toThrow(
        /"rows\.amount" has a string value but is declared as "uint256"/
      );
    });

    it("reads the normalized type map a bounded number of times, not once per field", () => {
      // Given a DTO with many declared fields, each visited by the coverage check
      const fieldCount = 30;
      const typeFields = [{ name: "uniqueKey", type: "string" }];
      const obj: Record<string, unknown> = { domain, uniqueKey: "bounded-1" };
      for (let i = 0; i < fieldCount; i++) {
        typeFields.push({ name: `f${i}`, type: "string" });
        obj[`f${i}`] = String(i);
      }
      obj.types = { Many: typeFields };
      const typesGetter = jest.spyOn(TypedDataEncoder.prototype, "types", "get");

      // When
      getPayloadToSign(obj);

      // Then the schema is parsed a small bounded number of times rather than per field
      // (without reuse, the coverage traversal re-reads it once per declared field).
      expect(typesGetter.mock.calls.length).toBeLessThanOrEqual(5);

      typesGetter.mockRestore();
    });

    it("rejects a non-array value for a field declared as an array", () => {
      // Given
      const obj = {
        domain,
        types: {
          Batch: [{ name: "rows", type: "Row[]" }],
          Row: [{ name: "id", type: "string" }]
        },
        rows: { id: "1" }
      };

      // When & Then
      expect(() => getPayloadToSign(obj)).toThrow(
        /"rows" is declared as type "Row\[\]" and must be an array/
      );
    });
  });

  describe("EIP-712 domain chain id length", () => {
    const withChainId = (chainId: string) => ({
      domain: { name: "GalaChain", chainId },
      types: { Ping: [{ name: "uniqueKey", type: "string" }] },
      uniqueKey: "ping-1"
    });

    it.each([
      ["78 decimal digits", "1" + "0".repeat(77)],
      ["0x and 64 hex digits", "0x" + "f".repeat(64)]
    ])("accepts a chain id of %s", (_case, chainId) => {
      // When
      const toSign = getPayloadToSign(withChainId(chainId)).toString("hex");

      // Then
      expect(toSign).toHaveLength(132);
    });

    it.each([
      ["79 decimal digits", "1".repeat(79)],
      ["0x and 65 hex digits", "0x" + "1".repeat(65)],
      ["a very long decimal string", "1".repeat(100_000)]
    ])("rejects a chain id of %s before parsing it", (_case, chainId) => {
      // When & Then
      expect(() => getPayloadToSign(withChainId(chainId))).toThrow(/EIP-712 domain.chainId is too long/);
    });
  });

  it("should use 'prefix' field", () => {
    // Given
    const obj = {
      c: 8,
      prefix: "\u0019Ethereum Signed Message:\n35"
    };

    // When
    const toSign = getPayloadToSign(obj).toString();

    // Then
    expect(toSign).toEqual('\u0019Ethereum Signed Message:\n35{"c":8}');
  });

  it("rejects a bare '0x' signing prefix", () => {
    expect(() => getPayloadToSign({ a: 1, prefix: "0x" })).toThrow(/Invalid hexadecimal signing prefix/);
    expect(() => getPayloadToSign({ b: 2, prefix: "0x" })).toThrow(/Invalid hexadecimal signing prefix/);
  });

  it("decodes a hex signing prefix separately from the serialized DTO", () => {
    const withA = getPayloadToSign({ a: 1, prefix: "0xabcd" });
    const withB = getPayloadToSign({ b: 2, prefix: "0xabcd" });

    expect(withA.subarray(0, 2)).toEqual(Buffer.from("abcd", "hex"));
    expect(withA.subarray(2).toString("utf8")).toEqual('{"a":1}');
    expect(withB.subarray(2).toString("utf8")).toEqual('{"b":2}');
    expect(withA.equals(withB)).toBe(false);
  });
});

describe("personalSignMessage", () => {
  it("omits typed-data metadata from the signed message", () => {
    const message = personalSignMessage({
      quantity: "1",
      domain: { name: "GalaChain" },
      types: { TransferToken: [{ name: "quantity", type: "string" }] },
      signature: "abc",
      prefix: "ignored"
    });

    expect(JSON.parse(message)).toEqual({ quantity: "1" });
  });

  it("verifies the same bytes a wallet hashes for that message", () => {
    const message = personalSignMessage({ quantity: "1" });
    const prefix = ethereumPersonalSignPrefix(message);

    expect(getPayloadToSign({ quantity: "1", prefix }).toString("utf8")).toBe(prefix + message);
  });
});

describe("newKeyProofPayload", () => {
  it("strips signing and proof metadata but keeps data fields", () => {
    // Given
    const dto = {
      publicKey: "new-pk",
      userAlias: "client|alice",
      dtoOperation: "ch_cc_Pk:UpdatePublicKey",
      domainName: "GalaChainDev",
      publicKeySignature: "proof-sig",
      signature: "main-sig",
      multisig: ["sig1"],
      prefix: "pre",
      types: { Pk: [] },
      domain: { name: "GalaChain" },
      trace: { traceId: "abc" }
    };

    // When
    const payload = newKeyProofPayload(dto);

    // Then
    expect(payload).toEqual({
      publicKey: "new-pk",
      userAlias: "client|alice",
      dtoOperation: "ch_cc_Pk:UpdatePublicKey",
      domainName: "GalaChainDev"
    });
  });

  it("produces a payload that getPayloadToSign treats as personal-sign", () => {
    // Given
    const dto = {
      publicKey: "new-pk",
      userAlias: "client|alice",
      dtoOperation: "ch_cc_Pk:UpdatePublicKey",
      domain: { name: "GalaChain" },
      types: { Pk: [] }
    };

    // When
    const payload = newKeyProofPayload(dto);
    const toSign = getPayloadToSign(payload);

    // Then — no domain/types, so personal-sign path
    expect(JSON.parse(toSign.toString("utf8"))).toEqual({
      dtoOperation: "ch_cc_Pk:UpdatePublicKey",
      publicKey: "new-pk",
      userAlias: "client|alice"
    });
  });
});

describe("TypedDataEncoder type-token length guard", () => {
  it("rejects a type name exceeding the length limit", () => {
    const longName = "A".repeat(257);
    expect(() => new TypedDataEncoder({ [longName]: [{ name: "x", type: "uint256" }] })).toThrow(
      /type name exceeds 256/
    );
  });

  it("rejects a field name exceeding the length limit", () => {
    // Given
    const types = { Foo: [{ name: "f".repeat(257), type: "uint256" }] };

    // When & Then
    expect(() => new TypedDataEncoder(types)).toThrow(/field name must be a string of at most 256/);
  });

  it("rejects more fields in total than the limit, spread across types", () => {
    // Given
    const fields = (prefix: string) =>
      Array.from({ length: 600 }, (_, i) => ({ name: `${prefix}${i}`, type: "uint256" }));
    const types = { Foo: [...fields("a"), { name: "bar", type: "Bar" }], Bar: fields("b") };

    // When & Then
    expect(() => new TypedDataEncoder(types)).toThrow(/more than 1024 fields in total/);
  });

  it("rejects more types than the limit", () => {
    // Given
    const types = Object.fromEntries(
      Array.from({ length: 129 }, (_, i) => [`T${i}`, [{ name: "x", type: "uint256" }]])
    );

    // When & Then
    expect(() => new TypedDataEncoder(types)).toThrow(/more than 128 types/);
  });

  it("rejects a field type with more array dimensions than the limit", () => {
    // Given
    const types = { Foo: [{ name: "a", type: "uint256" + "[]".repeat(9) }] };

    // When & Then
    expect(() => new TypedDataEncoder(types)).toThrow(/more than 8 array dimensions/);
  });

  it("rejects a field type exceeding the length limit", () => {
    const longFieldType = "x" + "[]".repeat(600);
    expect(() => new TypedDataEncoder({ Foo: [{ name: "a", type: longFieldType }] })).toThrow(/exceeds 1024/);
  });

  it("completes in bounded time for a crafted bracket-heavy type", () => {
    // 500 bracket pairs followed by an invalid trailing character — the old unanchored
    // regex would take O(N^2) backtracking steps. With the linear parser this is instant.
    const crafted = "x" + "[]".repeat(500) + "Z";
    const start = performance.now();
    // This just calls getPayloadToSign which runs the linear helpers on its types.
    // We call TypedDataEncoder directly — the type won't match a known struct, so it
    // proceeds through splitArray and returns without quadratic work.
    expect(() => new TypedDataEncoder({ Foo: [{ name: "a", type: crafted }] })).toThrow();
    expect(performance.now() - start).toBeLessThan(100);
  });
});

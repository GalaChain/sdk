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
import { ethereumPersonalSignPrefix, getPayloadToSign, personalSignMessage } from "./getPayloadToSign";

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

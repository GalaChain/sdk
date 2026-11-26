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
import * as dataUtils from "../utils/data";
import { TypedDataEncoder } from "./typed-data";

describe("TypedDataEncoder domain.salt", () => {
  it("accepts a 32-byte hex salt", () => {
    // Given
    const salt = `0x${"ab".repeat(32)}`;

    // When
    const hash = TypedDataEncoder.hashDomain({ name: "d", salt });

    // Then
    expect(hash).toEqual(expect.any(String));
  });

  it("rejects an over-width salt before decoding it", () => {
    // Given
    const oversizedSalt = `0x${"ab".repeat(32)}cd`; // 33 bytes

    // When & Then
    expect(() => TypedDataEncoder.hashDomain({ name: "d", salt: oversizedSalt })).toThrow(
      /invalid length for bytes32/
    );
  });

  it("rejects an under-width salt", () => {
    // Given
    const shortSalt = `0x${"ab".repeat(31)}`; // 31 bytes

    // When & Then
    expect(() => TypedDataEncoder.hashDomain({ name: "d", salt: shortSalt })).toThrow(
      /invalid length for bytes32/
    );
  });

  it("rejects a wrong-width salt without decoding it", () => {
    // Given
    const getBytesSpy = jest.spyOn(dataUtils, "getBytes");
    const oversizedSalt = `0x${"ab".repeat(40)}`; // 40 bytes

    // When & Then
    expect(() => TypedDataEncoder.hashDomain({ name: "d", salt: oversizedSalt })).toThrow(
      /invalid length for bytes32/
    );
    expect(getBytesSpy.mock.calls.some((call) => call[0] === oversizedSalt)).toEqual(false);

    getBytesSpy.mockRestore();
  });
});

describe("TypedDataEncoder type graph", () => {
  it("keeps shared descendants on every parent", () => {
    const encoder = TypedDataEncoder.from({
      Root: [
        { name: "a", type: "A" },
        { name: "b", type: "B" }
      ],
      A: [{ name: "c", type: "C" }],
      B: [{ name: "c", type: "C" }],
      C: [{ name: "v", type: "string" }]
    });

    expect(encoder.encodeType("A")).toContain("C(string v)");
    expect(encoder.encodeType("B")).toContain("C(string v)");
    expect(encoder.encodeType("Root")).toContain("C(string v)");
  });

  it("still rejects a type that references itself through a descendant", () => {
    expect(() =>
      TypedDataEncoder.from({
        Root: [{ name: "a", type: "A" }],
        A: [{ name: "b", type: "B" }],
        B: [{ name: "a", type: "A" }]
      })
    ).toThrow(/circular type reference/);
  });

  it("walks a shared type graph once per type", () => {
    const levels = 30;
    const types: Record<string, Array<{ name: string; type: string }>> = {
      Root: [
        { name: "a", type: "A1" },
        { name: "b", type: "B1" }
      ]
    };

    for (let i = 1; i < levels; i++) {
      types[`A${i}`] = [
        { name: "a", type: `A${i + 1}` },
        { name: "b", type: `B${i + 1}` }
      ];
      types[`B${i}`] = [
        { name: "a", type: `A${i + 1}` },
        { name: "b", type: `B${i + 1}` }
      ];
    }
    types[`A${levels}`] = [{ name: "v", type: "string" }];
    types[`B${levels}`] = [{ name: "v", type: "string" }];

    const started = Date.now();
    const encoder = TypedDataEncoder.from(types);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(encoder.primaryType).toBe("Root");
    expect(encoder.encodeType("B1")).toContain(`B${levels}(string v)`);
  });
});

describe("TypedDataEncoder array values", () => {
  const types = {
    Root: [{ name: "values", type: "uint256[]" }]
  };

  it("encodes a dense array", () => {
    // Given
    const encoder = TypedDataEncoder.from(types);

    // When
    const result = encoder.encode({ values: [10, 20] });

    // Then
    expect(result).toMatch(/^0x[0-9a-f]+$/);
  });

  it("rejects a sparse array with a missing position", () => {
    // Given
    const encoder = TypedDataEncoder.from(types);
    // eslint-disable-next-line no-sparse-arrays
    const sparse = [10, , 20];

    // When & Then
    expect(() => encoder.encode({ values: sparse })).toThrow(/missing array element at index 1/);
  });

  it("rejects a non-array value for an array field", () => {
    // Given
    const encoder = TypedDataEncoder.from(types);

    // When & Then
    expect(() => encoder.encode({ values: "not-an-array" })).toThrow(/invalid array value/);
  });

  it("rejects a fixed-length array with the wrong length", () => {
    // Given
    const encoder = TypedDataEncoder.from({ Root: [{ name: "values", type: "uint256[3]" }] });

    // When & Then
    expect(() => encoder.encode({ values: [1, 2] })).toThrow(/array length mismatch/);
  });

  it("rejects a sparse array while visiting values", () => {
    // Given
    const encoder = TypedDataEncoder.from(types);
    // eslint-disable-next-line no-sparse-arrays
    const sparse = [10, , 20];

    // When & Then
    expect(() => encoder.visit({ values: sparse }, (_type, value) => value)).toThrow(
      /missing array element at index 1/
    );
  });
});

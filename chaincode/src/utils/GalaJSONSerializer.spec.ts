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
import * as Logger from "fabric-contract-api/lib/logger";

import GalaJSONSerializer from "./GalaJSONSerializer";

function schemaFor(items: Record<string, unknown>) {
  return {
    properties: {
      prop: {
        type: "array",
        items
      }
    }
  };
}

describe("GalaJSONSerializer arrays", () => {
  const serializer = new GalaJSONSerializer();

  function read(payload: unknown, items: Record<string, unknown>) {
    return serializer.fromBuffer(Buffer.from(JSON.stringify(payload)), schemaFor(items), "test");
  }

  it("delivers string elements without extra quote marks", () => {
    const result = read(["alice", "bob", 'say "hi"'], { type: "string" });

    expect(result.jsonForValidation).toEqual(["alice", "bob", 'say "hi"']);
    expect(result.value).toEqual(["alice", "bob", 'say "hi"']);
  });

  it("delivers number, boolean, object, and nested string arrays", () => {
    expect(read([1, 2], { type: "number" }).value).toEqual([1, 2]);
    expect(read([true, false], { type: "boolean" }).value).toEqual([true, false]);
    expect(read([{ name: "alice" }], { type: "object" }).value).toEqual([{ name: "alice" }]);
    expect(
      read([["alice"]], {
        type: "array",
        items: { type: "string" }
      }).value
    ).toEqual([["alice"]]);
  });
});

describe("GalaJSONSerializer unparsable input", () => {
  const serializer = new GalaJSONSerializer();
  // Schema without a declared type reaches the JSON.parse fallback.
  const untypedSchema = { properties: { prop: {} } };

  it("does not log the unparsable input content", () => {
    // Given
    const secret = "not-json secret-value-123";
    const errorSpy = jest.spyOn(Logger.getLogger("GalaJSONSerializer"), "error").mockImplementation();

    // When
    serializer.fromBuffer(Buffer.from(secret), untypedSchema, "test");

    // Then
    const loggedArgs = errorSpy.mock.calls.flat();
    expect(loggedArgs).not.toContain(secret);
    expect(loggedArgs).toContain(`input length: ${secret.length}`);

    errorSpy.mockRestore();
  });
});

describe("GalaJSONSerializer numbers", () => {
  const serializer = new GalaJSONSerializer();
  const numberSchema = { properties: { prop: { type: "number" } } };

  function read(payload: string) {
    return serializer.fromBuffer(Buffer.from(payload), numberSchema, "test");
  }

  it("converts ordinary finite numbers", () => {
    // Given
    const payload = "42.5";

    // When
    const result = read(payload);

    // Then
    expect(result.value).toBe(42.5);
    expect(result.jsonForValidation).toBe(42.5);
  });

  it("rejects values that overflow to infinity", () => {
    // Given
    const payload = "1e400";

    // When & Then
    expect(() => read(payload)).toThrow("fromBuffer could not convert data to a finite number: 1e400");
  });

  it("rejects values that are not a number", () => {
    // Given
    const payload = "not-a-number";

    // When & Then
    expect(() => read(payload)).toThrow("fromBuffer could not convert data to a finite number: not-a-number");
  });
});

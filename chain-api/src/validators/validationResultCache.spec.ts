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
import { ValidationResultCache } from "./validationResultCache";

describe("ValidationResultCache", () => {
  it("reuses a result remembered for the same object and value", () => {
    // Given
    const cache = new ValidationResultCache<string>();
    const dto = {};
    cache.remember(dto, "client|alice", "VALID");
    const compute = jest.fn(() => "COMPUTED");

    // When
    const result = cache.resultFor(dto, "client|alice", compute);

    // Then
    expect(result).toEqual("VALID");
    expect(compute).not.toHaveBeenCalled();
  });

  it("does not share results between validated objects", () => {
    // Given
    const cache = new ValidationResultCache<string>();
    cache.remember({}, "client|alice", "VALID");
    const compute = jest.fn(() => "COMPUTED");

    // When
    const result = cache.resultFor({}, "client|alice", compute);

    // Then
    expect(result).toEqual("COMPUTED");
  });

  it("does not keep long strings or non-string values", () => {
    // Given
    const cache = new ValidationResultCache<string>();
    const dto = {};
    const long = "x".repeat(257);
    cache.remember(dto, long, "VALID");
    cache.remember(dto, { large: true }, "VALID");
    const compute = jest.fn(() => "COMPUTED");

    // When
    const forLong = cache.resultFor(dto, long, compute);

    // Then
    expect(forLong).toEqual("COMPUTED");
  });

  it("keeps a bounded number of results per object", () => {
    // Given
    const cache = new ValidationResultCache<string>();
    const dto = {};
    for (let i = 0; i < 1025; i++) {
      cache.remember(dto, `v${i}`, "VALID");
    }
    const compute = jest.fn(() => "COMPUTED");

    // When & Then
    expect(cache.resultFor(dto, "v1023", compute)).toEqual("VALID");
    expect(cache.resultFor(dto, "v1024", compute)).toEqual("COMPUTED");
  });
});

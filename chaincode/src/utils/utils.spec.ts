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
import { ValidationFailedError } from "@gala-chain/api";

import { takeUntilUndefined } from "./utils";

describe("takeUntilUndefined", () => {
  it("should keep leading defined parts", () => {
    // Given
    const parts = ["a", "b", "c"];

    // When
    const result = takeUntilUndefined(...parts);

    // Then
    expect(result).toEqual(["a", "b", "c"]);
  });

  it("should stop at the first undefined part", () => {
    // Given
    const parts = ["a", undefined, undefined];

    // When
    const result = takeUntilUndefined(...parts);

    // Then
    expect(result).toEqual(["a"]);
  });

  it("should keep empty string parts before the first gap", () => {
    // Given
    const parts = ["a", "", "c"];

    // When
    const result = takeUntilUndefined(...parts);

    // Then
    expect(result).toEqual(["a", "", "c"]);
  });

  it("should reject a defined part after an undefined part", () => {
    // Given
    const parts = ["a", undefined, "target"];

    // When & Then
    expect(() => takeUntilUndefined(...parts)).toThrow(ValidationFailedError);
  });

  it("should reject an empty string part after an undefined part", () => {
    // Given
    const parts = [undefined, "", "target"];

    // When & Then
    expect(() => takeUntilUndefined(...parts)).toThrow(ValidationFailedError);
  });

  it("should handle a long list of defined parts without exhausting the stack", () => {
    // Given
    const parts = new Array(20000).fill("a");

    // When
    const result = takeUntilUndefined(...parts);

    // Then
    expect(result).toEqual(parts);
  });
});

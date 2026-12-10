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
import { ValidationError } from "class-validator";

import { excerptRejectedValue } from "../validators/rejectedValueExcerpt";
import { MAX_VALIDATION_ERROR_MESSAGES, getValidationErrorMessages } from "./getValidationErrorMessages";

function fieldError(property: string, children: ValidationError[] = []): ValidationError {
  const error = new ValidationError();
  error.property = property;
  error.constraints = { isString: `${property} must be a string` };
  error.children = children;
  return error;
}

describe("getValidationErrorMessages", () => {
  it("keeps parent messages before their children's", () => {
    // Given
    const errors = [fieldError("a", [fieldError("a1")]), fieldError("b")];

    // When
    const messages = getValidationErrorMessages(errors);

    // Then
    expect(messages).toEqual([
      "isString: a must be a string",
      "isString: a1 must be a string",
      "isString: b must be a string"
    ]);
  });

  it("bounds the number of messages and summarizes the rest", () => {
    // Given
    const errors = Array.from({ length: MAX_VALIDATION_ERROR_MESSAGES + 50 }, (_, i) => fieldError(`f${i}`));

    // When
    const messages = getValidationErrorMessages(errors);

    // Then
    expect(messages).toHaveLength(MAX_VALIDATION_ERROR_MESSAGES + 1);
    expect(messages[messages.length - 1]).toEqual("and 50 more validation errors");
  });
});

describe("excerptRejectedValue", () => {
  it("summarizes an array without converting its contents to text", () => {
    // Given
    const nested = [Array.from({ length: 1000 }, () => ({ toString: () => "x".repeat(1000) }))];

    // When
    const excerpt = excerptRejectedValue(nested);

    // Then
    expect(excerpt).toEqual("[array of 1]");
  });

  it("summarizes an object without calling its toString", () => {
    // Given
    const toString = jest.fn(() => "custom");

    // When
    const excerpt = excerptRejectedValue({ toString });

    // Then
    expect(excerpt).toEqual("[object]");
    expect(toString).not.toHaveBeenCalled();
  });
});

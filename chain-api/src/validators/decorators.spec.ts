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
import { ArrayNotEmpty, IsOptional } from "class-validator";

import { ChainCallDTO } from "../types";
import { ArrayUniqueObjects, IsBoundedObject, IsWholeNumber } from "./decorators";

describe("ArrayUniqueObject", () => {
  it("validation should give errors when two users have the same id", async () => {
    // Given
    class MockDto extends ChainCallDTO {
      @ArrayNotEmpty()
      @ArrayUniqueObjects("id")
      users: unknown[];
    }

    const NewFake = new MockDto();
    NewFake.users = [{ id: 1 }, { id: 1 }, { id: 3 }];

    // When
    const output = await NewFake.validate();

    // Then
    expect(output).toEqual([
      expect.objectContaining({
        constraints: expect.objectContaining({
          ArrayUniqueObjects: "users must not contains duplicate entry for id"
        })
      })
    ]);
  });

  it("validation should give errors when two users have the same id", async () => {
    // Given
    class MockDto extends ChainCallDTO {
      @ArrayNotEmpty()
      @ArrayUniqueObjects("id")
      users: unknown[];
    }

    const NewFake = new MockDto();
    NewFake.users = [
      { id: 1, other: "yee" },
      { id: 1, other: "wee" },
      { id: 3, other: "hee" }
    ];

    // When
    const output = await NewFake.validate();

    // Then
    expect(output).toEqual([
      expect.objectContaining({
        constraints: expect.objectContaining({
          ArrayUniqueObjects: "users must not contains duplicate entry for id"
        })
      })
    ]);
  });

  it("validation should pass when all users have different ids", async () => {
    // Given
    class MockDto extends ChainCallDTO {
      @ArrayNotEmpty()
      @ArrayUniqueObjects("id")
      users: unknown[];
    }

    const NewFake = new MockDto();
    NewFake.users = [{ id: 1 }, { id: 2 }, { id: 3 }];

    // When
    const output = await NewFake.validate();

    // Then
    expect(output.length).toEqual(0);
  });
});

describe("IsWholeNumber", () => {
  class MockDto extends ChainCallDTO {
    @IsOptional()
    related: unknown;

    @(IsWholeNumber("related") as PropertyDecorator)
    @IsOptional()
    value?: unknown;
  }

  it.each([
    ["a number", 5],
    ["a whole numeric string", "5"]
  ])("should pass when the related property is %s", async (_label, related) => {
    // Given
    const dto = new MockDto();
    dto.value = 1;
    dto.related = related;

    // When
    const output = await dto.validate();

    // Then
    expect(output.length).toEqual(0);
  });

  it.each([
    ["a boolean", true],
    ["null", null],
    ["empty text", ""],
    ["a one-element array", [5]],
    ["a non-integer numeric string", "5.5"]
  ])("should reject when the related property is %s", async (_label, related) => {
    // Given
    const dto = new MockDto();
    dto.value = 1;
    dto.related = related;

    // When
    const output = await dto.validate();

    // Then
    expect(output).toEqual([
      expect.objectContaining({
        constraints: expect.objectContaining({
          isWholeNumber: expect.any(String)
        })
      })
    ]);
  });
});

describe("IsBoundedObject", () => {
  class MockDto extends ChainCallDTO {
    @IsOptional()
    @IsBoundedObject(2, 5)
    value?: Record<string, unknown>;
  }

  it("should pass for an object within depth and node budgets", async () => {
    // Given
    const dto = new MockDto();
    dto.value = { a: { b: 1 } };

    // When
    const output = await dto.validate();

    // Then
    expect(output.length).toEqual(0);
  });

  it("should reject an object nested deeper than the depth budget", async () => {
    // Given
    const dto = new MockDto();
    dto.value = { a: { b: { c: { d: 1 } } } };

    // When
    const output = await dto.validate();

    // Then
    expect(output).toEqual([
      expect.objectContaining({
        constraints: expect.objectContaining({
          isBoundedObject: expect.stringContaining("nested deeper than 2 levels")
        })
      })
    ]);
  });

  it("should reject an object with more fields than the node budget", async () => {
    // Given
    const dto = new MockDto();
    dto.value = { a: 1, b: 2, c: 3, d: 4, e: 5, f: 6 };

    // When
    const output = await dto.validate();

    // Then
    expect(output).toEqual([
      expect.objectContaining({
        constraints: expect.objectContaining({
          isBoundedObject: expect.stringContaining("more than 5 fields")
        })
      })
    ]);
  });
});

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
import { ArrayNotEmpty, IsInt, IsOptional, registerDecorator } from "class-validator";

import { ChainCallDTO } from "../types";
import { ArrayUniqueObjects, IsBoundedObject, IsWholeNumber, ValidateNestedAllowUnknown } from "./decorators";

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

describe("ValidateNestedAllowUnknown", () => {
  const makeCountingValidator = (counter: { calls: number }) =>
    function (object: object, propertyName: string): void {
      registerDecorator({
        name: "countingValidator",
        target: object.constructor,
        propertyName,
        validator: {
          validate(value: unknown) {
            counter.calls += 1;
            return typeof value === "string" && value.length > 0;
          }
        }
      });
    };

  it("should validate the nested value only once when building the error message", async () => {
    // Given
    const counter = { calls: 0 };
    class Nested extends ChainCallDTO {
      @(makeCountingValidator(counter) as PropertyDecorator)
      field?: unknown;
    }
    class Outer extends ChainCallDTO {
      @ValidateNestedAllowUnknown()
      nested?: unknown;
    }
    const nested = new Nested();
    nested.field = ""; // invalid, so the nested validation fails and a message is built
    const outer = new Outer();
    outer.nested = nested;

    // When
    const output = await outer.validate();

    // Then
    expect(output.length).toBeGreaterThan(0);
    expect(counter.calls).toBe(1);
  });

  it("should report each failing value's own nested errors", async () => {
    // Given
    class Nested extends ChainCallDTO {
      @IsOptional()
      @IsInt()
      first?: unknown;

      @IsOptional()
      @IsInt()
      second?: unknown;
    }
    class Outer extends ChainCallDTO {
      @ValidateNestedAllowUnknown()
      nested?: unknown;
    }
    const failingFirst = new Outer();
    failingFirst.nested = Object.assign(new Nested(), { first: 1.5 });
    const failingSecond = new Outer();
    failingSecond.nested = Object.assign(new Nested(), { second: 2.5 });

    // When
    const [firstError] = await failingFirst.validate();
    const [secondError] = await failingSecond.validate();

    // Then
    const firstMessage = Object.values(firstError.constraints ?? {}).join(" ");
    const secondMessage = Object.values(secondError.constraints ?? {}).join(" ");
    expect(firstMessage).toContain("first");
    expect(firstMessage).not.toContain("second");
    expect(secondMessage).toContain("second");
    expect(secondMessage).not.toContain("first");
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

  it("should reject a wide object without collecting all of its values", async () => {
    // Given
    const dto = new MockDto();
    dto.value = Object.fromEntries(Array.from({ length: 10_000 }, (_, i) => [`k${i}`, i]));
    const values = jest.spyOn(Object, "values");

    // When
    const output = await dto.validate();

    // Then
    expect(output.map((e) => e.property)).toContain("value");
    expect(values.mock.calls.some(([arg]) => arg === dto.value)).toBe(false);
    values.mockRestore();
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

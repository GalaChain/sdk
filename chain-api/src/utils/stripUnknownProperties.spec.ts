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
import { IsOptional } from "class-validator";
import "reflect-metadata";

import { stripUnknownProperties } from "./stripUnknownProperties";

class ModelWithRows {
  @IsOptional()
  rows: unknown;

  constructor(rows: unknown) {
    this.rows = rows;
  }
}

class ModelWithStrictConstructor {
  value: string;

  constructor(value: string) {
    // Zero-argument construction throws because value is required.
    this.value = value.trim();
  }
}

describe("stripUnknownProperties", () => {
  it("should keep plain records inside a one-level array property", () => {
    // Given
    const instance = new ModelWithRows([{ label: "sample", count: 2 }]);

    // When
    stripUnknownProperties(instance);

    // Then
    expect(instance.rows).toEqual([{ label: "sample", count: 2 }]);
  });

  it("should keep plain records inside a nested array property", () => {
    // Given
    const instance = new ModelWithRows([[{ label: "sample", count: 2 }]]);

    // When
    stripUnknownProperties(instance);

    // Then
    expect(instance.rows).toEqual([[{ label: "sample", count: 2 }]]);
  });

  it("should strip unknown fields from class instances inside a nested array", () => {
    // Given
    const nested = new ModelWithRows("inner") as ModelWithRows & { unknownField?: string };
    nested.unknownField = "remove-me";
    const instance = new ModelWithRows([[nested]]);

    // When
    stripUnknownProperties(instance);

    // Then
    expect(nested.unknownField).toBeUndefined();
    expect(nested.rows).toEqual("inner");
  });

  it("should keep declared fields when the zero-argument constructor throws", () => {
    // Given
    const instance = new ModelWithStrictConstructor("keep");

    // When
    stripUnknownProperties(instance);

    // Then
    expect(instance.value).toEqual("keep");
  });
});

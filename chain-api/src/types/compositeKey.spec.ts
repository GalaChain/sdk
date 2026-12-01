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
import { IsOptional, IsString } from "class-validator";

import { ChainKey } from "../utils";
import { ChainObject } from "./ChainObject";
import { compositeKeyOmittingUnset } from "./compositeKey";

class TestClassWithOptionalTail extends ChainObject {
  static INDEX_KEY = "test-optional-tail";

  @ChainKey({ position: 0 })
  @IsString()
  owner: string;

  @ChainKey({ position: 1 })
  @IsOptional()
  @IsString()
  a?: string;

  @ChainKey({ position: 2 })
  @IsOptional()
  @IsString()
  b?: string;

  getCompositeKey(): string {
    return compositeKeyOmittingUnset(this, TestClassWithOptionalTail.INDEX_KEY, ["a", "b"]);
  }

  constructor(owner: string, a?: string, b?: string) {
    super();
    this.owner = owner;
    this.a = a;
    this.b = b;
  }
}

describe("compositeKeyOmittingUnset", () => {
  it("should omit a trailing unset optional field", () => {
    // Given
    const instance = new TestClassWithOptionalTail("owner1", "X", undefined);

    // When
    const key = instance.getCompositeKey();

    // Then
    expect(key).toEqual(
      ChainObject.getCompositeKeyFromParts(TestClassWithOptionalTail.INDEX_KEY, ["owner1", "X"])
    );
  });

  it("should omit all trailing unset optional fields", () => {
    // Given
    const instance = new TestClassWithOptionalTail("owner1", undefined, undefined);

    // When
    const key = instance.getCompositeKey();

    // Then
    expect(key).toEqual(
      ChainObject.getCompositeKeyFromParts(TestClassWithOptionalTail.INDEX_KEY, ["owner1"])
    );
  });

  it("should keep a key with no omitted fields", () => {
    // Given
    const instance = new TestClassWithOptionalTail("owner1", "X", "Y");

    // When
    const key = instance.getCompositeKey();

    // Then
    expect(key).toEqual(
      ChainObject.getCompositeKeyFromParts(TestClassWithOptionalTail.INDEX_KEY, ["owner1", "X", "Y"])
    );
  });

  it("should reject a gap where an earlier optional field is unset but a later one is set", () => {
    // Given
    const instance = new TestClassWithOptionalTail("owner1", undefined, "Y");

    // When & Then
    expect(() => instance.getCompositeKey()).toThrow(
      "compositeKeyOmittingUnset: key field 'b' is set after an earlier omitted key field. " +
        "Omitted optional key fields must be a trailing suffix of the key."
    );
  });

  it("should reject a subclass with no chain key of its own", () => {
    // Given
    class SubclassWithoutKey extends TestClassWithOptionalTail {
      static INDEX_KEY = "sub-optional-no-key";
    }
    const instance = new SubclassWithoutKey("owner1", "X", "Y");

    // When & Then
    expect(() => instance.getCompositeKey()).toThrow(/inherits them from a parent class/);
  });
});

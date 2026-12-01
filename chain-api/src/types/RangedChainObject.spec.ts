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
import { Transform } from "class-transformer";

import { ChainKey } from "../utils";
import { InvalidRangedKeyError, RangedChainObject } from "./RangedChainObject";

class TestRangedClass extends RangedChainObject {
  static INDEX_KEY = "ranged-test";

  @ChainKey({ position: 0 })
  isNft: boolean;

  @ChainKey({ position: 1 })
  @Transform(({ value }) => `cat.${value}`)
  category: string;

  constructor(isNft: boolean, category: string) {
    super();
    this.isNft = isNft;
    this.category = category;
  }
}

it("rejects a ranged subclass that adds its own chain key on top of inherited keys", () => {
  // Given
  class BaseRangedClass extends RangedChainObject {
    static INDEX_KEY = "base-ranged";

    @ChainKey({ position: 0 })
    collection: string;
  }

  // When
  const declare = () => {
    class SubRangedClass extends BaseRangedClass {
      static INDEX_KEY = "sub-ranged";

      @ChainKey({ position: 1 })
      category: string;
    }
    return SubRangedClass;
  };

  // Then
  expect(declare).toThrow(/inherited from a parent class/);
});

it("rejects building a ranged key for a subclass with no chain key of its own", () => {
  // Given
  class BaseRangedKeyedClass extends RangedChainObject {
    static INDEX_KEY = "base-ranged-keyed";

    @ChainKey({ position: 0 })
    collection: string;

    constructor(collection: string) {
      super();
      this.collection = collection;
    }
  }

  class SubRangedNoKeyClass extends BaseRangedKeyedClass {
    static INDEX_KEY = "sub-ranged-no-key";
  }

  const obj = new SubRangedNoKeyClass("my-collection");

  // When
  const buildKey = () => obj.getRangedKey();

  // Then
  expect(buildKey).toThrow(/inherits them from a parent class/);
});

it("should drop undeclared fields when deserializing a ranged chain object", () => {
  // Given
  const stored = {
    isNft: true,
    category: "legendary",
    leftoverField: "drop-me"
  };

  // When
  const obj = RangedChainObject.deserialize(TestRangedClass, stored);

  // Then
  expect(obj).toBeInstanceOf(TestRangedClass);
  expect(obj.isNft).toEqual(true);
  expect(obj).not.toHaveProperty("leftoverField");
});

it("rejects a NUL character inside a ranged key part", () => {
  expect(() => RangedChainObject.getRangedKeyFromParts("idx", ["a\u0000b", "c"])).toThrow(/NUL/);
  expect(() => RangedChainObject.getRangedKeyFromParts("id\u0000x", ["a"])).toThrow(/NUL/);
  expect(RangedChainObject.getStringKeyFromParts(["a", "b_c"])).toEqual("a$b_c");
  expect(RangedChainObject.getStringKeyFromParts(["aaa", "$bb"])).toEqual("aaa$$bb");
  expect(() => RangedChainObject.getStringKeyFromParts(["a$b", "c"])).toThrow(/first character/);
  expect(() => RangedChainObject.getRangedKeyFromParts("idx", ["\u0000a\u0000\u0000\u0000b\u0000"])).toThrow(
    /NUL/
  );
});

it("rejects an empty index key", () => {
  // Given / When / Then
  expect(() => RangedChainObject.getRangedKeyFromParts("", ["a"])).toThrow(InvalidRangedKeyError);
  expect(() => RangedChainObject.getRangedKeyFromParts("", ["a"])).toThrow(/empty/);
});

it("should use custom serializers while constructing ranged key", () => {
  // Given
  const obj = new TestRangedClass(true, "legendary");
  const expectedKey = [TestRangedClass.INDEX_KEY, "true", "cat.legendary"].join("\u0000");

  // When
  const key = obj.getRangedKey();

  // Then
  expect(key).toEqual(expectedKey);
});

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
import { BigNumber } from "bignumber.js";
import bs58 from "bs58";
import { Transform } from "class-transformer";
import { IsNotEmpty, IsString } from "class-validator";

import { ChainKey } from "../utils";
import { BigNumberProperty } from "../validators";
import { ChainObject, InvalidCompositeKeyError, NestedCompositeKeyPart } from "./ChainObject";

class TestClass extends ChainObject {
  static INDEX_KEY = "test";

  @ChainKey({ position: 0 })
  @BigNumberProperty()
  bigNum: BigNumber;

  @ChainKey({ position: 1 })
  @Transform(({ value }) => `category.${value}`)
  category: string;

  constructor(bigNum: BigNumber, category: string) {
    super();
    this.bigNum = bigNum;
    this.category = category;
  }
}

class TestClassWithConstructorField extends ChainObject {
  static INDEX_KEY = "test-ctor";

  @ChainKey({ position: 0 })
  @IsString()
  owner: string;

  plantedAt: number;

  constructor() {
    super();
    this.plantedAt = 0;
  }
}

it("rejects a subclass that adds its own chain key on top of inherited keys", () => {
  // Given
  class BaseKeyedClass extends ChainObject {
    static INDEX_KEY = "base-keyed";

    @ChainKey({ position: 0 })
    @IsString()
    collection: string;
  }

  // When
  const declare = () => {
    class SubclassWithExtraKey extends BaseKeyedClass {
      static INDEX_KEY = "sub-extra-key";

      @ChainKey({ position: 1 })
      @IsString()
      additionalKey: string;
    }
    return SubclassWithExtraKey;
  };

  // Then
  expect(declare).toThrow(/inherited from a parent class/);
});

it("rejects building a composite key for a subclass with no chain key of its own", () => {
  // Given
  class BaseKeyedClass extends ChainObject {
    static INDEX_KEY = "base-keyed-no-sub";

    @ChainKey({ position: 0 })
    @IsString()
    collection: string;

    constructor(collection: string) {
      super();
      this.collection = collection;
    }
  }

  class SubclassWithoutKey extends BaseKeyedClass {
    static INDEX_KEY = "sub-no-key";
  }

  const obj = new SubclassWithoutKey("my-collection");

  // When
  const buildKey = () => obj.getCompositeKey();

  // Then
  expect(buildKey).toThrow(/inherits them from a parent class/);
});

it("should drop undeclared fields when deserializing a chain object", () => {
  // Given
  const stored = {
    bigNum: "123",
    category: "legendary",
    quantityLocked: "5",
    leftoverField: true
  };

  // When
  const obj = ChainObject.deserialize(TestClass, stored);

  // Then
  expect(obj).toBeInstanceOf(TestClass);
  expect(obj.bigNum).toEqual(new BigNumber("123"));
  expect(obj).not.toHaveProperty("quantityLocked");
  expect(obj).not.toHaveProperty("leftoverField");
});

it("should keep constructor-initialized fields that have no validator", () => {
  // Given
  const stored = {
    owner: "client|user1",
    plantedAt: 1_700_000_000_000,
    leftoverField: true
  };

  // When
  const obj = ChainObject.deserialize(TestClassWithConstructorField, stored);

  // Then
  expect(obj.plantedAt).toEqual(1_700_000_000_000);
  expect(obj.owner).toEqual("client|user1");
  expect(obj).not.toHaveProperty("leftoverField");
});

it("rejects a NUL character inside a composite key part", () => {
  expect(() => ChainObject.getCompositeKeyFromParts("idx", ["a\u0000b", "c"])).toThrow(
    InvalidCompositeKeyError
  );
  expect(() => ChainObject.getCompositeKeyFromParts("idx", ["a", "b\u0000c"])).toThrow(/NUL/);
  expect(() => ChainObject.getCompositeKeyFromParts("id\u0000x", ["a"])).toThrow(/NUL/);

  const nested = ChainObject.getCompositeKeyFromParts("inner", ["created", "tx"]);
  expect(() => ChainObject.getCompositeKeyFromParts("outer", [nested])).toThrow(/NUL/);
});

it("rejects an empty index key", () => {
  // Given / When / Then
  expect(() => ChainObject.getCompositeKeyFromParts("", ["a"])).toThrow(InvalidCompositeKeyError);
  expect(() => ChainObject.getCompositeKeyFromParts("", ["a"])).toThrow(/empty/);
});

it("rejects the Fabric range sentinel character inside a composite key part", () => {
  // Given
  const sentinel = ChainObject.MAX_UNICODE_RUNE_VALUE;

  // When & Then
  expect(() => ChainObject.getCompositeKeyFromParts("idx", [`a${sentinel}b`, "c"])).toThrow(
    InvalidCompositeKeyError
  );
  expect(() => ChainObject.getCompositeKeyFromParts("idx", [`a${sentinel}b`, "c"])).toThrow(/sentinel/);
  expect(() => ChainObject.getCompositeKeyFromParts(`id${sentinel}x`, ["a"])).toThrow(/sentinel/);
});

it("rejects a lone UTF-16 surrogate inside a composite key part", () => {
  // Given
  const loneHighSurrogate = "a\uD800b";
  const loneLowSurrogate = "a\uDC00b";

  // When & Then
  expect(() => ChainObject.getCompositeKeyFromParts("idx", [loneHighSurrogate, "c"])).toThrow(
    InvalidCompositeKeyError
  );
  expect(() => ChainObject.getCompositeKeyFromParts("idx", [loneHighSurrogate, "c"])).toThrow(
    /not well-formed UTF-16/
  );
  expect(() => ChainObject.getCompositeKeyFromParts("idx", [loneLowSurrogate, "c"])).toThrow(
    /not well-formed UTF-16/
  );
  expect(() => ChainObject.getCompositeKeyFromParts(`id${loneHighSurrogate}x`, ["a"])).toThrow(
    /not well-formed UTF-16/
  );
});

it("accepts a composite key part with a valid astral character", () => {
  // Given
  const astralChar = "a😀b"; // U+1F600 GRINNING FACE, a valid surrogate pair

  // When
  const key = ChainObject.getCompositeKeyFromParts("idx", [astralChar, "c"]);

  // Then
  expect(key).toEqual(`\u0000idx\u0000${astralChar}\u0000c\u0000`);
});

it("rejects composite key parts that only look like nested composite keys", () => {
  // Given
  const nul = "\u0000";
  const first = [`${nul}a${nul}`, `${nul}b${nul}${nul}${nul}c${nul}`];
  const second = [`${nul}a${nul}${nul}${nul}b${nul}`, `${nul}c${nul}`];

  // When & Then
  expect(() => ChainObject.getCompositeKeyFromParts("idx", first)).toThrow(/NUL/);
  expect(() => ChainObject.getCompositeKeyFromParts("idx", second)).toThrow(/NUL/);
  expect(() => ChainObject.getCompositeKeyFromParts("idx", [nul])).toThrow(/NUL/);
  expect(() => ChainObject.getCompositeKeyFromParts("idx", [`${nul}${nul}`])).toThrow(/NUL/);
  expect(() => ChainObject.joinKeyParts(first)).toThrow(/NUL/);
});

it("accepts a well-formed nested composite key as a part", () => {
  // Given
  const nested = ChainObject.getCompositeKeyFromParts("inner", ["1700000000000", "tx1"]);
  const nestedPart = NestedCompositeKeyPart.from(nested);

  // When
  const key = ChainObject.getCompositeKeyFromParts("outer", [nestedPart, "client|user"]);

  // Then
  expect(key).toEqual(`\u0000outer\u0000${nested}\u0000client|user\u0000`);
  expect(ChainObject.joinKeyParts([nestedPart, "x"])).toEqual(`${nested}\u0000x`);
  expect(() => NestedCompositeKeyPart.from("\u0000a\u0000\u0000b\u0000")).toThrow(/complete/);
});

it("allows $ only as the first character of a string key part", () => {
  expect(ChainObject.getStringKeyFromParts(["aaa", "$bb"])).toEqual("aaa$$bb");
  expect(ChainObject.getPartsFromStringKey("aaa$$bb")).toEqual(["aaa", "$bb"]);
  expect(ChainObject.getStringKeyFromParts(["a", "b_c"])).toEqual("a$b_c");
  expect(ChainObject.getPartsFromStringKey("a$b_c")).toEqual(["a", "b_c"]);
  expect(() => ChainObject.getStringKeyFromParts(["aaa$", "bb"])).toThrow(/first character/);
  expect(() => ChainObject.getStringKeyFromParts(["aa$a", "bb"])).toThrow(/first character/);
  expect(() => ChainObject.getStringKeyFromParts(["$a$$b", "$c"])).toThrow(/index 0 contains \$ after/);
  expect(() => ChainObject.getStringKeyFromParts(["$a", "$b$$c"])).toThrow(/index 1 contains \$ after/);
  expect(() => ChainObject.getStringKeyFromParts(["$$a"])).toThrow(/first character/);
  expect(ChainObject.getStringKeyFromParts(["a", "$", "b"])).toEqual("a$$$b");
  expect(ChainObject.getPartsFromStringKey("a$$$b")).toEqual(["a", "$", "b"]);
  expect(() => ChainObject.getStringKeyFromParts(["a\u0000b"])).toThrow(/NUL/);
});

it("round-trips empty string key parts via a sentinel", () => {
  expect(ChainObject.getStringKeyFromParts(["a", "", "b"])).toEqual("a$␀$b");
  expect(ChainObject.getPartsFromStringKey("a$␀$b")).toEqual(["a", "", "b"]);

  expect(ChainObject.getStringKeyFromParts(["a", ""])).toEqual("a$␀");
  expect(ChainObject.getPartsFromStringKey("a$␀")).toEqual(["a", ""]);

  expect(ChainObject.getStringKeyFromParts([""])).toEqual("␀");
  expect(ChainObject.getPartsFromStringKey("␀")).toEqual([""]);

  expect(ChainObject.getStringKeyFromParts(["", ""])).toEqual("␀$␀");
  expect(ChainObject.getPartsFromStringKey("␀$␀")).toEqual(["", ""]);

  // null and undefined are coerced to empty
  expect(ChainObject.getStringKeyFromParts(["a", undefined as unknown as string, "b"])).toEqual("a$␀$b");
  expect(ChainObject.getStringKeyFromParts(["a", null as unknown as string, "b"])).toEqual("a$␀$b");

  // empty parts coexist with $-prefixed parts
  expect(ChainObject.getStringKeyFromParts(["", "$b"])).toEqual("␀$$b");
  expect(ChainObject.getPartsFromStringKey("␀$$b")).toEqual(["", "$b"]);

  expect(ChainObject.getStringKeyFromParts(["$a", ""])).toEqual("$a$␀");
  expect(ChainObject.getPartsFromStringKey("$a$␀")).toEqual(["$a", ""]);

  // the sentinel character itself is rejected as a normal part value
  expect(() => ChainObject.getStringKeyFromParts(["␀"])).toThrow(/empty-part sentinel/);
  expect(() => ChainObject.getStringKeyFromParts(["a", "␀"])).toThrow(/empty-part sentinel/);
});

it("rejects a NUL character in a joined query prefix", () => {
  expect(ChainObject.joinKeyParts(["a", "b_c", null])).toEqual("a\u0000b_c\u0000");
  expect(() => ChainObject.joinKeyParts(["a\u0000b", "c"])).toThrow(/NUL/);
});

it("rejects an invalid Base58 string with InvalidCompositeKeyError", () => {
  // Given
  const invalidBase58 = "0OIl"; // "0", "O", "I", "l" are not part of the Base58 alphabet

  // When & Then
  expect(() => ChainObject.decodeFromBase58(invalidBase58)).toThrow(InvalidCompositeKeyError);
});

it("rejects an unpaired UTF-16 surrogate instead of replacing it when encoding to Base58", () => {
  // Given
  const unpairedSurrogate = "a\uD800b";

  // When & Then
  expect(() => ChainObject.encodeToBase58(unpairedSurrogate)).toThrow(InvalidCompositeKeyError);
});

it("rejects malformed UTF-8 bytes instead of replacing them when decoding from Base58", () => {
  // Given
  const malformedUtf8 = bs58.encode(Buffer.from([0xff]));

  // When & Then
  expect(() => ChainObject.decodeFromBase58(malformedUtf8)).toThrow(InvalidCompositeKeyError);
});

it("keeps a leading byte order mark across a Base58 round trip", () => {
  // Given
  const withBom = "﻿x";

  // When
  const roundTripped = ChainObject.decodeFromBase58(ChainObject.encodeToBase58(withBom));

  // Then
  expect(roundTripped).toEqual(withBom);
});

it("should use custom serializers while constructing composite key", () => {
  // Given
  const bigNumStr = "730750818665451215712927172538123444058715062271"; // MAX_SAFE_INTEGER^3
  const bigNum = new BigNumber(bigNumStr);
  expect(bigNum.toString()).toEqual(expect.stringContaining("e+")); // by default converted to exp notation

  const dto = new TestClass(bigNum, "legendary");

  const expectedKey = ["", TestClass.INDEX_KEY, bigNumStr, `category.legendary`, ""].join("\u0000");

  // When
  const key = dto.getCompositeKey();

  // Then
  expect(key).toEqual(expectedKey);
});

class TestClassWithManyInvalidFields extends ChainObject {
  static INDEX_KEY = "test-many-invalid-fields";
}
const MANY_INVALID_FIELD_COUNT = 100;
for (let i = 0; i < MANY_INVALID_FIELD_COUNT; i++) {
  IsNotEmpty()(TestClassWithManyInvalidFields.prototype, `field${i}`);
}

it("should cap the combined message for an object with many invalid fields", async () => {
  // Given
  const obj = new TestClassWithManyInvalidFields();

  // When
  const failed = obj.validateOrReject();

  // Then
  await expect(failed).rejects.toThrow(/\.\.\. \(truncated\)$/);
  const error: Error = await failed.catch((e) => e);
  expect(error.message.length).toBeLessThan(4200);
});

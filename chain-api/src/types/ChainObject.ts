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
import bs58 from "bs58";
import { instanceToPlain } from "class-transformer";
import { ValidationError, validate } from "class-validator";
import "reflect-metadata";

import {
  ChainKeyMetadata,
  ValidationFailedError,
  deserialize,
  getOwnChainKeys,
  getValidationErrorMessages,
  joinValidationErrorMessages,
  serialize,
  stripUnknownProperties
} from "../utils";
import { ClassConstructor, Inferred } from "./dtos";

export class ObjectValidationFailedError extends ValidationFailedError {
  constructor(errors: ValidationError[]) {
    const messages = getValidationErrorMessages(errors);
    const messagesString = joinValidationErrorMessages(messages);
    super(`Object validation failed: ${messagesString}`, messages);
  }
}

export class InvalidCompositeKeyError extends ValidationFailedError {
  constructor(message: string) {
    super(message);
  }
}

export class NestedCompositeKeyPart {
  private constructor(public readonly value: string) {}

  public static from(value: string): NestedCompositeKeyPart {
    const nul = ChainObject.MIN_UNICODE_RUNE_VALUE;
    const segments = value.startsWith(nul) && value.endsWith(nul) ? value.slice(1, -1).split(nul) : [];
    if (segments.length === 0 || segments.some((segment) => segment.length === 0)) {
      throw new InvalidCompositeKeyError("nested composite key part is not a complete composite key");
    }
    return new NestedCompositeKeyPart(value);
  }
}

export abstract class ChainObject {
  public static MIN_UNICODE_RUNE_VALUE = "\u0000";

  public static MAX_UNICODE_RUNE_VALUE = "\u{10FFFF}";

  public static COMPOSITEKEY_NS = "\x00";

  // Example Composite is Org$User|TokenKey1$TokenKey2$TokenKey3|SomeOtherKey
  public static ID_SPLIT_CHAR = "$";

  public static ID_SUB_SPLIT_CHAR = "|";

  public serialize(): string {
    return serialize(this);
  }

  public validate(): Promise<ValidationError[]> {
    return validate(this);
  }

  async validateOrReject(): Promise<void> {
    const validationErrors = await this.validate();

    if (validationErrors.length) {
      throw new ObjectValidationFailedError(validationErrors);
    }
  }

  public toPlainObject(): Record<string, unknown> {
    return instanceToPlain(this);
  }

  public copy(): this {
    // @ts-expect-error type conversion
    return ChainObject.deserialize<typeof this>(this.constructor, this.toPlainObject());
  }

  /**
   * Deserializes a stored value into a class instance, removing properties that are
   * not declared on the class. A persisted field is kept only when it has validator
   * metadata (for example an `@Allow` or `@IsOptional` decorator), `@ChainKey`
   * metadata, or is assigned by the zero-argument constructor; a bare TypeScript
   * field declaration alone may not retain its value.
   */
  public static deserialize<T>(
    constructor: ClassConstructor<Inferred<T, ChainObject>>,
    object: string | Record<string, unknown> | Record<string, unknown>[]
  ): T {
    const result = deserialize<T, ChainObject>(constructor, object);
    stripUnknownProperties(result as object);
    return result;
  }

  public getCompositeKey(): string {
    // eslint-disable-next-line @typescript-eslint/ban-ts-comment
    // @ts-ignore this is a way to access static property of current class
    const classIndexKey = this.__proto__.constructor.INDEX_KEY;

    if (classIndexKey === undefined) {
      throw new InvalidCompositeKeyError(
        `getCompositeKey failed because of no INDEX_KEY on ${serialize(this)}`
      );
    }

    const target = Object.getPrototypeOf(this);
    const fields: ChainKeyMetadata[] = getOwnChainKeys(target);

    const plain = instanceToPlain(this);
    const keyParts = fields
      .sort((a, b) => a.position - b.position)
      .map((field) => {
        const key = field.key.toString();
        const value = typeof this[key]?.toStringKey === "function" ? this[key]?.toStringKey() : plain[key];
        return field.nestedCompositeKey ? NestedCompositeKeyPart.from(String(value)) : value;
      });

    return ChainObject.getCompositeKeyFromParts(classIndexKey, keyParts);
  }

  public static getCompositeKeyFromParts(indexKey: string, parts: unknown[]): string {
    if (indexKey.length === 0) {
      throw new InvalidCompositeKeyError("index key must not be empty");
    }
    const index = ChainObject.rejectEmbeddedNul(indexKey, "index key");
    let compositeKey = ChainObject.COMPOSITEKEY_NS + index + ChainObject.MIN_UNICODE_RUNE_VALUE;

    for (const part of parts) {
      const text = ChainObject.keyPartToString(part);
      compositeKey = compositeKey + text + ChainObject.MIN_UNICODE_RUNE_VALUE;
    }

    return compositeKey;
  }

  public static keyPartToString(part: unknown): string {
    if (part instanceof NestedCompositeKeyPart) {
      return part.value;
    }
    if (
      part === null ||
      part === undefined ||
      typeof part === "object" ||
      !(typeof part["toString"] === "function")
    ) {
      throw new InvalidCompositeKeyError(`Invalid key part ${String(part)}`);
    }
    return ChainObject.rejectEmbeddedNul(String(part), "key part");
  }

  public static joinKeyParts(parts: readonly unknown[]): string {
    return parts
      .map((part) => {
        if (part === null || part === undefined) {
          return "";
        }
        return ChainObject.keyPartToString(part);
      })
      .join(ChainObject.MIN_UNICODE_RUNE_VALUE);
  }

  public static LONE_SURROGATE_PATTERN =
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

  public static rejectEmbeddedNul(text: string, label: string): string {
    if (text.includes(ChainObject.MIN_UNICODE_RUNE_VALUE)) {
      throw new InvalidCompositeKeyError(`${label} contains a NUL character`);
    }
    if (text.includes(ChainObject.MAX_UNICODE_RUNE_VALUE)) {
      throw new InvalidCompositeKeyError(`${label} contains a reserved Fabric range sentinel character`);
    }
    if (ChainObject.LONE_SURROGATE_PATTERN.test(text)) {
      throw new InvalidCompositeKeyError(`${label} is not well-formed UTF-16: it contains a lone surrogate`);
    }
    return text;
  }

  /** True when a string key part has "$" anywhere after its first character. */
  public static hasSplitCharAfterFirst(text: string): boolean {
    return text.indexOf(ChainObject.ID_SPLIT_CHAR, 1) !== -1;
  }

  static readonly EMPTY_KEY_SENTINEL = "␀";

  public static getStringKeyFromParts(parts: string[]): string {
    // "$" may be the first character of a part. "aaa" + "$bb" is "aaa$$bb".
    // Any later "$" in the part is rejected, including in a part that starts with "$", so
    // "aaa$" + "bb" and "$a$$b" + "$c" cannot produce the same string as other parts.
    // An empty part is encoded as EMPTY_KEY_SENTINEL (U+2400) so the round-trip is unambiguous.
    const texts = parts.map((part, index) => {
      const text = part === null || part === undefined ? "" : String(part);
      if (text === ChainObject.EMPTY_KEY_SENTINEL) {
        throw new InvalidCompositeKeyError(
          `string key part at index ${index} collides with the empty-part sentinel`
        );
      }
      if (text.length === 0) {
        return ChainObject.EMPTY_KEY_SENTINEL;
      }
      if (text.includes(ChainObject.MIN_UNICODE_RUNE_VALUE)) {
        throw new InvalidCompositeKeyError(`string key part at index ${index} contains a NUL character`);
      }
      if (ChainObject.hasSplitCharAfterFirst(text)) {
        throw new InvalidCompositeKeyError(
          `string key part at index ${index} contains $ after its first character`
        );
      }
      return text;
    });
    return texts.join(ChainObject.ID_SPLIT_CHAR);
  }

  public static getPartsFromStringKey(stringKey: string): string[] {
    const raw = stringKey.split(ChainObject.ID_SPLIT_CHAR);
    const parts: string[] = [];
    for (let i = 0; i < raw.length; i++) {
      if (raw[i] === "" && i + 1 < raw.length) {
        parts.push(`${ChainObject.ID_SPLIT_CHAR}${raw[i + 1]}`);
        i += 1;
      } else {
        parts.push(raw[i]);
      }
    }
    return parts.map((p) => (p === ChainObject.EMPTY_KEY_SENTINEL ? "" : p));
  }

  public static getEncodableStringKeyFromParts(parts: string[]): string {
    parts.forEach((part, index) => {
      if (part.includes(ChainObject.MIN_UNICODE_RUNE_VALUE)) {
        const msg = `Invalid part with UTF-0 at index ${index} passed to getEncodableStringKeyFromParts}`;
        throw new InvalidCompositeKeyError(msg);
      }
    });
    return parts.join(ChainObject.MIN_UNICODE_RUNE_VALUE);
  }

  public static getPartsFromEncodableStringKey(stringKey: string, expectedParts: number): string[] {
    const parts = stringKey.split(ChainObject.MIN_UNICODE_RUNE_VALUE);
    if (parts.length !== expectedParts) {
      const msg = `Expected ${expectedParts} parts, got ${parts.length} parts in getPartsFromEncodableStringKey`;
      throw new InvalidCompositeKeyError(msg);
    }
    return parts;
  }

  public static encodeToBase58(stringKey: string): string {
    try {
      encodeURIComponent(stringKey);
    } catch (e) {
      throw new InvalidCompositeKeyError(`Invalid key to encode to Base58: ${(e as Error).message}`);
    }
    const buffer = Buffer.from(stringKey);
    return bs58.encode(buffer);
  }

  public static decodeFromBase58(base58String: string): string {
    let decoded: Uint8Array;
    try {
      decoded = bs58.decode(base58String);
    } catch (e) {
      throw new InvalidCompositeKeyError(`Invalid Base58 string: ${(e as Error).message}`);
    }
    try {
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(decoded);
    } catch (e) {
      throw new InvalidCompositeKeyError(`Invalid Base58 string: ${(e as Error).message}`);
    }
  }
}

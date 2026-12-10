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
import BigNumber from "bignumber.js";
import { Transform, Type } from "class-transformer";
import { IsArray, IsIn, ValidateBy, ValidationOptions, buildMessage } from "class-validator";
import "reflect-metadata";

import { ValidationFailedError } from "../utils";
import {
  BIG_NUMBER_STRING_MAX_LENGTH,
  BigNumberIsNotInfinity,
  BigNumberIsNotNaN,
  BigNumberIsNotTooLong,
  BigNumberIsPositiveInfinityOrFinite,
  IsBigNumber,
  fixedNotationLength,
  isBigNumberInstance
} from "./decorators";

type ClassConstructor<Signature = unknown[]> = {
  new (args: Signature): unknown;
};

export function ApplyConstructor<ClassInstance, ConstructorSignature, SerializedType>(
  Constructor: ClassConstructor<ConstructorSignature>,
  fromTransformer: (propertyValue: SerializedType) => ClassInstance,
  toTransformer: (classInstance: ClassInstance) => SerializedType
) {
  return function Wrapper() {
    const type = Type(() => Constructor);

    const from = Transform(({ value }) => fromTransformer(value), {
      toClassOnly: true
    });

    const to = Transform(({ value }) => toTransformer(value), {
      toPlainOnly: true
    });

    // eslint-disable-next-line @typescript-eslint/ban-types
    return function (target: Object, propertyKey: string | symbol) {
      type(target, propertyKey);
      from(target, propertyKey);
      to(target, propertyKey);
    };
  };
}

// create BigNumber object only if we have proper input that matches .toFixed()
const parseBigNumber = (value: unknown): unknown => {
  if (typeof value === "string") {
    // Leave exponent form and over-long digit strings unchanged so validation fails
    // before BigNumber expands them.
    if (/[eE]/.test(value) || value.length > BIG_NUMBER_STRING_MAX_LENGTH) {
      return value;
    }
    const bn = new BigNumber(value);
    return bn.toFixed() === value ? bn : value;
  } else {
    // Only canonical decimal strings are accepted as wire input. Keep non-string
    // values (including object representations of BigNumber state) unchanged so the
    // string bounds cannot be bypassed and validation rejects them.
    return value;
  }
};

// Serialize a BigNumber field to its fixed-notation string. null and undefined pass
// through so optional fields stay absent, and a string passes through unchanged (it may
// be a non-canonical value that parseBigNumber left unconverted for validation to reject).
// A raw Number is rejected with a validation error, because its toFixed() would round
// without a precision argument instead of reporting the loss of precision. A finite value
// whose fixed notation is longer than the parser accepts is rejected too, so it cannot be
// signed or sent when validation is skipped.
const serializeBigNumber = (value: unknown, key: string | undefined): unknown => {
  if (value === null || value === undefined || typeof value === "string") {
    return value;
  }
  if (!isBigNumberInstance(value)) {
    throw new ValidationFailedError(
      `Field "${key ?? "unknown"}" must be a BigNumber, received ${typeof value}. ` +
        `Construct a BigNumber from a decimal string for exact values.`
    );
  }
  if (value.isFinite()) {
    const length = fixedNotationLength(value);
    if (length > BIG_NUMBER_STRING_MAX_LENGTH) {
      throw new ValidationFailedError(
        `Field "${key ?? "unknown"}" has ${length} characters in fixed notation, ` +
          `more than the ${BIG_NUMBER_STRING_MAX_LENGTH} allowed. ` +
          `Use a value whose fixed notation fits in ${BIG_NUMBER_STRING_MAX_LENGTH} characters.`
      );
    }
  }
  return value.toFixed();
};

export const BigNumberProperty = (opts?: { allowInfinity: boolean }) => {
  const from = Transform(({ value }) => parseBigNumber(value), {
    toClassOnly: true
  });

  // Reject any non-null value that is not a BigNumber, so a raw Number (whose toFixed()
  // rounds fractional values without a precision argument) cannot be silently serialized
  // as a different value. Callers must construct a BigNumber from a decimal string.
  const to = Transform(({ value, key }) => serializeBigNumber(value, key), {
    toPlainOnly: true
  });

  // eslint-disable-next-line @typescript-eslint/ban-types
  return function (target: Object, propertyKey) {
    from(target, propertyKey);
    to(target, propertyKey);

    IsBigNumber()(target, propertyKey);
    BigNumberIsNotNaN()(target, propertyKey);
    BigNumberIsNotTooLong()(target, propertyKey);
    if (!opts?.allowInfinity) {
      BigNumberIsNotInfinity()(target, propertyKey);
    } else {
      BigNumberIsPositiveInfinityOrFinite()(target, propertyKey);
    }
  };
};

export const BigNumberArrayProperty = (opts?: { allowInfinity: boolean }) => {
  // The element type is declared for schema generation only. class-transformer would build
  // object elements into BigNumbers from their internal state before this transform runs,
  // so parse the original input elements instead of the value it constructed.
  const type = Type(() => BigNumber);

  // Leave non-array input unchanged so IsArray() reports it, instead of throwing in .map().
  const from = Transform(
    ({ obj, key }) => {
      const raw = (obj as Record<string, unknown>)[key];
      return Array.isArray(raw) ? raw.map((element) => parseBigNumber(element)) : raw;
    },
    { toClassOnly: true }
  );

  // Reject any non-null element that is not a BigNumber, so a raw Number (whose toFixed()
  // rounds fractional values without a precision argument) cannot be silently serialized
  // as a different value. Callers must construct BigNumbers from decimal strings.
  const to = Transform(
    ({ value, key }) =>
      Array.isArray(value) ? value.map((element) => serializeBigNumber(element, key)) : value,
    { toPlainOnly: true }
  );

  // eslint-disable-next-line @typescript-eslint/ban-types
  return function (target: Object, propertyKey: string) {
    type(target, propertyKey);
    from(target, propertyKey);
    to(target, propertyKey);

    IsArray()(target, propertyKey);
    IsBigNumber({ each: true })(target, propertyKey);
    BigNumberIsNotNaN({ each: true })(target, propertyKey);
    BigNumberIsNotTooLong({ each: true })(target, propertyKey);
    if (!opts?.allowInfinity) {
      BigNumberIsNotInfinity({ each: true })(target, propertyKey);
    } else {
      BigNumberIsPositiveInfinityOrFinite({ each: true })(target, propertyKey);
    }
  };
};

/*
 * Mark this field has enum value. Works only for standard enums (numbers as values).
 */
export function EnumProperty(enumType: object, validationOptions?: ValidationOptions) {
  // enum obj contains reverse mappings: {"0":"Use", ...,"Use":0, ...}
  const keysAndValues = Object.values(enumType);
  const values = keysAndValues.filter((v) => typeof v === "number").sort();
  const mappingInfo = values.map((v) => `${v} - ${enumType[v]}`).join(", ");

  return ValidateBy(
    {
      name: "enumProperty",
      constraints: [values, enumType, mappingInfo], // enumType and mappingInfo is added here to use this information outside this lib
      validator: {
        validate: (value, args) => {
          const possibleValues = args?.constraints[0];
          return !Array.isArray(possibleValues) || possibleValues.some((v) => v === value);
        },
        defaultMessage: buildMessage(
          (prefix) =>
            `${prefix}$property must be one of the following values: $constraint1, where $constraint3`,
          validationOptions
        )
      }
    },
    validationOptions
  );
}

/*
 * Mark this field has enum value. Works only for string enums (strings as values).
 */
export function StringEnumProperty(enumType: object, validationOptions?: ValidationOptions) {
  const values = Object.values(enumType).sort();
  return IsIn(values, validationOptions);
}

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

import {
  BIG_NUMBER_STRING_MAX_LENGTH,
  BigNumberIsNotInfinity,
  BigNumberIsNotNaN,
  BigNumberIsNotTooLong,
  BigNumberIsPositiveInfinityOrFinite,
  IsBigNumber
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

export const BigNumberProperty = (opts?: { allowInfinity: boolean }) => {
  const from = Transform(({ value }) => parseBigNumber(value), {
    toClassOnly: true
  });

  // Only convert a value that is already a BigNumber, so a raw Number (whose toFixed()
  // rounds fractional values without a precision argument) is kept as-is and fails
  // validation instead of being silently serialized as a different value.
  const to = Transform(({ value }) => (BigNumber.isBigNumber(value) ? value.toFixed() : value), {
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
  const type = Type(() => BigNumber);

  // Leave non-array input unchanged so IsArray() reports it, instead of throwing in .map().
  const from = Transform(
    ({ value }) => (Array.isArray(value) ? value.map((element) => parseBigNumber(element)) : value),
    { toClassOnly: true }
  );

  // Only convert elements that are already BigNumbers, so a raw Number (whose toFixed()
  // rounds fractional values without a precision argument) is kept as-is and fails validation
  // instead of being silently serialized as a different value.
  const to = Transform(
    ({ value }) =>
      Array.isArray(value)
        ? value.map((element) => (BigNumber.isBigNumber(element) ? element.toFixed() : element))
        : value,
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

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
import { Transform, TransformOptions } from "class-transformer";
import { ValidationArguments, ValidationOptions, registerDecorator, validateSync } from "class-validator";

import { NotImplementedError } from "../utils/error";
import { getValidationErrorMessages } from "../utils/getValidationErrorMessages";
import { PERMISSIVE_VALIDATION_OPTIONS } from "../utils/validationOptions";

export function IsWholeNumber(property: string, validationOptions?: ValidationOptions) {
  return function (object: Record<string, unknown>, propertyName: string): void {
    registerDecorator({
      name: "isWholeNumber",
      target: object.constructor,
      propertyName,
      constraints: [property],
      options: validationOptions,
      validator: {
        validate(value: Record<string, unknown>, args: ValidationArguments) {
          const [relatedPropertyName] = args.constraints;
          const relatedValue = args.object[relatedPropertyName];

          if (
            typeof relatedValue !== "number" &&
            (typeof relatedValue !== "string" || relatedValue.trim() === "")
          ) {
            return false;
          }

          const num = Number(relatedValue);

          return Number.isFinite(num) && num - Math.floor(num) === 0;
        }
      }
    });
  };
}

export function IsDifferentValue(property: string, validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string): void {
    registerDecorator({
      name: "IsDifferentValue",
      target: object.constructor,
      propertyName,
      constraints: [property],
      options: validationOptions,
      validator: {
        validate(value: Record<string, unknown>, args: ValidationArguments) {
          const [relatedPropertyName] = args.constraints;
          const relatedValue = args.object[relatedPropertyName];
          if (
            (typeof value !== "string" && value !== undefined) ||
            (typeof relatedValue !== "string" && relatedValue !== undefined)
          ) {
            throw new NotImplementedError("IsDifferentValue only works with string or undefined");
          }
          return value !== relatedValue;
        }
      }
    });
  };
}

export function ArrayUniqueConcat(property: string, validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string): void {
    registerDecorator({
      name: "ArrayUniqueConcat",
      target: object.constructor,
      propertyName,
      constraints: [property],
      options: validationOptions,
      validator: {
        validate(value: unknown[], args: ValidationArguments) {
          const [relatedPropertyName] = args.constraints;
          const relatedValue = args.object[relatedPropertyName];

          // Cannot have tokens duplicated between from or to, or within the from or to itself
          const totalUniques = new Set(relatedValue.concat(value)).size;

          return totalUniques === relatedValue.length + value.length;
        }
      }
    });
  };
}

export function ArrayUniqueObjects(property: string, validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string): void {
    registerDecorator({
      name: "ArrayUniqueObjects",
      target: object.constructor,
      propertyName,
      constraints: [property],
      options: validationOptions,
      validator: {
        validate(value: unknown[]): boolean {
          if (Array.isArray(value)) {
            const propertyValues = value.map((v) => (typeof v === "object" && !!v ? v[property] : undefined));
            return new Set(propertyValues).size === value.length;
          }
          return false;
        },
        defaultMessage(args: ValidationArguments): string {
          return `${args.property} must not contains duplicate entry for ${args.constraints[0]}`;
        }
      }
    });
  };
}

// Longest decimal string accepted on the wire. Kept in sync with the in-memory
// bound below so a finite BigNumber can always round-trip back from its serialized form.
export const BIG_NUMBER_STRING_MAX_LENGTH = 256;

// Length of a finite BigNumber's fixed notation, computed from its exponent and
// decimal places without materializing the string. Calling toFixed() on a value
// such as 1e1000000 would expand it to a million-character string first, so we
// measure the magnitude and precision directly.
export function fixedNotationLength(b: BigNumber): number {
  const exponent = b.e ?? 0;
  const decimals = b.decimalPlaces() ?? 0;
  const integerDigits = exponent >= 0 ? exponent + 1 : 1;
  const sign = b.isNegative() ? 1 : 0;
  const decimalPart = decimals > 0 ? decimals + 1 : 0;
  return sign + integerDigits + decimalPart;
}

function fixedNotationSuggestion(value: unknown): string {
  if (typeof value !== "string" && typeof value !== "number") {
    return "";
  }
  if (typeof value === "string") {
    if (value.length > BIG_NUMBER_STRING_MAX_LENGTH) {
      return "";
    }
    const exponent = /e([+-]?\d+)\s*$/i.exec(value);
    if (exponent !== null && Math.abs(Number(exponent[1])) > 20) {
      return "";
    }
  }
  const bn = new BigNumber(value);
  if (!bn.isFinite() || bn.toFixed().length > BIG_NUMBER_STRING_MAX_LENGTH) {
    return "";
  }
  return ` (valid value: ${bn.toFixed()})`;
}

// BigNumber.isBigNumber() trusts the _isBigNumber marker alone, so a plain object such as
// {"_isBigNumber": true} passes it and then fails on the first method call. Also require
// the methods validation and serialization use; JSON input cannot carry functions.
export function isBigNumberInstance(value: unknown): value is BigNumber {
  if (!BigNumber.isBigNumber(value)) {
    return false;
  }
  const candidate = value as unknown as Record<string, unknown>;
  return ["toFixed", "isFinite", "isNaN", "isGreaterThan", "decimalPlaces"].every(
    (method) => typeof candidate[method] === "function"
  );
}

export function IsBigNumber(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: "IsBigNumber",
      target: object.constructor,
      propertyName,
      options: validationOptions,
      validator: {
        validate(value: unknown) {
          return isBigNumberInstance(value);
        },
        defaultMessage(args: ValidationArguments) {
          const suggestion = fixedNotationSuggestion(args.value);

          return (
            `${args.property} should be a stringified number with fixed notation (not an exponential notation) ` +
            `and no trailing zeros in decimal part${suggestion}`
          );
        }
      }
    });
  };
}

function validateBigNumberOrIgnore(obj: unknown, fn: (bn: BigNumber) => boolean): boolean {
  if (isBigNumberInstance(obj)) {
    return fn(obj);
  } else {
    return true;
  }
}

export function BigNumberIsPositive(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    IsBigNumber(validationOptions)(object, propertyName);
    registerDecorator({
      name: "BigNumberIsPositive",
      target: object.constructor,
      propertyName,
      options: validationOptions,
      validator: {
        validate(value: unknown) {
          // Play against bignumber.js isPositive(), which is true for +0.
          // Rejecting zero makes this name less ambiguous: positive means greater than zero.
          // A field that allows zero uses BigNumberIsNotNegative.
          return validateBigNumberOrIgnore(value, (b) => b.isGreaterThan(0));
        },
        defaultMessage(args: ValidationArguments) {
          // here you can provide default error message if validation failed
          return `${args.property} must be positive but is ${args.value?.toString() ?? args.value}`;
        }
      }
    });
  };
}

export function BigNumberIsNotInfinity(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    IsBigNumber(validationOptions)(object, propertyName);
    registerDecorator({
      name: "BigNumberIsNotInfinity",
      target: object.constructor,
      propertyName,
      options: validationOptions,
      validator: {
        validate(value: unknown) {
          return validateBigNumberOrIgnore(value, (b) => b.isFinite());
        },
        defaultMessage(args: ValidationArguments) {
          // here you can provide default error message if validation failed
          return `${args.property} must be finite BigNumber but is ${args.value?.toString() ?? args.value}`;
        }
      }
    });
  };
}

export function BigNumberIsNotNaN(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: "BigNumberIsNotNaN",
      target: object.constructor,
      propertyName,
      options: validationOptions,
      validator: {
        validate(value: unknown) {
          return validateBigNumberOrIgnore(value, (b) => !b.isNaN());
        },
        defaultMessage(args: ValidationArguments) {
          return `${args.property} must not be NaN`;
        }
      }
    });
  };
}

export function BigNumberIsNotTooLong(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: "BigNumberIsNotTooLong",
      target: object.constructor,
      propertyName,
      options: validationOptions,
      validator: {
        validate(value: unknown) {
          return validateBigNumberOrIgnore(
            value,
            (b) => fixedNotationLength(b) <= BIG_NUMBER_STRING_MAX_LENGTH
          );
        },
        defaultMessage(args: ValidationArguments) {
          return (
            `${args.property} must serialize to no more than ${BIG_NUMBER_STRING_MAX_LENGTH} characters ` +
            `in fixed notation`
          );
        }
      }
    });
  };
}

export function BigNumberIsPositiveInfinityOrFinite(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: "BigNumberIsPositiveInfinityOrFinite",
      target: object.constructor,
      propertyName,
      options: validationOptions,
      validator: {
        validate(value: unknown) {
          return validateBigNumberOrIgnore(value, (b) => b.isFinite() || b.isPositive());
        },
        defaultMessage(args: ValidationArguments) {
          return `${args.property} must be a finite number or positive infinity but is ${
            args.value?.toString() ?? args.value
          }`;
        }
      }
    });
  };
}

export function BigNumberIsNotNegative(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    IsBigNumber(validationOptions)(object, propertyName);
    registerDecorator({
      name: "BigNumberIsNotNegative",
      target: object.constructor,
      propertyName,
      options: validationOptions,
      validator: {
        validate(value: unknown) {
          return validateBigNumberOrIgnore(value, (b) => !b.isNegative());
        },
        defaultMessage(args: ValidationArguments) {
          // here you can provide default error message if validation failed
          return `${args.property} must be non-negative BigNumber but is ${
            args.value?.toString() ?? args.value
          }`;
        }
      }
    });
  };
}

export function BigNumberIsInteger(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    IsBigNumber(validationOptions)(object, propertyName);
    registerDecorator({
      name: "BigNumberIsInteger",
      target: object.constructor,
      propertyName,
      options: validationOptions,
      validator: {
        validate(value: unknown) {
          return validateBigNumberOrIgnore(value, (b) => b.isInteger());
        },
        defaultMessage(args: ValidationArguments) {
          // here you can provide default error message if validation failed
          return `${args.property} must be integer BigNumber but is ${args.value?.toString() ?? args.value}`;
        }
      }
    });
  };
}

export function BigNumberIsIntegerOrInfinity(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    IsBigNumber(validationOptions)(object, propertyName);
    registerDecorator({
      name: "BigNumberIsIntegerOrInfinity",
      target: object.constructor,
      propertyName,
      options: validationOptions,
      validator: {
        validate(value: unknown) {
          return validateBigNumberOrIgnore(value, (b) => b.isInteger() || !b.isFinite());
        },
        defaultMessage(args: ValidationArguments) {
          return `${args.property} must be an integer BigNumber or Infinity but is ${
            args.value?.toString() ?? args.value
          }`;
        }
      }
    });
  };
}

export function IsStringOrNumber(maxStringLength?: number, validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: "IsStringOrNumber",
      target: object.constructor,
      propertyName,
      constraints: [maxStringLength],
      options: validationOptions,
      validator: {
        validate(value: unknown, args: ValidationArguments) {
          const [maxLength] = args.constraints;
          if (typeof value === "string") {
            return maxLength === undefined || value.length <= maxLength;
          }
          return typeof value === "number" && Number.isFinite(value);
        },
        defaultMessage(args: ValidationArguments) {
          const [maxLength] = args.constraints;
          const lengthConstraint = maxLength === undefined ? "" : ` no longer than ${maxLength} characters`;
          return `${args.property} must be a finite number or a string${lengthConstraint}`;
        }
      }
    });
  };
}

/**
 * Nested validation that checks declared fields only and allows extra properties.
 * Use instead of `@ValidateNested` when a nested value type must stay compatible with
 * payloads that include undeclared fields (strict DTO whitelist still applies to the parent).
 */
export function ValidateNestedAllowUnknown(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string): void {
    // Filled by validate() for a failing value, so defaultMessage() can reuse the nested errors
    // instead of validating the subtree again. Weakly keyed, so it never keeps a request alive.
    const failedErrors = new WeakMap<object, ReturnType<typeof validateSync>>();

    registerDecorator({
      name: "validateNestedAllowUnknown",
      target: object.constructor,
      propertyName,
      options: validationOptions,
      validator: {
        validate(value: unknown) {
          if (value == null || typeof value !== "object") {
            return false;
          }
          const errors = validateSync(value, PERMISSIVE_VALIDATION_OPTIONS);
          if (errors.length > 0) {
            failedErrors.set(value, errors);
          }
          return errors.length === 0;
        },
        defaultMessage(args: ValidationArguments) {
          const cachedErrors =
            args.value != null && typeof args.value === "object" ? failedErrors.get(args.value) : undefined;
          const errors =
            cachedErrors ??
            (args.value != null && typeof args.value === "object"
              ? validateSync(args.value, PERMISSIVE_VALIDATION_OPTIONS)
              : []);
          const messages = getValidationErrorMessages(errors);
          return messages.length ? messages.join(", ") : `${args.property} nested validation failed`;
        }
      }
    });
  };
}

/**
 * Counts nested object keys and array elements, stopping as soon as either the
 * depth or the running node count exceeds its budget, so an oversized or
 * deeply nested value is rejected without first walking all of it.
 */
function isWithinStructuralBudget(
  value: unknown,
  maxDepth: number,
  maxNodes: number,
  depth: number,
  counter: { nodes: number }
): boolean {
  if (value === null || typeof value !== "object") {
    return true;
  }
  if (depth > maxDepth) {
    return false;
  }
  // Count entries one at a time, so a wide object is rejected without first materializing
  // all of its values.
  const visit = (entry: unknown): boolean => {
    counter.nodes += 1;
    return (
      counter.nodes <= maxNodes && isWithinStructuralBudget(entry, maxDepth, maxNodes, depth + 1, counter)
    );
  };
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (!visit(entry)) {
        return false;
      }
    }
    return true;
  }
  const record = value as Record<string, unknown>;
  for (const key in record) {
    if (Object.prototype.hasOwnProperty.call(record, key) && !visit(record[key])) {
      return false;
    }
  }
  return true;
}

/**
 * Bounds the nesting depth and total field/element count of an object property.
 * Use on recursively-processed, caller-supplied records (e.g. EIP-712 `domain`/`types`)
 * so an oversized or deeply nested value is rejected before downstream processing
 * walks it.
 */
export function IsBoundedObject(maxDepth: number, maxNodes: number, validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string): void {
    registerDecorator({
      name: "isBoundedObject",
      target: object.constructor,
      propertyName,
      constraints: [maxDepth, maxNodes],
      options: validationOptions,
      validator: {
        validate(value: unknown, args: ValidationArguments) {
          if (value === undefined) {
            return true;
          }
          const [depthLimit, nodeLimit] = args.constraints;
          return isWithinStructuralBudget(value, depthLimit, nodeLimit, 0, { nodes: 0 });
        },
        defaultMessage(args: ValidationArguments) {
          const [depthLimit, nodeLimit] = args.constraints;
          return (
            `${args.property} must not be nested deeper than ${depthLimit} levels ` +
            `or contain more than ${nodeLimit} fields or elements in total`
          );
        }
      }
    });
  };
}

/**
 * @description Decorator that conditionally includes/excludes a property during serialization/deserialization
 * based on a condition function that evaluates other properties of the object.
 *
 * @param condition - Function that receives the object and returns true if the property should be included
 * @param transformOptions - Optional class-transformer options
 *
 * @example
 * ```typescript
 * class MyClass {
 *   @SerializeIf(o => !o.publicKeys || o.publicKeys.length === 0)
 *   public publicKey?: string;
 *
 *   @SerializeIf(o => !o.publicKey)
 *   public publicKeys?: string[];
 * }
 * ```
 */
export function SerializeIf(condition: (obj: any) => boolean, transformOptions?: TransformOptions) {
  return Transform(({ value, obj }) => {
    return condition(obj) ? value : undefined;
  }, transformOptions);
}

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
import { UserAlias } from "@gala-chain/api";
import BigNumber from "bignumber.js";
import { plainToInstance } from "class-transformer";

export function alias(id: string): UserAlias {
  return id as UserAlias;
}

/**
 * Creates an independent deep copy of a fixture seed, preserving BigNumber
 * values and the prototypes of nested class instances. Used so factories never
 * hand out a shared mutable object.
 */
function deepCopy<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => deepCopy(item)) as unknown as T;
  }
  if (value instanceof BigNumber) {
    return new BigNumber(value) as unknown as T;
  }
  if (value !== null && typeof value === "object") {
    const copy = Object.create(Object.getPrototypeOf(value)) as Record<string, unknown>;
    for (const key of Object.keys(value)) {
      copy[key] = deepCopy((value as Record<string, unknown>)[key]);
    }
    return copy as T;
  }
  return value;
}

export interface ClassConstructor<T> {
  new (...args: unknown[]): T;
}
type NonFunctionPropertyNames<T> = {
  [K in keyof T]: T[K] extends (...args: never[]) => unknown ? never : K;
}[keyof T];
export type NonFunctionProperties<T> = Pick<T, NonFunctionPropertyNames<T>>;

/**
 * Function type for creating instances with optional property overrides.
 *
 * @template T - The target class type
 * @param override - Optional function to modify properties before instance creation
 * @returns Instance of type T
 */
type CreateInstanceFn<T> = (override?: (plain: NonFunctionProperties<T>) => NonFunctionProperties<T>) => T;

/**
 * Creates a function which builds and instance from plain object and optional
 * override function to alter values in target.
 *
 * @param cls Target class, which instance is going to be returned
 * @param plain source plain object
 */
export function createInstanceFn<T>(
  cls: ClassConstructor<T>,
  plain: NonFunctionProperties<T>
): CreateInstanceFn<T> {
  return (override) => {
    const copy = deepCopy(plain);
    return plainToInstance<T, NonFunctionProperties<T>>(cls, !override ? copy : override(copy)) as T;
  };
}

/**
 * Creates a factory function that returns a copy of the provided object.
 *
 * @template T - Object type extending Record<string, unknown>
 * @param t - Object to return from the factory function
 * @returns Factory function that returns the object
 *
 * @example
 * ```typescript
 * const factory = createPlainFn({ name: "test", value: 123 });
 * const obj = factory(); // { name: "test", value: 123 }
 * ```
 */
export function createPlainFn<T extends Record<string, unknown>>(t: T): () => T {
  return () => deepCopy(t);
}

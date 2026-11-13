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
import "reflect-metadata";

import { ValidationFailedError } from "./error";

export interface ChainKeyConfig {
  position: number;
  nestedCompositeKey?: boolean;
}

export interface ChainKeyMetadata extends ChainKeyConfig {
  key: string;
}

export function ChainKey(chainKeyConfig: ChainKeyConfig): PropertyDecorator {
  return (target, key) => {
    // Static members decorate the constructor, but key resolution only walks
    // instance prototypes, so metadata stored here would never be applied.
    if (typeof target === "function") {
      throw new ValidationFailedError(`@ChainKey cannot be applied to static property ${String(key)}`);
    }

    // Key resolution and serialization read fields by their string property
    // name, so a symbol-keyed property would be read through an unrelated
    // string-named property instead of the field it was declared on.
    if (typeof key === "symbol") {
      throw new ValidationFailedError(`@ChainKey cannot be applied to symbol-keyed property ${String(key)}`);
    }

    const fields: ChainKeyMetadata[] = Reflect.getOwnMetadata("galachain:chainkey", target) || [];

    const existingField = fields.find((field) => field.position === chainKeyConfig.position);

    if (existingField !== undefined) {
      throw new ValidationFailedError(
        `@ChainKey position ${chainKeyConfig.position} is declared by both ` +
          `${String(existingField.key)} and ${String(key)}`
      );
    }

    fields.push({ key, ...chainKeyConfig });
    Reflect.defineMetadata("galachain:chainkey", fields, target);
  };
}

/**
 * Resolves the @ChainKey fields that identify an object, walking the whole
 * prototype chain so that keys declared on parent classes are kept for
 * subclass instances. A subclass declaration overrides an inherited one for
 * the same property. The result is sorted by position; two different
 * properties claiming the same position are rejected.
 *
 * @param prototype the instance prototype to resolve keys from, e.g. the value
 *   returned by `Object.getPrototypeOf(instance)`
 */
export function getChainKeys(prototype: object | null): ChainKeyMetadata[] {
  const byKey = new Map<string, ChainKeyMetadata>();

  // Walk from the most-derived prototype up to the base; the first declaration
  // seen for a property wins, so a subclass overrides its parent.
  let proto = prototype;
  while (proto && proto !== Object.prototype) {
    const fields: ChainKeyMetadata[] = Reflect.getOwnMetadata("galachain:chainkey", proto) || [];
    for (const field of fields) {
      const name = String(field.key);
      if (!byKey.has(name)) {
        byKey.set(name, field);
      }
    }
    proto = Object.getPrototypeOf(proto);
  }

  const byPosition = new Map<number, ChainKeyMetadata>();
  for (const field of byKey.values()) {
    const existing = byPosition.get(field.position);
    if (existing !== undefined && existing.key !== field.key) {
      throw new ValidationFailedError(
        `@ChainKey position ${field.position} is declared by both ` +
          `${String(existing.key)} and ${String(field.key)}`
      );
    }
    byPosition.set(field.position, field);
  }

  return Array.from(byKey.values()).sort((a, b) => a.position - b.position);
}

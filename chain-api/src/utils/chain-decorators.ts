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

    // Keys must never silently change, so a class that declares @ChainKey fields
    // may not also inherit @ChainKey fields from a parent class. Key building
    // reads only the fields declared on the object's own class; inherited key
    // fields are deliberately not merged in, because merging them would let a
    // later edit to a parent class alter the storage key of already-persisted
    // objects. ChainObject and RangedChainObject declare no key fields, so
    // extending them (or any other class without @ChainKey fields) is allowed.
    let parent = Object.getPrototypeOf(target);
    while (parent !== null && parent !== Object.prototype) {
      if (Reflect.getOwnMetadata("galachain:chainkey", parent) !== undefined) {
        throw new ValidationFailedError(
          `@ChainKey on ${String(key)} cannot be combined with @ChainKey fields ` +
            `inherited from a parent class; declare all key fields on a single class`
        );
      }
      parent = Object.getPrototypeOf(parent);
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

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
import { getMetadataStorage } from "class-validator";

import { ChainKeyMetadata } from "./chain-decorators";

type ClassLike = { new (...args: unknown[]): unknown };

const knownPropertyCache = new WeakMap<ClassLike, Set<string> | null>();

/**
 * Returns the set of property names declared on the class, or null when that set
 * cannot be determined. A property is admitted when it has validator metadata
 * (for example an `@Allow` or `@IsOptional` decorator), `@ChainKey` metadata, or
 * is assigned by a zero-argument constructor. A bare TypeScript field
 * declaration without any of these may not create a runtime property and is not
 * admitted.
 *
 * When the zero-argument constructor throws, the fields it would assign cannot be
 * discovered, so null is returned and callers keep every property instead of
 * stripping based on an incomplete set.
 */
function getKnownPropertyNames(constructor: ClassLike): Set<string> | null {
  const cached = knownPropertyCache.get(constructor);
  if (cached !== undefined) {
    return cached;
  }

  const names = new Set<string>();

  const metadatas = getMetadataStorage().getTargetValidationMetadatas(constructor, "", false, false);
  for (const metadata of metadatas) {
    names.add(metadata.propertyName);
  }

  let proto = constructor.prototype;
  while (proto && proto !== Object.prototype) {
    const fields: ChainKeyMetadata[] = Reflect.getOwnMetadata("galachain:chainkey", proto) || [];
    for (const field of fields) {
      names.add(String(field.key));
    }
    proto = Object.getPrototypeOf(proto);
  }

  // Fields assigned in the constructor are part of the current class even when
  // they have no validator (e.g. AppleTree.plantedAt).
  try {
    const blank = new constructor();
    if (blank && typeof blank === "object") {
      for (const key of Object.keys(blank)) {
        names.add(key);
      }
    }
  } catch {
    // The declared field set cannot be determined without a successful
    // zero-argument construction. Keep the gap so callers preserve every
    // property instead of stripping based on an incomplete set.
    knownPropertyCache.set(constructor, null);
    return null;
  }

  knownPropertyCache.set(constructor, names);
  return names;
}

function shouldRecurse(value: unknown): value is object {
  return (
    value !== null &&
    typeof value === "object" &&
    !BigNumber.isBigNumber(value) &&
    !(value instanceof Date) &&
    !Buffer.isBuffer(value)
  );
}

/**
 * Removes properties that are not declared on the class. A property is kept when it
 * has validator metadata (for example an `@Allow` or `@IsOptional` decorator),
 * `@ChainKey` metadata, or is assigned by a zero-argument constructor; any other
 * property is removed. A persisted field that should survive deserialization must
 * therefore carry one of these, since a bare TypeScript field declaration may not
 * create a runtime property.
 * Used when reading ChainObject / RangedChainObject values that may still carry fields
 * removed from the class definition. When the declared field set cannot be determined
 * (the zero-argument constructor throws), every property on the instance is kept.
 */
export function stripUnknownProperties(instance: object, visited = new WeakSet<object>()): void {
  if (visited.has(instance)) {
    return;
  }
  visited.add(instance);

  if (Array.isArray(instance)) {
    for (const item of instance) {
      if (shouldRecurse(item) && item.constructor !== Object) {
        stripUnknownProperties(item, visited);
      }
    }
    return;
  }

  const known = getKnownPropertyNames(instance.constructor as ClassLike);
  for (const key of Object.keys(instance)) {
    if (known !== null && !known.has(key)) {
      delete instance[key];
      continue;
    }

    const value = instance[key];
    if (Array.isArray(value)) {
      for (const item of value) {
        if (shouldRecurse(item) && item.constructor !== Object) {
          stripUnknownProperties(item, visited);
        }
      }
    } else if (shouldRecurse(value) && value.constructor !== Object) {
      stripUnknownProperties(value, visited);
    }
  }
}

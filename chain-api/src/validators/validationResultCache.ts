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

// Remembers validation results for the object being validated, so a failure message can reuse
// them, including per-element results for arrays, instead of validating again. The cache is
// keyed weakly by that object, so it lives only as long as the request does, and it keeps only
// short strings, a bounded number per object.
const MAX_CACHED_VALUE_LENGTH = 256;
const MAX_CACHED_VALUES_PER_OBJECT = 1024;

export class ValidationResultCache<R> {
  private readonly byObject = new WeakMap<object, Map<string, R>>();

  remember(owner: unknown, value: unknown, result: R): void {
    if (owner === null || typeof owner !== "object") {
      return;
    }
    if (typeof value !== "string" || value.length > MAX_CACHED_VALUE_LENGTH) {
      return;
    }
    let results = this.byObject.get(owner);
    if (results === undefined) {
      results = new Map();
      this.byObject.set(owner, results);
    }
    if (results.size < MAX_CACHED_VALUES_PER_OBJECT) {
      results.set(value, result);
    }
  }

  resultFor(owner: unknown, value: unknown, compute: (value: unknown) => R): R {
    if (owner !== null && typeof owner === "object" && typeof value === "string") {
      const cached = this.byObject.get(owner)?.get(value);
      if (cached !== undefined) {
        return cached;
      }
    }
    return compute(value);
  }
}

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
import { ChainKey, ChainObject, ForbiddenError } from "@gala-chain/api";
import { IsString } from "class-validator";

import { GalaChainContext } from "../types";
import { CachedKV, FabricIterable, fabricIterable } from "../types/FabricIterable";
import { getObjectsByPartialCompositeKey } from "./state";

// Matches the Fabric default total query limit enforced in state.ts.
const TOTAL_RESULTS_LIMIT = 100 * 1000;

class TestKeyedObject extends ChainObject {
  static INDEX_KEY = "test-keyed";

  @ChainKey({ position: 0 })
  @IsString()
  id: string;
}

// Lazily yields `total` results and records how many were pulled, so a test
// can tell whether iteration stopped once the limit was reached.
function countingIterable(total: number, counter: { consumed: number }): FabricIterable<CachedKV> {
  const value = Buffer.from(JSON.stringify({ id: "x" }));
  let index = 0;

  const iterator: AsyncIterator<CachedKV> = {
    next: async () => {
      if (index < total) {
        index += 1;
        counter.consumed += 1;
        return { value: { key: `k${index}`, value }, done: false };
      }
      return { value: undefined as unknown as CachedKV, done: true };
    },
    return: async () => ({ value: undefined as unknown as CachedKV, done: true })
  };

  return fabricIterable(iterator);
}

function ctxReturning(iterable: FabricIterable<CachedKV>): GalaChainContext {
  const ctx = new GalaChainContext({});
  ctx.stub = {
    getCachedStateByPartialCompositeKey: () => iterable,
    setActiveOtelSpan: () => undefined
  } as unknown as GalaChainContext["stub"];
  return ctx;
}

describe("getObjectsByPartialCompositeKey", () => {
  it(
    "should stop iterating once the total results limit is reached",
    async () => {
      // Given
      const counter = { consumed: 0 };
      const iterable = countingIterable(TOTAL_RESULTS_LIMIT + 5, counter);
      const ctx = ctxReturning(iterable);

      // When
      const result = getObjectsByPartialCompositeKey(ctx, TestKeyedObject.INDEX_KEY, [], TestKeyedObject);

      // Then
      await expect(result).rejects.toBeInstanceOf(ForbiddenError);
      await expect(result).rejects.toThrow("Reached total results limit");
      expect(counter.consumed).toBe(TOTAL_RESULTS_LIMIT);
    },
    120 * 1000
  );

  it("should return all results when under the limit", async () => {
    // Given
    const counter = { consumed: 0 };
    const iterable = countingIterable(3, counter);
    const ctx = ctxReturning(iterable);

    // When
    const results = await getObjectsByPartialCompositeKey(
      ctx,
      TestKeyedObject.INDEX_KEY,
      [],
      TestKeyedObject
    );

    // Then
    expect(results).toHaveLength(3);
    expect(counter.consumed).toBe(3);
  });
});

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
import { ChainKey, ChainObject, ForbiddenError, RangedChainObject } from "@gala-chain/api";
import { IsString } from "class-validator";

import { GalaChainContext } from "../types";
import { CachedKV, FabricIterable, fabricIterable } from "../types/FabricIterable";
import {
  InvalidObjectHistoryBookmarkError,
  getObjectByKey,
  getObjectHistory,
  getObjectsByPartialCompositeKey,
  getPlainObjectByKey,
  getRangedObjectByKey
} from "./state";

// Matches the Fabric default total query limit enforced in state.ts.
const TOTAL_RESULTS_LIMIT = 100 * 1000;

class TestKeyedObject extends ChainObject {
  static INDEX_KEY = "test-keyed";

  @ChainKey({ position: 0 })
  @IsString()
  id: string;
}

class TestRangedObject extends RangedChainObject {
  static INDEX_KEY = "test-ranged";

  @ChainKey({ position: 0 })
  @IsString()
  id: string;
}

// Builds a ctx whose cached point reader returns the given bytes verbatim, so a
// test can supply a plain Uint8Array rather than a Node Buffer.
function ctxReturningBytes(value: Uint8Array): GalaChainContext {
  const ctx = new GalaChainContext({});
  ctx.stub = {
    getCachedState: async () => value,
    setActiveOtelSpan: () => undefined
  } as unknown as GalaChainContext["stub"];
  return ctx;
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

// Builds a ctx whose history reader opens a fresh iterator over `total`
// revisions on each call, so a test can walk several pages. Each revision
// carries a distinct txId, letting a test assert order and page boundaries.
function ctxReturningHistory(total: number): GalaChainContext {
  const ctx = new GalaChainContext({});
  ctx.stub = {
    getHistoryForKey: async () => {
      let index = 0;
      return {
        next: async () => {
          if (index < total) {
            index += 1;
            const value = Buffer.from(JSON.stringify({ n: index }));
            return {
              value: { isDelete: false, value, timestamp: { seconds: index, nanos: 0 }, txId: `tx${index}` },
              done: false
            };
          }
          return { value: undefined, done: true };
        },
        close: async () => undefined
      };
    },
    setActiveOtelSpan: () => undefined
  } as unknown as GalaChainContext["stub"];
  return ctx;
}

describe("getObjectHistory", () => {
  it("should page through the whole history following the bookmark", async () => {
    // Given
    const ctx = ctxReturningHistory(7);

    // When
    const page1 = await getObjectHistory(ctx, "some-key", 3);
    const page2 = await getObjectHistory(ctx, "some-key", 3, page1.nextPageBookmark);
    const page3 = await getObjectHistory(ctx, "some-key", 3, page2.nextPageBookmark);

    // Then
    const txIds = (page: { results: unknown[] }) => page.results.map((r) => (r as { txId: string }).txId);
    expect(txIds(page1)).toEqual(["tx1", "tx2", "tx3"]);
    expect(page1.nextPageBookmark).toBe("3");
    expect(txIds(page2)).toEqual(["tx4", "tx5", "tx6"]);
    expect(page2.nextPageBookmark).toBe("6");
    expect(txIds(page3)).toEqual(["tx7"]);
    expect(page3.nextPageBookmark).toBe("");
  });

  it("should return an empty bookmark when the history length equals the limit", async () => {
    // Given
    const ctx = ctxReturningHistory(3);

    // When
    const result = await getObjectHistory(ctx, "some-key", 3);

    // Then
    expect(result.results).toHaveLength(3);
    expect(result.nextPageBookmark).toBe("");
  });

  it("should reject a malformed bookmark", async () => {
    // Given
    const ctx = ctxReturningHistory(3);

    // When & Then
    await expect(getObjectHistory(ctx, "some-key", 3, "not-a-number")).rejects.toThrow(
      InvalidObjectHistoryBookmarkError
    );
  });
});

describe("point readers decode a plain Uint8Array as UTF-8", () => {
  it("getObjectByKey decodes JSON stored as a plain Uint8Array", async () => {
    // Given
    const json = JSON.stringify(Object.assign(new TestKeyedObject(), { id: "abc" }).toPlainObject());
    const ctx = ctxReturningBytes(Uint8Array.from(Buffer.from(json, "utf8")));

    // When
    const result = await getObjectByKey(ctx, TestKeyedObject, "any-key");

    // Then
    expect(result.id).toBe("abc");
  });

  it("getRangedObjectByKey decodes JSON stored as a plain Uint8Array", async () => {
    // Given
    const json = JSON.stringify(Object.assign(new TestRangedObject(), { id: "abc" }).toPlainObject());
    const ctx = ctxReturningBytes(Uint8Array.from(Buffer.from(json, "utf8")));

    // When
    const result = await getRangedObjectByKey(ctx, TestRangedObject, "any-key");

    // Then
    expect(result.id).toBe("abc");
  });

  it("getPlainObjectByKey decodes JSON stored as a plain Uint8Array", async () => {
    // Given
    const json = JSON.stringify({ id: "abc" });
    const ctx = ctxReturningBytes(Uint8Array.from(Buffer.from(json, "utf8")));

    // When
    const result = await getPlainObjectByKey(ctx, "any-key");

    // Then
    expect(result).toEqual({ id: "abc" });
  });
});

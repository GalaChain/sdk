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
import {
  ChainObject,
  ClassConstructor,
  DefaultError,
  ForbiddenError,
  Inferred,
  NotFoundError,
  RangedChainObject,
  ValidationFailedError
} from "@gala-chain/api";
import { Attributes, Span } from "@opentelemetry/api";
import { QueryResponseMetadata } from "fabric-shim";

import { formatOtelStateKey } from "../tracing";
import { GalaChainContext } from "../types";

// Fabric default value, we don't want to change it
// see https://hyperledger-fabric.readthedocs.io/en/latest/performance.html#total-query-limit
export const TOTAL_RESULTS_LIMIT = 100 * 1000;

// Fallback page size for getObjectsByPartialCompositeKeyWithPagination() when the caller
// omits a limit. DTOs should apply their own default before calling this helper; this is
// the last-resort bound if one does not.
const DEFAULT_PAGE_LIMIT = 1000;

/**
 * State helper span. Parents to otel fallback (EVALUATE/SERVER), and binds
 * the new span as stub parent so nested stub.getState/etc. nest under this helper
 * even when AsyncLocalStorage is lost.
 */
function withStateSpan<T>(
  ctx: GalaChainContext,
  name: string,
  attributes: Attributes,
  fn: (span: Span | undefined) => Promise<T>
): Promise<T> {
  return ctx.otel.sendBound(name, attributes, fn);
}

export class ObjectNotFoundError extends NotFoundError {
  constructor(objectId: string) {
    super(`No object with id ${objectId} exists`, { objectId });
  }
}

export class NoObjectIdsError extends ValidationFailedError {
  constructor() {
    super("objectIds parameter cannot be empty");
  }
}

export class InvalidObjectHistoryBookmarkError extends ValidationFailedError {
  constructor(bookmark: string) {
    super(`Invalid object history bookmark: ${bookmark}`, { bookmark });
  }
}

export class InvalidResultsError extends DefaultError {
  constructor(messages: string[]) {
    super("Cannot get all results", { messages });
  }
}

export class ObjectKeyMismatchError extends ValidationFailedError {
  constructor(objectId: string, reconstructedKey: string) {
    super(`Object read from key ${objectId} does not match the expected record type for that key`, {
      objectId,
      reconstructedKey
    });
  }
}

/**
 * @description
 *
 * Validate the provided `ChainObject`, serialize it into an appropriate
 * format for on-chain storage, and queue a `putState` call in the `GalaChainStub`.
 * Will write the data to World State indexed by its composite key upon
 * successful transaction completeion.
 *
 * Throws `ObjectValidationFailedError` on validation failure.
 *
 * @remarks
 * See also `GalaChainStub` for details on caching and transactional writes
 * supported by this method.
 *
 * @param ctx
 * @param data
 * @returns
 */
export async function putChainObject(ctx: GalaChainContext, data: ChainObject): Promise<void> {
  return withStateSpan(
    ctx,
    "state.putChainObject",
    {
      "gala.state.operation": "putChainObject",
      "gala.state.object_type": data.constructor?.name ?? "ChainObject",
      "fabric.state.key": formatOtelStateKey(data.getCompositeKey())
    },
    async () => {
      await data.validateOrReject();
      return ctx.stub.putState(data.getCompositeKey(), Buffer.from(data.serialize()));
    }
  );
}

/**
 * @description
 *
 * Validate the provided `ChainObject` and write it back at `key`, the key it was
 * read from, instead of the key its fields produce today.
 *
 * Use this when updating a record that may predate a change in how its key is
 * derived. Writing such a record with `putChainObject` would create a second copy
 * at the recomputed key and leave the original in place.
 *
 * Throws `ObjectValidationFailedError` on validation failure.
 *
 * @param ctx
 * @param key - The world state key the record was fetched from.
 * @param data
 * @returns
 */
export async function putChainObjectAtKey(
  ctx: GalaChainContext,
  key: string,
  data: ChainObject
): Promise<void> {
  return withStateSpan(
    ctx,
    "state.putChainObjectAtKey",
    {
      "gala.state.operation": "putChainObjectAtKey",
      "gala.state.object_type": data.constructor?.name ?? "ChainObject",
      "fabric.state.key": formatOtelStateKey(key)
    },
    async () => {
      // The key may come from the caller. Only accept a key in the record's own
      // namespace, so a record can never be written over an object of another type.
      const indexKey = (data.constructor as { INDEX_KEY?: unknown }).INDEX_KEY;
      const namespace =
        typeof indexKey === "string"
          ? ChainObject.COMPOSITEKEY_NS + indexKey + ChainObject.MIN_UNICODE_RUNE_VALUE
          : undefined;
      if (namespace === undefined || !key.startsWith(namespace)) {
        throw new ObjectKeyMismatchError(key, data.getCompositeKey());
      }

      await data.validateOrReject();
      return ctx.stub.putState(key, Buffer.from(data.serialize()));
    }
  );
}

/**
 * @description
 *
 * Validate the provided `RangedChainObject`, serialize it into an appropriate format
 * for on-chain storage, and queue a `putState` call in the `GalaChainStub`.
 * Will write the data to World State indexed by its simple key upon successful
 * transaction completion.
 *
 * @remarks
 * See also `GalaChainStub` for details on caching and transactional writes
 * supported by this method.
 *
 * @param ctx
 * @param data
 * @returns
 */
export async function putRangedChainObject(ctx: GalaChainContext, data: RangedChainObject): Promise<void> {
  return withStateSpan(
    ctx,
    "state.putRangedChainObject",
    {
      "gala.state.operation": "putRangedChainObject",
      "gala.state.object_type": data.constructor?.name ?? "RangedChainObject",
      "fabric.state.key": formatOtelStateKey(data.getRangedKey())
    },
    async () => {
      await data.validateOrReject();
      return ctx.stub.putState(data.getRangedKey(), Buffer.from(data.serialize()));
    }
  );
}

/**
 * @description
 *
 * Queue a `deleteState` call in the `GalaChainStub` using the composite key
 * of the provided `ChainObject`.
 *
 * @remarks
 * See also `GalaChainStub` for details on caching and transactional writes
 * supported by this method.
 *
 * @param ctx
 * @param data
 * @returns
 */
export async function deleteChainObject(ctx: GalaChainContext, data: ChainObject): Promise<void> {
  return withStateSpan(
    ctx,
    "state.deleteChainObject",
    {
      "gala.state.operation": "deleteChainObject",
      "gala.state.object_type": data.constructor?.name ?? "ChainObject",
      "fabric.state.key": formatOtelStateKey(data.getCompositeKey())
    },
    async () => ctx.stub.deleteState(data.getCompositeKey())
  );
}

/**
 * @description
 *
 * Query Chain Objects by Partial Composite Key. Refer to class definitions
 * for types that extend `ChainObject` to determine property names and order
 * of the `@ChainKey` composite parts.
 *
 * Non-paginated version. Use cases that expect large numbers of results
 * should use `getObjectsByPartialCompositeKeyWithPagination()` instead.
 *
 * @remarks
 * The `@ChainKeys` that make up the World State composite keys are ordered,
 * and cannot be skipped when making partial composite key queries.
 * Be advised that broad queries can lead
 * to performance issues for large result sets.
 *
 * @param ctx
 * @param objectType
 * @param attributes
 * @param constructor
 * @param limit Maximum number of rows to read before failing. Defaults to TOTAL_RESULTS_LIMIT.
 * @param keyFilter Optional predicate over the split composite key parts of each row.
 * Rows that do not match are skipped before deserialization, but still count toward `limit`.
 * @returns Array of Chain Objects deserialized using the provided constructor
 */
export async function getObjectsByPartialCompositeKey<T extends ChainObject>(
  ctx: GalaChainContext,
  objectType: string,
  attributes: string[],
  constructor: ClassConstructor<Inferred<T, ChainObject>>,
  limit: number = TOTAL_RESULTS_LIMIT,
  keyFilter?: (keyParts: string[]) => boolean
): Promise<Array<T>> {
  return withStateSpan(
    ctx,
    "state.getObjectsByPartialCompositeKey",
    {
      "gala.state.operation": "getObjectsByPartialCompositeKey",
      "gala.state.object_type": objectType,
      "gala.state.constructor": constructor.name,
      "fabric.state.attribute_count": attributes.length
    },
    async (span) => {
      const iterator = ctx.stub.getCachedStateByPartialCompositeKey(objectType, attributes);

      // Rows hidden by deletes or empty writes staged in this transaction are dropped by the
      // cached iterator, but Fabric still read them. Count those ledger rows too, so the limit
      // reflects what Fabric read and a capped scan cannot look complete.
      const ledgerRowsBefore = ctx.stub.getReadRowCount();
      const rowsRead = () => Math.max(scannedCount, ctx.stub.getReadRowCount() - ledgerRowsBefore);
      const failAtLimit = () => {
        const message =
          `Reached total results limit (${limit}). ` +
          `It means your results would be probably incomplete. ` +
          `Please narrow your query or use pagination.`;

        throw new ForbiddenError(message, { objectType, attributes });
      };

      const allResults: Array<T> = [];
      let scannedCount = 0;

      for await (const res of iterator) {
        scannedCount++;

        // Check the cheap, already-parsed key parts before deserializing the
        // record, so rows the caller does not want don't pay the
        // deserialization cost. A rejected row still counts toward the limit
        // below, so a filtered query fails here instead of scanning past a
        // range Fabric may silently cut off mid-scan.
        if (!keyFilter || keyFilter(ctx.stub.splitCompositeKey(res.key).attributes)) {
          const stringResult = Buffer.from(res.value).toString("utf8");
          allResults.push(ChainObject.deserialize(constructor, stringResult));
        }

        // Stop as soon as the limit is reached, so we don't keep iterating
        // and deserializing results that would be rejected anyway.
        if (rowsRead() >= limit) {
          failAtLimit();
        }
      }

      // Hidden rows after the last returned one are only counted once iteration ends.
      if (rowsRead() >= limit) {
        failAtLimit();
      }

      span?.setAttribute("gala.state.result_count", allResults.length);

      // iterator will be automatically closed on exit from the loop
      // either by reaching the end, or a break or throw terminated the loop
      return allResults;
    }
  );
}

/**
 * @description
 *
 * Query Chain Objects by Partial Composite Key. Refer to class definitions
 * for types that extend `ChainObject` to determine property names and order
 * of the `@ChainKey` composite parts.
 *
 * Paginated version. Use cases that expect large numbers of results
 * can use this method to page through results. Cannot be used in SUBMIT
 * transactions.
 *
 * @remarks
 * The `@ChainKeys` that make up the World State composite keys are ordered,
 * and cannot be skipped when making partial composite key queries.
 * Be advised that broad queries can lead
 * to performance issues for large result sets. Tune page size using the `limit`
 * property accordingly.
 *
 * @param ctx
 * @param objectType
 * @param attributes
 * @param constructor
 * @param keyFilter Optional predicate over the split composite key parts of each row.
 * Rows that do not match are skipped before deserialization.
 * @returns
 * Promise of an Object containing two properties:
 * results: Array of Chain Objects deserialized using the provided constructor,
 * metadata: QueryResponseMetadata
 */
function clampQueryPageLimit(limit: number): number {
  if (!Number.isInteger(limit) || limit < 1) {
    return 1;
  }
  return Math.min(limit, TOTAL_RESULTS_LIMIT);
}

export async function getObjectsByPartialCompositeKeyWithPagination<T extends ChainObject>(
  ctx: GalaChainContext,
  objectType: string,
  attributes: string[],
  constructor: ClassConstructor<Inferred<T, ChainObject>>,
  bookmark: string | undefined,
  limit: number = DEFAULT_PAGE_LIMIT,
  keyFilter?: (keyParts: string[]) => boolean
): Promise<{ results: Array<T>; metadata: QueryResponseMetadata }> {
  const pageLimit = clampQueryPageLimit(limit);
  return withStateSpan(
    ctx,
    "state.getObjectsByPartialCompositeKeyWithPagination",
    {
      "gala.state.operation": "getObjectsByPartialCompositeKeyWithPagination",
      "gala.state.object_type": objectType,
      "gala.state.constructor": constructor.name,
      "fabric.state.attribute_count": attributes.length,
      "gala.state.limit": pageLimit
    },
    async (span) => {
      // Uses default fabric call. No need for cache support, since Fabric disallows
      // this call in submit queries.
      const response = ctx.stub.getStateByPartialCompositeKeyWithPagination(
        objectType,
        attributes,
        pageLimit,
        bookmark
      );

      const results: Array<T> = [];

      for await (const res of response) {
        // Check the cheap, already-parsed key parts before deserializing the record.
        if (keyFilter && !keyFilter(ctx.stub.splitCompositeKey(res.key).attributes)) {
          continue;
        }

        const stringResult = Buffer.from(res.value).toString("utf8");
        results.push(ChainObject.deserialize(constructor, stringResult));
      }

      // Typically, Fabric returns undefined here if there are no results
      const metadata: QueryResponseMetadata = (await response).metadata ?? {
        bookmark: "",
        fetchedRecordsCount: results.length
      };

      span?.setAttribute("gala.state.result_count", results.length);
      return { results, metadata };
    }
  );
}

/**
 * Reads up to `maxResults` objects under a partial composite key, following the native bookmark
 * across pages. A peer can return a short page while more matches remain, so a page smaller than
 * requested does not prove the selection is exhausted; only an empty page or no bookmark does.
 */
export async function getObjectsByPartialCompositeKeyUpTo<T extends ChainObject>(
  ctx: GalaChainContext,
  objectType: string,
  attributes: string[],
  constructor: ClassConstructor<Inferred<T, ChainObject>>,
  maxResults: number
): Promise<Array<T>> {
  const results: Array<T> = [];
  let bookmark: string | undefined = undefined;

  while (results.length < maxResults) {
    const page: { results: Array<T>; metadata: QueryResponseMetadata } =
      await getObjectsByPartialCompositeKeyWithPagination<T>(
        ctx,
        objectType,
        attributes,
        constructor,
        bookmark,
        maxResults - results.length
      );
    results.push(...page.results);

    const nextBookmark = page.metadata.bookmark;
    if (page.results.length === 0 || !nextBookmark || nextBookmark === bookmark) {
      break;
    }
    bookmark = nextBookmark;
  }

  return results;
}

/**
 * @description
 *
 * Fetch an object from on-chain World State by its key.
 *
 * The result will be deserialized and returned as an
 * instantiated class instance using the provided `constructor`.
 *
 * @remarks
 *
 * Reads from `GalaChainStub` if object has been read
 * previously during transaction execution.
 *
 * @param ctx
 * @param constructor
 * @param objectId
 */
export async function getObjectByKey<T extends ChainObject>(
  ctx: GalaChainContext,
  constructor: ClassConstructor<Inferred<T, ChainObject>>,
  objectId: string
): Promise<T> {
  return withStateSpan(
    ctx,
    "state.getObjectByKey",
    {
      "gala.state.operation": "getObjectByKey",
      "gala.state.constructor": constructor.name,
      "fabric.state.key": formatOtelStateKey(objectId)
    },
    async (span) => {
      const objectBuffer = await ctx.stub.getCachedState(objectId);

      if (!objectBuffer || objectBuffer.length === 0) {
        span?.setAttribute("fabric.state.found", false);
        throw new ObjectNotFoundError(objectId);
      }

      span?.setAttribute("fabric.state.found", true);
      span?.setAttribute("fabric.state.value_size", objectBuffer.length);
      return ChainObject.deserialize(constructor, Buffer.from(objectBuffer).toString("utf8"));
    }
  );
}

/**
 * @description
 *
 * Lookup a single ranged object by its key. `RangedChainObject` instances
 * use HyperLedger Fabric's simple key scheme and are indexed in World State
 * separately from the composite key namespace.
 *
 * The result will be deserialized and returned as an
 * instantiated class instance using the provided `constructor`.
 *
 * @remarks
 * Reads from `GalaChainStub` if object has been read
 * previously during transaction execution.
 *
 * @param ctx
 * @param constructor
 * @param objectId
 */
export async function getRangedObjectByKey<T extends RangedChainObject>(
  ctx: GalaChainContext,
  constructor: ClassConstructor<Inferred<T, RangedChainObject>>,
  objectId: string
): Promise<T> {
  return withStateSpan(
    ctx,
    "state.getRangedObjectByKey",
    {
      "gala.state.operation": "getRangedObjectByKey",
      "gala.state.constructor": constructor.name,
      "fabric.state.key": formatOtelStateKey(objectId)
    },
    async (span) => {
      const objectBuffer = await ctx.stub.getCachedState(objectId);

      if (!objectBuffer || objectBuffer.length === 0) {
        span?.setAttribute("fabric.state.found", false);
        throw new ObjectNotFoundError(objectId);
      }

      span?.setAttribute("fabric.state.found", true);
      span?.setAttribute("fabric.state.value_size", objectBuffer.length);
      return RangedChainObject.deserialize(constructor, Buffer.from(objectBuffer).toString("utf8"));
    }
  );
}

export async function getPlainObjectByKey(
  ctx: GalaChainContext,
  objectId: string
): Promise<Record<string, unknown>> {
  return withStateSpan(
    ctx,
    "state.getPlainObjectByKey",
    {
      "gala.state.operation": "getPlainObjectByKey",
      "fabric.state.key": formatOtelStateKey(objectId)
    },
    async (span) => {
      const objectBuffer = await ctx.stub.getCachedState(objectId);

      if (!objectBuffer || objectBuffer.length === 0) {
        span?.setAttribute("fabric.state.found", false);
        throw new ObjectNotFoundError(objectId);
      }

      span?.setAttribute("fabric.state.found", true);
      span?.setAttribute("fabric.state.value_size", objectBuffer.length);
      return JSON.parse(Buffer.from(objectBuffer).toString("utf8"));
    }
  );
}

// Parses the position encoded in a page bookmark. The bookmark holds the number
// of history entries that earlier pages already returned, so the reader can skip
// them. getHistoryForKey has no paginated variant, so there is nothing else to
// encode. An empty or missing bookmark starts at the first page.
function parseObjectHistoryBookmark(bookmark: string | undefined): number {
  if (bookmark === undefined || bookmark === "") {
    return 0;
  }

  if (!/^\d+$/.test(bookmark) || !Number.isSafeInteger(Number(bookmark))) {
    throw new InvalidObjectHistoryBookmarkError(bookmark);
  }

  return Number(bookmark);
}

export async function getObjectHistory(
  ctx: GalaChainContext,
  objectId: string,
  limit: number,
  bookmark?: string
): Promise<{ results: unknown[]; nextPageBookmark: string }> {
  const skip = parseObjectHistoryBookmark(bookmark);

  // The history iterator cannot seek, so each page reads every entry before its offset.
  // Bound the rows a page may read, and say so, instead of letting deep offsets grow the
  // work without limit.
  if (skip + limit > TOTAL_RESULTS_LIMIT) {
    throw new ValidationFailedError(
      `Object history can be paged only through its first ${TOTAL_RESULTS_LIMIT} entries; ` +
        `offset ${skip} with limit ${limit} goes beyond that.`
    );
  }

  return withStateSpan(
    ctx,
    "state.getObjectHistory",
    {
      "gala.state.operation": "getObjectHistory",
      "fabric.state.key": formatOtelStateKey(objectId)
    },
    async (span) => {
      const iterator = await ctx.stub.getHistoryForKey(objectId);
      const results: unknown[] = [];
      let seen = 0;
      let res = await iterator.next();

      // Read at most one entry beyond the limit: the extra entry only tells us
      // whether a further page exists and is dropped before returning.
      while (!res.done && results.length <= limit) {
        if (res.value) {
          if (seen >= skip) {
            const { isDelete, value, timestamp, txId } = res.value;

            // `value` is a buffer, so we need to convert it to a string.
            const stringValue = (value as unknown as Buffer).toString("utf8");

            results.push({
              isDelete,
              timestamp,
              txId,
              value: stringValue
            });
          }
          seen += 1;
        }
        res = await iterator.next();
      }
      await iterator.close();

      let nextPageBookmark = "";
      if (results.length > limit) {
        results.pop();
        nextPageBookmark = String(skip + limit);
      }

      span?.setAttribute("gala.state.result_count", results.length);
      return { results, nextPageBookmark };
    }
  );
}

/**
 * @description
 *
 * Gets objects by keys and returns them in the same order as in `projectIds` parameter.
 * If getting at least one object fails, throws an exception.
 */
export async function getObjectsByKeys<T extends ChainObject>(
  ctx: GalaChainContext,
  constructor: ClassConstructor<Inferred<T, ChainObject>>,
  objectIds: Array<string>
): Promise<Array<T>> {
  return withStateSpan(
    ctx,
    "state.getObjectsByKeys",
    {
      "gala.state.operation": "getObjectsByKeys",
      "gala.state.constructor": constructor.name,
      "gala.state.key_count": objectIds.length
    },
    async (span) => {
      if (objectIds.length < 1) {
        throw new NoObjectIdsError();
      }

      const successes: T[] = [];
      const failures: Array<{ id: string; message: string }> = [];

      for (const id of objectIds) {
        try {
          successes.push(await getObjectByKey(ctx, constructor, id));
        } catch (e) {
          failures.push({ id, message: (e as Error).message });
        }
      }

      span?.setAttribute("gala.state.result_count", successes.length);
      span?.setAttribute("gala.state.failure_count", failures.length);

      if (failures.length) {
        const messages = failures.map(({ id, message }) => `${id}: ${message}`);
        throw new InvalidResultsError(messages);
      }

      return successes;
    }
  );
}

/**
 * @description
 *
 * Like `getObjectsByKeys`, but additionally requires that each decoded object's
 * own composite key equals the key it was read from. Deserializing a stored
 * value into a given type is not proof that the value is of that type: a record
 * written under a different namespace can carry compatible fields. Reconstructing
 * the composite key from the decoded object and comparing it to the requested key
 * confirms the namespace and key shape before callers act on the result.
 */
export async function getObjectsByKeysMatching<T extends ChainObject>(
  ctx: GalaChainContext,
  constructor: ClassConstructor<Inferred<T, ChainObject>>,
  objectIds: Array<string>
): Promise<Array<T>> {
  const objects = await getObjectsByKeys(ctx, constructor, objectIds);

  // getObjectsByKeys preserves the order of objectIds, so each result lines up
  // with the key it was requested by.
  objects.forEach((object, index) => {
    const reconstructedKey = object.getCompositeKey();
    if (reconstructedKey !== objectIds[index]) {
      throw new ObjectKeyMismatchError(objectIds[index], reconstructedKey);
    }
  });

  return objects;
}

/**
 * @description
 *
 * objectExists returns true when asset with given ID exists in world state.
 * Only use this function to check for existence. The stored data will not be
 * deserialized or returned.
 *
 * @param ctx
 * @param id
 * @returns `Promise<boolean>`
 */
export async function objectExists(ctx: GalaChainContext, id: string): Promise<boolean> {
  return withStateSpan(
    ctx,
    "state.objectExists",
    {
      "gala.state.operation": "objectExists",
      "fabric.state.key": formatOtelStateKey(id)
    },
    async (span) => {
      const assetJSON = await ctx.stub.getCachedState(id);
      const exists = !!(assetJSON && assetJSON.length > 0);
      span?.setAttribute("fabric.state.found", exists);
      return exists;
    }
  );
}

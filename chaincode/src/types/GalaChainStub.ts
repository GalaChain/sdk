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
import { NotImplementedError } from "@gala-chain/api";
import { Span } from "@opentelemetry/api";
import { ChaincodeResponse, ChaincodeStub } from "fabric-shim";

import { formatOtelStateKey, withSpan } from "../tracing";
import { CachedKV, FabricIterable, fabricIterable, filter, prepend, readBeforeClose } from "./FabricIterable";
import { getProposalArgs } from "./OperationContext";

const stateKeyAttr = formatOtelStateKey;

/**
 * Copy a stored byte value so a cached buffer is never shared with a caller.
 * Keeping each value a Buffer preserves the utf8 `toString()` that readers rely on.
 */
function copyBytes(value: Uint8Array): Uint8Array {
  return Buffer.from(value);
}

/**
 * Copy a key/value map so each byte buffer is owned independently of its source.
 * The copy has a null prototype so raw state keys such as `constructor`, `toString`
 * or `__proto__` are ordinary entries and `key in map` only sees stored keys.
 */
function copyBytesMap(map: Record<string, Uint8Array>): Record<string, Uint8Array> {
  const copy: Record<string, Uint8Array> = Object.create(null);
  for (const key of Object.keys(map)) {
    copy[key] = copyBytes(map[key]);
  }
  return copy;
}

/**
 * Wrap a range, partial-key, paginated or history response so every ledger row a caller
 * consumes from it calls `onRow` exactly once, whichever way the caller reads it:
 *
 * - awaiting the response and calling `.next()` on the resolved iterator (for a paginated
 *   response, on its `iterator` property), which is also what Fabric's own async iteration
 *   does under the hood, and
 * - `for await` over the response itself, for stubs whose async iteration does not go
 *   through a resolved iterator (for example in-memory test stubs).
 *
 * These reads never go through getCachedState, so nothing else counts the rows they return
 * toward the read budget. A row is counted when the underlying iterator returns it, before
 * any overlay filtering by the caller, so rows a caller later skips are still charged.
 */
function countIteratorRows<T>(response: T, onRow: () => void): T {
  // Rows this response counted through its resolved iterator. Async iteration compares it
  // before and after each step, so a row Fabric's async iteration already counted through
  // the resolved iterator is not counted a second time.
  let rowsCountedByResolvedIterator = 0;

  const thenable = response as unknown as Partial<PromiseLike<unknown>>;
  if (typeof thenable?.then === "function") {
    // Attached before this function returns, so it resolves ahead of any `then`/`await`
    // the caller registers afterwards, and mutates the same resolved iterator they read.
    // The .catch keeps the child promise handled when `response` rejects — the caller
    // handles the original rejection, but without .catch the child would reject unobserved
    // and a runtime configured to terminate on unhandled rejections could stop the process.
    Promise.resolve(thenable as PromiseLike<unknown>)
      .then((resolved) => {
        const holder = resolved as { iterator?: unknown } | undefined;
        const iterator = (holder?.iterator ?? holder) as
          | { next?: () => Promise<{ done?: boolean }> }
          | undefined;
        if (typeof iterator?.next !== "function") {
          return;
        }
        const originalNext = iterator.next.bind(iterator);
        iterator.next = async () => {
          const result = await originalNext();
          if (!result?.done) {
            rowsCountedByResolvedIterator++;
            onRow();
          }
          return result;
        };
      })
      .catch(() => undefined);
  }

  const iterable = response as unknown as Partial<AsyncIterable<unknown>>;
  const originalAsyncIterator = iterable?.[Symbol.asyncIterator];
  if (typeof originalAsyncIterator === "function") {
    (iterable as AsyncIterable<unknown>)[Symbol.asyncIterator] = () => {
      const iterator = originalAsyncIterator.call(iterable);
      return {
        next: async () => {
          const before = rowsCountedByResolvedIterator;
          const result = await iterator.next();
          if (!result.done && rowsCountedByResolvedIterator === before) {
            onRow();
          }
          return result;
        },
        return: iterator.return?.bind(iterator)
      };
    };
  }

  return response;
}

/**
 * The main purpose of this class is to keep the state clean when the transaction fails. In this
 * case (1) we don't want to save any keys and (2) we want to have all errors caught to produce
 * meaningful error messages. However, when transaction does not end uncaught error, Fabric updates
 * the state. It may lead to corrupted state. That's why we use this class to cache write operations
 * and allow the @GalaTransaction call `flush` method after the successful transaction. We want to
 * save changes only if the transaction succeeds.
 *
 * Also, this class provides `getCachedState` method to be used to access values that have been
 * already read or updated within current chaincode call.
 *
 * This class implements all methods from ChaincodeStub that changes the state to forbid actually
 * changing the state without flushing. Leaving some methods not supported is intentional.
 */
/**
 * The chaincode and channel Fabric invokes for invokeChaincode(chaincodeName, args, channel).
 * The shim appends "/channel" to the name when a channel is given. The peer then takes
 * everything after the first "/" as the channel, drops a ":version" suffix from the name,
 * and uses the current channel when the channel is empty. "D", "D:v2", "D/" and
 * "D/<current channel>" are therefore all the same target.
 */
export function invocationTarget(
  chaincodeName: string,
  channel: string | null | undefined,
  currentChannel: string
): { name: string; channel: string } {
  const full = channel ? `${chaincodeName}/${channel}` : chaincodeName;
  const channelSeparator = full.indexOf("/");
  const nameAndVersion = channelSeparator >= 0 ? full.slice(0, channelSeparator) : full;
  const targetChannel = channelSeparator >= 0 ? full.slice(channelSeparator + 1) : "";
  const versionSeparator = nameAndVersion.indexOf(":");
  const name = versionSeparator >= 0 ? nameAndVersion.slice(0, versionSeparator) : nameAndVersion;
  return { name, channel: targetChannel || currentChannel };
}

class StubCache {
  // These key-indexed maps use a null prototype so that raw state keys such as
  // `constructor`, `toString` or `__proto__` are stored and looked up as ordinary
  // entries, and `key in map` never reports an inherited property as present.
  private writes: Record<string, Uint8Array> = Object.create(null);

  private reads: Record<string, Uint8Array> = Object.create(null);

  // Keys read from the ledger and the first value seen for each. Unlike `reads`, which is a
  // value cache evicted whenever the same key is written or deleted, this keeps every key the
  // execution depended on, so the reported read set stays complete even after later writes.
  private readDependencies: Record<string, Uint8Array> = Object.create(null);

  // Rows consumed from range, partial-key, paginated or history iterators. These never
  // populate readDependencies (there is no single key to dedupe against), so they are
  // counted separately and added to it in getReadRowCount.
  private iteratorRowsRead = 0;

  // Single-key reads sent to the underlying stub. Counted on every physical getState call,
  // including a raw getState that bypasses getCachedState, and including reads made by a
  // nested context, because a nested stub reads through this one. A cache hit in
  // getCachedState sends nothing and is not counted.
  private pointReadsSent = 0;

  // Fabric refuses any write in a transaction that ran a paginated query. Track it so a
  // flush fails with a clear error here, and unit tests see the same rule as a peer.
  private paginatedQueryRun = false;

  // True when a write or delete was staged since the last flush.
  private stagedSinceFlush = false;

  private deletes: Record<string, true> = Object.create(null);

  private invokeChaincodeCalls: Record<string, string[]> = Object.create(null);

  // True once any external chaincode has actually been dispatched. Tracked apart from
  // invokeChaincodeCalls, which drives duplicate detection and exempts a `:DryRun`
  // method, because the failure guard must not trust that naming convention to mean a
  // read-only call: a target is free to mutate committed state under any method name.
  private externalInvocationDispatched = false;

  private isEntryInvocation: boolean | undefined = undefined;

  /** Fallback parent when AsyncLocalStorage is missing (Fabric lifecycle). */
  private activeOtelSpan: Span | undefined = undefined;

  /**
   * True when this execution is a simulation whose local writes are never committed
   * (dry run or a read-only batch evaluate). Such an execution must not invoke a
   * same-channel chaincode, because Fabric would still join that call's writes to the
   * transaction while the local writes are discarded.
   */
  private isSimulation = false;

  constructor(
    private readonly stub: ChaincodeStub,
    private readonly isReadOnly: boolean,
    private readonly index: number | undefined
  ) {}

  setSimulation(value: boolean): void {
    this.isSimulation = value;
  }

  setActiveOtelSpan(span: Span | undefined): void {
    this.activeOtelSpan = span;
  }

  getActiveOtelSpan(): Span | undefined {
    return this.activeOtelSpan;
  }

  getTxID(): string {
    if (typeof this.index === "number") {
      return this.stub.getTxID() + `|${this.index}`;
    }
    return this.stub.getTxID();
  }

  getBatchIndex(): number | undefined {
    if (typeof this.index === "number") {
      return this.index;
    }
    // A sandbox stub is wrapped again when bound to its context, so the batch
    // index lives on the inner stub; delegate like getTxID does.
    return (this.stub as Partial<GalaChainStub>).getBatchIndex?.();
  }

  async getState(key: string): Promise<Uint8Array> {
    return withSpan(
      "stub.getState",
      {
        "fabric.state.operation": "getState",
        "fabric.state.key": stateKeyAttr(key)
      },
      async (span) => {
        this.pointReadsSent++;
        const result = await this.stub.getState(key);
        span?.setAttribute("fabric.state.value_size", result?.length ?? 0);
        span?.setAttribute("fabric.state.found", (result?.length ?? 0) > 0);
        return result;
      },
      this.activeOtelSpan
    );
  }

  getStateByRange(startKey: string, endKey: string): FabricIterable<CachedKV> {
    // No span here: this only creates an iterator (would always be ~0ms).
    // Higher-level state helpers time the full iteration.
    return countIteratorRows(
      this.stub.getStateByRange(startKey, endKey) as FabricIterable<CachedKV>,
      () => this.iteratorRowsRead++
    );
  }

  getStateByPartialCompositeKey(objectType: string, attributes: string[]): FabricIterable<CachedKV> {
    // No span here: iterator creation only. See state.getObjectsByPartialCompositeKey*.
    return countIteratorRows(
      this.stub.getStateByPartialCompositeKey(objectType, attributes) as FabricIterable<CachedKV>,
      () => this.iteratorRowsRead++
    );
  }

  getStateByPartialCompositeKeyWithPagination(
    objectType: string,
    attributes: string[],
    pageSize: number,
    bookmark?: string
  ): ReturnType<ChaincodeStub["getStateByPartialCompositeKeyWithPagination"]> {
    // No span here: iterator creation only. See state.getObjectsByPartialCompositeKeyWithPagination.
    this.paginatedQueryRun = true;
    return countIteratorRows(
      this.stub.getStateByPartialCompositeKeyWithPagination(objectType, attributes, pageSize, bookmark),
      () => this.iteratorRowsRead++
    );
  }

  getHistoryForKey(key: string): ReturnType<ChaincodeStub["getHistoryForKey"]> {
    // No span here: may return a Promise/iterator before work runs. See state.getObjectHistory.
    return countIteratorRows(this.stub.getHistoryForKey(key), () => this.iteratorRowsRead++);
  }

  async getCachedState(key: string): Promise<Uint8Array> {
    if (key in this.deletes) {
      return new Uint8Array();
    }

    // Return independent copies so a caller mutating the returned buffer cannot
    // change the cached payload, which could otherwise be flushed to the ledger.
    if (key in this.writes) {
      return copyBytes(this.writes[key]);
    }

    if (key in this.reads) {
      return copyBytes(this.reads[key]);
    }

    // Cache miss: instrumented getState records the Fabric I/O.
    const result = await this.getState(key);
    this.reads[key] = result;

    // Record the read dependency with the first value seen. It is kept even if the key is
    // later written or deleted, so the key is never dropped from the reported read set.
    if (!(key in this.readDependencies)) {
      this.readDependencies[key] = result;
    }

    return copyBytes(result);
  }

  getCachedStateByPartialCompositeKey(objectType: string, attributes: string[]): FabricIterable<CachedKV> {
    const partialCompositeKey = this.stub.createCompositeKey(objectType, attributes);

    // Apply deletion precedence to cached entries too, so a key present in both the
    // deletes map and the reads or writes map is omitted here just as getCachedState
    // reports it empty. Normal putState/deleteState keep the maps reconciled, so this
    // only matters when an overlapping deletes map is imported via the public setters.
    //
    // A zero-byte write is Fabric's deletion marker, so it is treated like a delete: its
    // empty row is dropped here just as getCachedState reports the key empty, and its key
    // is excluded from the underlying results below so the stale ledger value stays hidden.
    const cached = Object.entries({ ...this.reads, ...this.writes })
      .filter(([k, v]) => k.startsWith(partialCompositeKey) && !(k in this.deletes) && v.length > 0)
      .map(([k, v]) => ({ key: k, value: copyBytes(v) }));

    const keysToExclude = new Set(
      cached
        .map((kv) => kv.key)
        .concat(Object.keys(this.writes))
        .concat(Object.keys(this.deletes))
    );

    const state = this.getStateByPartialCompositeKey(objectType, attributes);
    const filteredState = filter(
      (kv) => !keysToExclude.has(kv.key),
      readBeforeClose(state[Symbol.asyncIterator]())
    );

    return fabricIterable(prepend(cached, filteredState));
  }

  putState(key: string, value: Uint8Array): Promise<void> {
    // Cache-only — no span (would always be ~0ms). Real I/O is timed in flushWrites.
    // Store an independent copy so a caller reusing or mutating the passed buffer
    // after this call cannot change the staged payload.
    this.writes[key] = copyBytes(value);
    this.stagedSinceFlush = true;

    if (key in this.deletes) {
      delete this.deletes[key];
    }

    if (key in this.reads) {
      delete this.reads[key];
    }

    return Promise.resolve();
  }

  deleteState(key: string): Promise<void> {
    // Cache-only — no span (would always be ~0ms). Real I/O is timed in flushWrites.
    this.deletes[key] = true;
    this.stagedSinceFlush = true;

    if (key in this.writes) {
      delete this.writes[key];
    }

    if (key in this.reads) {
      delete this.reads[key];
    }

    return Promise.resolve();
  }

  /**
   * This method is used to invoke other chaincode. It is not allowed to invoke the same chaincode
   * more than once within the same transaction, because we are not able to support cache for the
   * invoked chaincode.
   *
   * The only exception is DryRun, which is allowed to be called multiple times, if no other
   * methods on the same chaincode are called before it.
   */
  async invokeChaincode(chaincodeName: string, args: string[], channel: string): Promise<ChaincodeResponse> {
    return withSpan(
      "stub.invokeChaincode",
      {
        "fabric.state.operation": "invokeChaincode",
        "fabric.invoke.chaincode": chaincodeName,
        "fabric.invoke.channel": channel,
        "fabric.invoke.method": args?.[0] ?? ""
      },
      async () => {
        const { name: targetName, channel: effectiveChannel } = invocationTarget(
          chaincodeName,
          channel,
          this.stub.getChannelID()
        );
        const key = `${effectiveChannel}/${targetName}`;
        this.ensureInvocationCanCallOut(targetName, args, effectiveChannel);

        const prevCall = this.invokeChaincodeCalls[key];

        if (prevCall) {
          throw new DuplicateInvokeChaincodeError(targetName, prevCall, effectiveChannel);
        }

        const isDryRun = args?.[0].endsWith(":DryRun");

        // During a simulation (dry run or a read-only batch evaluate) the local write
        // cache is never committed, but Fabric still joins same-channel invoked-chaincode
        // writes to the enclosing transaction. Reject such calls so a simulation cannot
        // leave external effects behind, whatever the target method is named: a target
        // can mutate state under any name. Cross-channel invocations run as queries and
        // do not persist.
        if (this.isSimulation && effectiveChannel === this.stub.getChannelID()) {
          throw new SimulatedInvokeChaincodeError(targetName, args, effectiveChannel);
        }

        if (!isDryRun) {
          this.invokeChaincodeCalls[key] = args;
        }

        // Record the dispatch regardless of the method name, so the failure guard knows
        // an external chaincode may have mutated state even when a `:DryRun` method was
        // called. Discarding the local write cache cannot undo an external effect.
        this.externalInvocationDispatched = true;

        return await this.stub.invokeChaincode(chaincodeName, args, channel);
      },
      this.activeOtelSpan
    );
  }

  /**
   * Only the chaincode that received the client's request may call other chaincodes.
   *
   * Calls into other chaincodes are tracked per invocation, so a chaincode reached
   * through invokeChaincode could reach the same destination again by another path
   * (A -> B -> D and A -> C -> D). Fabric keeps only the last write per key in the
   * transaction, and each entry into D reads committed state, so the second entry
   * would work on stale values. Limiting calls to one level keeps every destination
   * visible to the single tracker of the entry chaincode.
   *
   * The entry chaincode is the one whose arguments match the signed proposal.
   * Forwarding those same arguments is refused, so a called chaincode never looks
   * like the entry chaincode.
   */
  private ensureInvocationCanCallOut(chaincodeName: string, args: string[], channel: string): void {
    if (this.isEntryInvocation === undefined) {
      this.isEntryInvocation = sameArgs(this.stub.getArgs(), getProposalArgs(this.stub));
    }

    if (!this.isEntryInvocation) {
      throw new NestedInvokeChaincodeError(chaincodeName, args, channel);
    }

    if (sameArgs(this.stub.getArgs(), args)) {
      throw new ForwardedInvokeChaincodeError(chaincodeName, args, channel);
    }
  }

  get externalChaincodeWasInvoked(): boolean {
    return this.externalInvocationDispatched;
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  setStateValidationParameter(key: string, ep: Uint8Array): Promise<void> {
    throw new NotImplementedError("setStateValidationParameter is not supported");
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  setEvent(name: string, payload: Uint8Array): void {
    throw new NotImplementedError("setEvent is not supported");
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  putPrivateData(collection: string, key: string, value: Uint8Array): Promise<void> {
    throw new NotImplementedError("putPrivateData is not supported");
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  deletePrivateData(collection: string, key: string): Promise<void> {
    throw new NotImplementedError("deletePrivateData is not supported");
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  purgePrivateData(collection: string, key: string): Promise<void> {
    throw new NotImplementedError("purgePrivateData is not supported");
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  setPrivateDataValidationParameter(collection: string, key: string, ep: Uint8Array): Promise<void> {
    throw new NotImplementedError("setPrivateDataValidationParameter is not supported");
  }

  async flushWrites(): Promise<void> {
    const deleteKeys = Object.keys(this.deletes);
    const putEntries = Object.entries(this.writes);

    return withSpan(
      "stub.flushWrites",
      {
        "fabric.state.operation": "flushWrites",
        "fabric.state.put_count": putEntries.length,
        "fabric.state.delete_count": deleteKeys.length
      },
      async () => {
        if (this.isReadOnly) {
          throw new NotImplementedError("Cannot flush writes in read-only mode");
        }

        // A simulation's writes are never committed, and the simulation flag can be set
        // after this stub was created writable, so check it on every flush as well.
        if (this.isSimulation) {
          throw new NotImplementedError("Cannot flush writes during a simulation");
        }

        // The flags cover one transaction. A stub reused across calls, as in unit test
        // fixtures, starts the next call clean, the way a peer gives each its own stub.
        const paginatedQueryRun = this.paginatedQueryRun;
        const stagedSinceFlush = this.stagedSinceFlush;
        this.paginatedQueryRun = false;
        this.stagedSinceFlush = false;
        if (paginatedQueryRun && stagedSinceFlush) {
          throw new NotImplementedError(
            "Cannot write state in a transaction that ran a paginated query. " +
              "Use a non-paginated range read in methods that write."
          );
        }

        const deleteOps = deleteKeys.map((key) =>
          withSpan(
            "stub.deleteState.flush",
            {
              "fabric.state.operation": "deleteState",
              "fabric.state.key": stateKeyAttr(key),
              "fabric.state.cached": false
            },
            () => this.stub.deleteState(key),
            this.activeOtelSpan
          )
        );
        const putOps = putEntries.map(([key, value]) =>
          withSpan(
            "stub.putState.flush",
            {
              "fabric.state.operation": "putState",
              "fabric.state.key": stateKeyAttr(key),
              "fabric.state.value_size": value.length,
              "fabric.state.cached": false
            },
            () => this.stub.putState(key, value),
            this.activeOtelSpan
          )
        );
        // Wait for every started operation to settle before propagating any failure.
        // allSettled attaches a handler to each promise immediately, so a rejection
        // from one operation cannot leak while another is still running. Once all have
        // finished, rethrow the first failure so a flush error still surfaces.
        const results = await Promise.allSettled([...deleteOps, ...putOps]);
        const firstFailure = results.find((result) => result.status === "rejected");
        if (firstFailure !== undefined) {
          throw (firstFailure as PromiseRejectedResult).reason;
        }
      },
      this.activeOtelSpan
    );
  }

  getReads(): Record<string, Uint8Array> {
    return copyBytesMap(this.readDependencies);
  }

  // Total ledger rows this execution read: every single-key read sent to the underlying
  // stub, plus every row consumed from a range, partial-key, paginated or history iterator.
  // Reads made by a nested context are included, because a nested stub reads through this
  // one. Neither part is deduped, since each is a separate read from the ledger. This is the
  // work count; getReads() is the separate read set reported to callers and is unchanged.
  getReadRowCount(): number {
    return this.pointReadsSent + this.iteratorRowsRead;
  }

  getWrites(): Record<string, Uint8Array> {
    return copyBytesMap(this.writes);
  }

  getWritesCount(): number {
    return Object.keys(this.writes).length;
  }

  getDeletes(): Record<string, true> {
    return Object.assign(Object.create(null), this.deletes);
  }

  setReads(reads: Record<string, Uint8Array>): void {
    // Import independent copies so the source (for example a parent journal seeding a
    // sandbox) and this cache never share buffers across the boundary.
    this.readDependencies = copyBytesMap(reads);
  }

  setWrites(writes: Record<string, Uint8Array>): void {
    // Import independent copies so the source (for example a parent journal seeding a
    // sandbox) and this cache never share buffers across the boundary.
    this.writes = copyBytesMap(writes);
    this.stagedSinceFlush = true;
  }

  setDeletes(deletes: Record<string, true>): void {
    this.deletes = Object.assign(Object.create(null), deletes);
    this.stagedSinceFlush = true;
  }
}

export class DuplicateInvokeChaincodeError extends NotImplementedError {
  constructor(chaincodeName: string, args: string[], channel: string) {
    const msg = `Chaincode ${chaincodeName} on channel ${channel} was already invoked in the transaction (method: ${args[0]})`;
    super(msg, { chaincodeName, args, channel });
  }
}

export class NestedInvokeChaincodeError extends NotImplementedError {
  constructor(chaincodeName: string, args: string[], channel: string) {
    const msg =
      `Chaincode ${chaincodeName} on channel ${channel} cannot be invoked (method: ${args[0]}): ` +
      `this chaincode was itself invoked by another chaincode, and only the chaincode that ` +
      `received the client request may invoke other chaincodes`;
    super(msg, { chaincodeName, args, channel });
  }
}

export class ForwardedInvokeChaincodeError extends NotImplementedError {
  constructor(chaincodeName: string, args: string[], channel: string) {
    const msg =
      `Chaincode ${chaincodeName} on channel ${channel} cannot be invoked (method: ${args[0]}) ` +
      `with the same arguments as the client request; build a request for the called method`;
    super(msg, { chaincodeName, args, channel });
  }
}

export class SimulatedInvokeChaincodeError extends NotImplementedError {
  constructor(chaincodeName: string, args: string[], channel: string) {
    const msg =
      `Chaincode ${chaincodeName} on channel ${channel} cannot be invoked (method: ${args[0]}) ` +
      `during a simulation, because its writes would join the enclosing transaction while the ` +
      `simulated writes are discarded; run the simulated method directly instead`;
    super(msg, { chaincodeName, args, channel });
  }
}

function sameArgs(a: ReadonlyArray<Uint8Array | string>, b: ReadonlyArray<Uint8Array | string>): boolean {
  return a.length === b.length && a.every((arg, i) => Buffer.from(arg).equals(Buffer.from(b[i])));
}

export interface GalaChainStub extends ChaincodeStub {
  getTxID(): string;

  /** Index of this operation within a batch, or undefined for a direct call. */
  getBatchIndex(): number | undefined;

  getCachedState(key: string): Promise<Uint8Array>;

  getCachedStateByPartialCompositeKey(objectType: string, attributes: string[]): FabricIterable<CachedKV>;

  flushWrites(): Promise<void>;

  getReads(): Record<string, Uint8Array>;

  getReadRowCount(): number;

  getWrites(): Record<string, Uint8Array>;

  getWritesCount(): number;

  getDeletes(): Record<string, true>;

  setReads(reads: Record<string, Uint8Array>): void;

  setWrites(writes: Record<string, Uint8Array>): void;

  setDeletes(deletes: Record<string, true>): void;

  /** Mark the stub as a simulation so same-channel external calls are rejected. */
  setSimulation(value: boolean): void;

  /** Bind the transaction span so stub spans parent correctly when ALS is lost. */
  setActiveOtelSpan(span: Span | undefined): void;

  getActiveOtelSpan(): Span | undefined;

  invokeChaincode(chaincodeName: string, args: string[], channel: string): Promise<ChaincodeResponse>;

  get externalChaincodeWasInvoked(): boolean;
}

export const createGalaChainStub = (
  stub: ChaincodeStub,
  isReadOnly: boolean,
  index: number | undefined
): GalaChainStub => {
  const cachedWrites = new StubCache(stub, isReadOnly, index);

  const proxyHandler = {
    get: function (target: GalaChainStub, name: string | symbol): unknown {
      // eslint-disable-next-line @typescript-eslint/ban-ts-comment
      // @ts-ignore
      return name in cachedWrites ? cachedWrites[name] : target[name];
    },
    set: function (target: GalaChainStub, name: string | symbol, value: unknown): boolean {
      if (name in cachedWrites) {
        // eslint-disable-next-line @typescript-eslint/ban-ts-comment
        // @ts-ignore
        cachedWrites[name] = value;
        return true;
      }
      // eslint-disable-next-line @typescript-eslint/ban-ts-comment
      // @ts-ignore
      target[name] = value;
      return true;
    }
  };

  // Note: Proxy is slightly slower than direct object access, but it is recommended to use
  // it here, since we are not able to implement all ChaincodeStub internals that should be
  // handled. It is more reliable to pass the missing calls to target object. It is also
  // easier to test it.
  return new Proxy<GalaChainStub>(<GalaChainStub>stub, proxyHandler);
};

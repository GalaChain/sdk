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
import { ChainObject, NotImplementedError } from "@gala-chain/api";
import { TestChaincodeStub } from "@gala-chain/test";
import { Buffer } from "buffer";

import { CachedKV, FabricIterable } from "./FabricIterable";
import {
  DuplicateInvokeChaincodeError,
  ForwardedInvokeChaincodeError,
  NestedInvokeChaincodeError,
  SimulatedInvokeChaincodeError,
  createGalaChainStub,
  invocationTarget
} from "./GalaChainStub";

const setupTest = (initialState: Record<string, string> = {}, stubArgs: string[] = []) => {
  const state = { ...initialState }; // shallow copy

  /* eslint-disable  @typescript-eslint/ban-ts-comment */
  // @ts-ignore
  const internalStub = new TestChaincodeStub(stubArgs, state, undefined);
  internalStub.putState = jest.fn(internalStub.putState);
  internalStub.getState = jest.fn(internalStub.getState);
  internalStub.deleteState = jest.fn(internalStub.deleteState);
  internalStub.getStateByPartialCompositeKey = jest.fn(internalStub.getStateByPartialCompositeKey);
  internalStub.invokeChaincode = jest.fn(internalStub.invokeChaincode);

  const gcStub = createGalaChainStub(internalStub, false, undefined);

  return { internalStub, gcStub };
};

const mockEmptyPaginatedQuery = (internalStub: TestChaincodeStub) => {
  const emptyRows = (async function* () {
    // no rows
  })();
  internalStub.getStateByPartialCompositeKeyWithPagination = jest.fn(
    () => emptyRows
  ) as unknown as typeof internalStub.getStateByPartialCompositeKeyWithPagination;
};

describe("updates/flush", () => {
  it("should call putState on flushWrites only", async () => {
    // Given
    const { internalStub, gcStub } = setupTest();
    const [key, value] = ["name", Buffer.from("Willy Wonka")];

    // When
    await gcStub.putState(key, value);

    // Then
    expect(internalStub.putState).not.toBeCalled();

    // When
    await gcStub.flushWrites();

    // Then
    expect(internalStub.putState).toBeCalledWith(key, value);
  });

  it("should call deleteState on flushWrites only", async () => {
    // Given
    const { internalStub, gcStub } = setupTest();
    const key = "age";

    // When
    await gcStub.deleteState(key);

    // Then
    expect(internalStub.deleteState).not.toBeCalled();

    // When
    await gcStub.flushWrites();

    // Then
    expect(internalStub.deleteState).toBeCalledWith(key);
  });

  it("should not duplicate puts and deletes", async () => {
    // Given
    const { internalStub, gcStub } = setupTest();
    const [key1, value1] = ["player1", Buffer.from("Willy Wonka")];
    const [key2, value2] = ["player2", Buffer.from("Bruce Wayne")];
    const [key3, value3] = ["player3", Buffer.from("Jack Sparrow")];
    const key4 = "player4";

    // When - put and delete
    await gcStub.putState(key1, value1);
    await gcStub.deleteState(key1);

    // When - delete and put
    await gcStub.deleteState(key2);
    await gcStub.putState(key2, value2);

    // When - just put or delete
    await gcStub.putState(key3, value3);
    await gcStub.deleteState(key4);

    // When - flush
    await gcStub.flushWrites();

    // Then
    expect(internalStub.putState).toBeCalledWith(key2, value2);
    expect(internalStub.putState).toBeCalledWith(key3, value3);
    expect(internalStub.putState).toBeCalledTimes(2);

    expect(internalStub.deleteState).toBeCalledWith(key1);
    expect(internalStub.deleteState).toBeCalledWith(key4);
    expect(internalStub.deleteState).toBeCalledTimes(2);
  });

  it("should handle a put rejection when a delete also fails during flush", async () => {
    // Given - a mixed flush where the delete rejects immediately and the already
    // started put rejects on a later tick. Without a handler attached to the put,
    // its rejection leaks as an unhandled rejection after the flush has returned.
    const { internalStub, gcStub } = setupTest();
    const deleteError = new Error("delete failed");
    const putError = new Error("put failed");

    internalStub.deleteState = jest.fn(() => Promise.reject(deleteError));
    internalStub.putState = jest.fn(
      () => new Promise<void>((_, reject) => setTimeout(() => reject(putError), 0))
    );

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);

    await gcStub.deleteState("toDelete");
    await gcStub.putState("toPut", Buffer.from("value"));

    // When
    const flushResult = gcStub.flushWrites();

    // Then
    await expect(flushResult).rejects.toThrow("delete failed");
    await new Promise((resolve) => setTimeout(resolve, 20));
    process.off("unhandledRejection", onUnhandled);
    expect(unhandled).not.toContain(putError);
  });

  it("should wait for every operation to settle before propagating a flush failure", async () => {
    // Given - a mixed flush where the delete rejects immediately while the put
    // finishes on a later tick.
    const { internalStub, gcStub } = setupTest();
    const deleteError = new Error("delete failed");
    let putSettled = false;

    internalStub.deleteState = jest.fn(() => Promise.reject(deleteError));
    internalStub.putState = jest.fn(
      () =>
        new Promise<void>((resolve) =>
          setTimeout(() => {
            putSettled = true;
            resolve();
          }, 0)
        )
    );

    await gcStub.deleteState("toDelete");
    await gcStub.putState("toPut", Buffer.from("value"));

    // When
    const flushResult = gcStub.flushWrites();

    // Then - the delete failure surfaces only after the put has settled.
    await expect(flushResult).rejects.toThrow("delete failed");
    expect(putSettled).toBe(true);
  });

  it("should not flush writes in read-only mode", async () => {
    // Given
    const isReadOnly = true;
    const cachedWrites = createGalaChainStub(new TestChaincodeStub([], {}, {}), isReadOnly, undefined);

    // When
    const flushOp = cachedWrites.flushWrites();

    // Then
    expect(flushOp).rejects.toThrow("Cannot flush writes in read-only mode");
  });

  it("should refuse to flush writes after a paginated query", async () => {
    // Given
    const { internalStub, gcStub } = setupTest();
    mockEmptyPaginatedQuery(internalStub);
    gcStub.getStateByPartialCompositeKeyWithPagination("GCTI", [], 1);
    await gcStub.putState("name", Buffer.from("Willy Wonka"));

    // When
    const flushOp = gcStub.flushWrites();

    // Then
    await expect(flushOp).rejects.toThrow(NotImplementedError);
    expect(internalStub.putState).not.toBeCalled();
  });

  it("should allow a flush without writes after a paginated query", async () => {
    // Given
    const { internalStub, gcStub } = setupTest();
    mockEmptyPaginatedQuery(internalStub);
    gcStub.getStateByPartialCompositeKeyWithPagination("GCTI", [], 1);

    // When & Then
    await expect(gcStub.flushWrites()).resolves.toBeUndefined();
  });

  it("should start the next transaction clean after a flush on a reused stub", async () => {
    // Given
    const { internalStub, gcStub } = setupTest();
    mockEmptyPaginatedQuery(internalStub);
    gcStub.getStateByPartialCompositeKeyWithPagination("GCTI", [], 1);
    await gcStub.flushWrites();
    await gcStub.putState("name", Buffer.from("Willy Wonka"));

    // When
    await gcStub.flushWrites();

    // Then
    expect(internalStub.putState).toBeCalledWith("name", Buffer.from("Willy Wonka"));
  });

  it("should not count writes flushed by an earlier call after a paginated query", async () => {
    // Given
    const { internalStub, gcStub } = setupTest();
    mockEmptyPaginatedQuery(internalStub);
    await gcStub.putState("name", Buffer.from("Willy Wonka"));
    await gcStub.flushWrites();
    gcStub.getStateByPartialCompositeKeyWithPagination("GCTI", [], 1);

    // When & Then
    await expect(gcStub.flushWrites()).resolves.toBeUndefined();
  });

  it("should suffix txId with index", async () => {
    // Given
    const index = 42;
    const cachedWrites = createGalaChainStub(new TestChaincodeStub([], {}, {}), false, index);

    // When
    const txId = cachedWrites.getTxID();

    // Then
    expect(txId).toMatch(/^[a-zA-Z0-9_-]+\|42$/);
  });
});

describe("cached reads", () => {
  const key = "name";
  const initialValue = Buffer.from("Kate Dibiasky");
  const updatedValue = Buffer.from("Randall Mindy");

  const setupTestWithInitialState = () => setupTest({ [key]: initialValue.toString() });

  it("should read value only once", async () => {
    // Given
    const { internalStub, gcStub } = setupTestWithInitialState();

    // When
    const result1 = await gcStub.getCachedState(key);
    const result2 = await gcStub.getCachedState(key);

    // Then
    expect(result1).toEqual(initialValue);
    expect(result2).toEqual(initialValue);
    expect(internalStub.getState).toBeCalledTimes(1);
  });

  it("should read updated value", async () => {
    // Given
    const { internalStub, gcStub } = setupTestWithInitialState();
    await gcStub.putState(key, updatedValue);

    // When
    const result = await gcStub.getCachedState(key);

    // Then
    expect(result).toEqual(updatedValue);
    expect(internalStub.getState).not.toBeCalled();
  });

  it("should read deleted value", async () => {
    // Given
    const { internalStub, gcStub } = setupTestWithInitialState();
    await gcStub.deleteState(key);

    // When
    const result = await gcStub.getCachedState(key);

    // Then
    expect(result).toEqual(new Uint8Array());
    expect(internalStub.getState).not.toBeCalled();
  });

  it("should handle delete -> update -> read", async () => {
    // Given
    const { internalStub, gcStub } = setupTestWithInitialState();
    await gcStub.deleteState(key);
    await gcStub.putState(key, updatedValue);

    // When
    const result = await gcStub.getCachedState(key);

    // Then
    expect(result).toEqual(updatedValue);
    expect(internalStub.getState).not.toBeCalled();
  });

  it("should handle update -> delete -> read", async () => {
    // Given
    const { internalStub, gcStub } = setupTestWithInitialState();
    await gcStub.putState(key, updatedValue);
    await gcStub.deleteState(key);

    // When
    const result = await gcStub.getCachedState(key);

    // Then
    expect(result).toEqual(new Uint8Array());
    expect(internalStub.getState).not.toBeCalled();
  });

  it("should handle read -> update -> read", async () => {
    // Given
    const { internalStub, gcStub } = setupTestWithInitialState();
    const result1 = await gcStub.getCachedState(key);
    await gcStub.putState(key, updatedValue);

    // When
    const result2 = await gcStub.getCachedState(key);

    // Then
    expect(result1).toEqual(initialValue);
    expect(result2).toEqual(updatedValue);
    expect(internalStub.getState).toBeCalledTimes(1);
  });

  it("should handle read -> delete -> read", async () => {
    // Given
    const { internalStub, gcStub } = setupTestWithInitialState();
    const result1 = await gcStub.getCachedState(key);
    await gcStub.deleteState(key);

    // When
    const result2 = await gcStub.getCachedState(key);

    // Then
    expect(result1).toEqual(initialValue);
    expect(result2).toEqual(new Uint8Array());
    expect(internalStub.getState).toBeCalledTimes(1);
  });
});

describe("reported read set", () => {
  const key = "name";
  const initialValue = Buffer.from("Kate Dibiasky");
  const updatedValue = Buffer.from("Randall Mindy");

  const setupTestWithInitialState = () => setupTest({ [key]: initialValue.toString() });

  it("should keep a read key after a staged write to the same key", async () => {
    // Given
    const { gcStub } = setupTestWithInitialState();
    await gcStub.getCachedState(key);

    // When
    await gcStub.putState(key, updatedValue);

    // Then
    expect(gcStub.getReads()[key]).toEqual(initialValue);
  });

  it("should keep a read key after a staged delete of the same key", async () => {
    // Given
    const { gcStub } = setupTestWithInitialState();
    await gcStub.getCachedState(key);

    // When
    await gcStub.deleteState(key);

    // Then
    expect(gcStub.getReads()[key]).toEqual(initialValue);
  });

  it("should report the first value read, not a later written value", async () => {
    // Given
    const { gcStub } = setupTestWithInitialState();
    await gcStub.getCachedState(key);
    await gcStub.putState(key, updatedValue);

    // When
    const reads = gcStub.getReads();

    // Then
    expect(reads[key]).toEqual(initialValue);
  });
});

describe("buffer isolation", () => {
  it("should not let a mutated putState buffer change the staged payload", async () => {
    // Given
    const { gcStub } = setupTest();
    const key = "name";
    const value = Buffer.from("Willy Wonka");
    await gcStub.putState(key, value);

    // When - the caller mutates the buffer it passed in after the write
    value[0] = 0;

    // Then
    expect(await gcStub.getCachedState(key)).toEqual(Buffer.from("Willy Wonka"));
    expect(gcStub.getWrites()[key]).toEqual(Buffer.from("Willy Wonka"));
  });

  it("should not let a mutated read buffer change the cache", async () => {
    // Given
    const { gcStub } = setupTest({ name: "Kate Dibiasky" });
    const key = "name";
    const result = await gcStub.getCachedState(key);

    // When - the caller mutates the returned buffer
    result[0] = 0;

    // Then
    expect(await gcStub.getCachedState(key)).toEqual(Buffer.from("Kate Dibiasky"));
  });

  it("should not let a seeded sandbox mutation reach the parent journal", async () => {
    // Given
    const parent = setupTest().gcStub;
    const key = "name";
    await parent.putState(key, Buffer.from("Willy Wonka"));

    const sandbox = setupTest().gcStub;
    sandbox.setWrites(parent.getWrites());
    sandbox.setDeletes(parent.getDeletes());

    // When - the sandbox reads the seeded value, mutates it, then is discarded
    const seen = await sandbox.getCachedState(key);
    seen[0] = 0;

    // Then
    expect(parent.getWrites()[key]).toEqual(Buffer.from("Willy Wonka"));
  });
});

describe("prototype-named state keys", () => {
  it("should read a stored key named like an inherited property", async () => {
    // Given
    const { internalStub, gcStub } = setupTest({ constructor: "Willy Wonka" });

    // When
    const result = await gcStub.getCachedState("constructor");

    // Then
    expect(result).toEqual(Buffer.from("Willy Wonka"));
    expect(internalStub.getState).toBeCalledWith("constructor");
  });

  it("should stage and flush a write to a key named __proto__", async () => {
    // Given
    const { internalStub, gcStub } = setupTest();
    const value = Buffer.from("Willy Wonka");

    // When
    await gcStub.putState("__proto__", value);
    await gcStub.flushWrites();

    // Then
    expect(gcStub.getWrites()["__proto__"]).toEqual(value);
    expect(internalStub.putState).toBeCalledWith("__proto__", value);
  });
});

describe("cached range queries", () => {
  const separator = ChainObject.MIN_UNICODE_RUNE_VALUE;

  const scientist1 = {
    key: `${separator}people${separator}sc${separator}kate${separator}`,
    value: Buffer.from("Kate Dibiasky")
  };
  const scientist2 = {
    key: `${separator}people${separator}sc${separator}randall${separator}`,
    value: Buffer.from("Randall Mindy")
  };
  const journalist1 = {
    key: `${separator}people${separator}jr${separator}brie${separator}`,
    value: Buffer.from("Brie Evantee")
  };
  const journalist2 = {
    key: `${separator}people${separator}jr${separator}tyler${separator}`,
    value: Buffer.from("Tyler Perry")
  };

  // key parts
  const people = "people";
  const scientists = ["sc"];
  const journalists = ["jr"];

  const setupTestWithInitialState = () => {
    const setup = setupTest({
      [scientist1.key]: scientist1.value.toString(),
      [scientist2.key]: scientist2.value.toString(),
      [journalist1.key]: journalist1.value.toString()
    });

    const getAllResults = async (iterator: FabricIterable<CachedKV>): Promise<Array<CachedKV>> => {
      const results: Array<CachedKV> = [];

      for await (const kv of iterator) {
        results.push(kv);
      }

      return results.sort((a, b) => a.key.localeCompare(b.key));
    };

    const getCachedStateByPartialCompositeKey = (objectType: string, attrs: string[]) =>
      getAllResults(setup.gcStub.getCachedStateByPartialCompositeKey(objectType, attrs));

    const getStateByPartialCompositeKey = (objectType: string, attrs: string[]) =>
      getAllResults(setup.gcStub.getStateByPartialCompositeKey(objectType, attrs));

    return {
      ...setup,
      getCachedStateByPartialCompositeKey: getCachedStateByPartialCompositeKey,
      getStateByPartialCompositeKey: getStateByPartialCompositeKey
    };
  };

  it("should omit a cached missing record from a later prefix query", async () => {
    // Given
    const test = setupTestWithInitialState();
    const missingKey = `${separator}people${separator}sc${separator}missing${separator}`;
    const missing = await test.gcStub.getCachedState(missingKey);

    // When
    const result = await test.getCachedStateByPartialCompositeKey(people, scientists);

    // Then
    expect(missing.length).toBe(0);
    expect(result).toEqual([expect.objectContaining(scientist1), expect.objectContaining(scientist2)]);
  });

  it("should read values from chain both times", async () => {
    // Given
    const test = setupTestWithInitialState();
    const expectedResult = [expect.objectContaining(scientist1), expect.objectContaining(scientist2)];

    // When
    const result1 = await test.getCachedStateByPartialCompositeKey(people, scientists);
    const result2 = await test.getCachedStateByPartialCompositeKey(people, scientists);

    // Then
    expect(result1).toEqual(expectedResult);
    expect(result2).toEqual(expectedResult);
    expect(test.internalStub.getStateByPartialCompositeKey).toBeCalledTimes(2);
  });

  it("should read added value", async () => {
    // Given
    const test = setupTestWithInitialState();
    await test.gcStub.putState(journalist2.key, journalist2.value);

    // When
    const resultRaw = await test.getStateByPartialCompositeKey(people, journalists);
    const resultCashed = await test.getCachedStateByPartialCompositeKey(people, journalists);

    // Then
    expect(resultRaw).toEqual([expect.objectContaining(journalist1)]);
    expect(resultCashed).toEqual([
      expect.objectContaining(journalist1),
      expect.objectContaining(journalist2)
    ]);
  });

  it("should read updated value", async () => {
    // Given
    const test = setupTestWithInitialState();
    const updatedScientist = { key: scientist2.key, value: Buffer.from("Dr No") };
    await test.gcStub.putState(updatedScientist.key, updatedScientist.value);

    // When
    const resultRaw = await test.getStateByPartialCompositeKey(people, scientists);
    const resultCashed = await test.getCachedStateByPartialCompositeKey(people, scientists);

    // Then
    expect(resultRaw).toEqual([expect.objectContaining(scientist1), expect.objectContaining(scientist2)]);
    expect(resultCashed).toEqual([
      expect.objectContaining(scientist1),
      expect.objectContaining(updatedScientist)
    ]);
  });

  it("should skip deleted value", async () => {
    // Given
    const test = setupTestWithInitialState();
    await test.gcStub.deleteState(scientist1.key);

    // When
    const resultRaw = await test.getStateByPartialCompositeKey(people, scientists);
    const resultCashed = await test.getCachedStateByPartialCompositeKey(people, scientists);

    // Then
    expect(resultRaw).toEqual([expect.objectContaining(scientist1), expect.objectContaining(scientist2)]);
    expect(resultCashed).toEqual([expect.objectContaining(scientist2)]);
  });

  it("should skip a zero-byte put, matching Fabric deletion semantics", async () => {
    // Given - a zero-byte put is Fabric's deletion marker
    const test = setupTestWithInitialState();
    await test.gcStub.putState(scientist1.key, new Uint8Array());

    // When
    const pointRead = await test.gcStub.getCachedState(scientist1.key);
    const resultRaw = await test.getStateByPartialCompositeKey(people, scientists);
    const resultCashed = await test.getCachedStateByPartialCompositeKey(people, scientists);

    // Then - the prefix query agrees with the point read and omits the emptied key
    expect(pointRead.length).toBe(0);
    expect(resultRaw).toEqual([expect.objectContaining(scientist1), expect.objectContaining(scientist2)]);
    expect(resultCashed).toEqual([expect.objectContaining(scientist2)]);
  });

  it("should handle delete -> update -> read", async () => {
    // Given
    const test = setupTestWithInitialState();
    const updatedScientist = { key: scientist2.key, value: Buffer.from("Dr No") };
    await test.gcStub.deleteState(updatedScientist.key);
    await test.gcStub.putState(updatedScientist.key, updatedScientist.value);

    // When
    const resultRaw = await test.getStateByPartialCompositeKey(people, scientists);
    const resultCashed = await test.getCachedStateByPartialCompositeKey(people, scientists);

    // Then
    expect(resultRaw).toEqual([expect.objectContaining(scientist1), expect.objectContaining(scientist2)]);
    expect(resultCashed).toEqual([
      expect.objectContaining(scientist1),
      expect.objectContaining(updatedScientist)
    ]);
  });

  it("should handle update -> delete -> read", async () => {
    // Given
    const test = setupTestWithInitialState();
    const updatedScientist = { key: scientist2.key, value: Buffer.from("Dr No") };
    await test.gcStub.putState(updatedScientist.key, updatedScientist.value);
    await test.gcStub.deleteState(updatedScientist.key);

    // When
    const resultRaw = await test.getStateByPartialCompositeKey(people, scientists);
    const resultCashed = await test.getCachedStateByPartialCompositeKey(people, scientists);

    // Then
    expect(resultRaw).toEqual([expect.objectContaining(scientist1), expect.objectContaining(scientist2)]);
    expect(resultCashed).toEqual([expect.objectContaining(scientist1)]);
  });

  it("should omit a cached read whose key is marked deleted by an imported overlay", async () => {
    // Given - a nonempty value is read into the cache, then an overlapping deletion
    // overlay is imported, so a point read reports the key empty
    const test = setupTestWithInitialState();
    await test.gcStub.getCachedState(scientist1.key);
    test.gcStub.setDeletes({ [scientist1.key]: true });

    // When
    const pointRead = await test.gcStub.getCachedState(scientist1.key);
    const resultCached = await test.getCachedStateByPartialCompositeKey(people, scientists);

    // Then - the prefix query agrees with the point read and omits the deleted key
    expect(pointRead.length).toBe(0);
    expect(resultCached).toEqual([expect.objectContaining(scientist2)]);
  });
});

describe("invokeChaincode", () => {
  const successInvoke = expect.objectContaining({
    status: 200
  });

  // Stub of a chaincode reached through invokeChaincode: its own arguments come from
  // the calling chaincode, while the signed proposal still holds the client request.
  const setupCalledChaincode = (calledArgs: string[], clientArgs: string[]) => {
    const { internalStub, gcStub } = setupTest({}, calledArgs);
    const clientRequest = new TestChaincodeStub(clientArgs, {}, {});
    internalStub.getSignedProposal = () => clientRequest.getSignedProposal();
    return { internalStub, gcStub };
  };

  it("should not allow a chaincode invoked by another chaincode to invoke chaincodes", async () => {
    // Given
    const { internalStub, gcStub } = setupCalledChaincode(["B:Method", '{"from":"A"}'], ["A:Method", "{}"]);
    const args = ["D:Transfer", "{}"];

    // When
    const result = await gcStub.invokeChaincode("chaincode-d", args, "channel-A").catch((e) => e);

    // Then
    expect(result).toEqual(new NestedInvokeChaincodeError("chaincode-d", args, "channel-A"));
    expect(internalStub.invokeChaincode).not.toHaveBeenCalled();
  });

  it("should keep a converging call graph to a single invocation of the destination", async () => {
    // Given A received the client request and calls B and C, which both try to call D
    const clientArgs = ["A:Method", "{}"];
    const a = setupTest({}, clientArgs);
    const b = setupCalledChaincode(["B:Method", "{}"], clientArgs);
    const c = setupCalledChaincode(["C:Method", "{}"], clientArgs);
    const dArgs = ["D:Transfer", "{}"];

    // When
    const calls = [
      await a.gcStub.invokeChaincode("chaincode-b", ["B:Method", "{}"], "channel-A"),
      await b.gcStub.invokeChaincode("chaincode-d", dArgs, "channel-A").catch((e) => e),
      await a.gcStub.invokeChaincode("chaincode-c", ["C:Method", "{}"], "channel-A"),
      await c.gcStub.invokeChaincode("chaincode-d", dArgs, "channel-A").catch((e) => e)
    ];

    // Then
    expect(calls).toEqual([
      successInvoke,
      new NestedInvokeChaincodeError("chaincode-d", dArgs, "channel-A"),
      successInvoke,
      new NestedInvokeChaincodeError("chaincode-d", dArgs, "channel-A")
    ]);
    expect(b.internalStub.invokeChaincode).not.toHaveBeenCalled();
    expect(c.internalStub.invokeChaincode).not.toHaveBeenCalled();
  });

  it("should not forward the client request arguments to another chaincode", async () => {
    // Given
    const clientArgs = ["Contract:Method", "{}"];
    const { internalStub, gcStub } = setupTest({}, clientArgs);

    // When
    const result = await gcStub.invokeChaincode("chaincode-1", clientArgs, "channel-A").catch((e) => e);

    // Then
    expect(result).toEqual(new ForwardedInvokeChaincodeError("chaincode-1", clientArgs, "channel-A"));
    expect(internalStub.invokeChaincode).not.toHaveBeenCalled();
  });

  it("should allow to invoke other chaincode only once", async () => {
    // Given
    const { internalStub, gcStub } = setupTest();
    const args = ["Contract:Method", "{}"];

    // When
    const calls = [
      await gcStub.invokeChaincode("chaincode-1", args, "channel-A"), // ok
      await gcStub.invokeChaincode("chaincode-2", args, "channel-A"), // ok
      await gcStub.invokeChaincode("chaincode-1", args, "channel-A").catch((e) => e),
      await gcStub.invokeChaincode("chaincode-1", args, "channel-B") // ok
    ];

    // Then
    expect(calls).toEqual([
      successInvoke,
      successInvoke,
      new DuplicateInvokeChaincodeError("chaincode-1", args, "channel-A"),
      successInvoke
    ]);

    expect(internalStub.invokeChaincode).toHaveBeenCalledTimes(3);
  });

  it("should allow to call DryRun before the actual invocation", async () => {
    // Given
    const { internalStub, gcStub } = setupTest();
    const args = ["Contract:Method", "{}"];
    const dryRunArgs = ["Contract:DryRun", "{}"];

    // When
    const calls = [
      await gcStub.invokeChaincode("chaincode-1", dryRunArgs, "channel-A"), // ok
      await gcStub.invokeChaincode("chaincode-1", dryRunArgs, "channel-A"), // ok
      await gcStub.invokeChaincode("chaincode-1", args, "channel-A"), // ok
      await gcStub.invokeChaincode("chaincode-1", dryRunArgs, "channel-A").catch((e) => e),
      await gcStub.invokeChaincode("chaincode-1", args, "channel-A").catch((e) => e)
    ];

    // Then
    expect(calls).toEqual([
      successInvoke,
      successInvoke,
      successInvoke,
      new DuplicateInvokeChaincodeError("chaincode-1", args, "channel-A"),
      new DuplicateInvokeChaincodeError("chaincode-1", args, "channel-A")
    ]);

    expect(internalStub.invokeChaincode).toHaveBeenCalledTimes(3);
  });

  it("should reject a same-channel invocation during a simulation", async () => {
    // Given
    const internalStub = new TestChaincodeStub([], {}, {});
    internalStub.invokeChaincode = jest.fn(internalStub.invokeChaincode);
    const gcStub = createGalaChainStub(internalStub, false, undefined);
    gcStub.setSimulation(true);
    const args = ["Contract:Transfer", "{}"];
    const channel = internalStub.getChannelID();

    // When
    const result = await gcStub.invokeChaincode("chaincode-1", args, channel).catch((e) => e);

    // Then
    expect(result).toEqual(new SimulatedInvokeChaincodeError("chaincode-1", args, channel));
    expect(internalStub.invokeChaincode).not.toHaveBeenCalled();
  });

  it("should allow a cross-channel invocation during a simulation", async () => {
    // Given
    const internalStub = new TestChaincodeStub([], {}, {});
    internalStub.invokeChaincode = jest.fn(internalStub.invokeChaincode);
    const gcStub = createGalaChainStub(internalStub, false, undefined);
    gcStub.setSimulation(true);
    const args = ["Contract:Transfer", "{}"];

    // When
    const result = await gcStub.invokeChaincode("chaincode-1", args, "other-channel");

    // Then
    expect(result).toEqual(successInvoke);
    expect(internalStub.invokeChaincode).toHaveBeenCalledWith("chaincode-1", args, "other-channel");
  });

  it("should reject a same-channel invocation named DryRun during a simulation", async () => {
    // Given
    const internalStub = new TestChaincodeStub([], {}, {});
    internalStub.invokeChaincode = jest.fn(internalStub.invokeChaincode);
    const gcStub = createGalaChainStub(internalStub, false, undefined);
    gcStub.setSimulation(true);
    const dryRunArgs = ["Contract:DryRun", "{}"];
    const channel = internalStub.getChannelID();

    // When
    const result = await gcStub.invokeChaincode("chaincode-1", dryRunArgs, channel).catch((e) => e);

    // Then
    expect(result).toEqual(new SimulatedInvokeChaincodeError("chaincode-1", dryRunArgs, channel));
    expect(internalStub.invokeChaincode).not.toHaveBeenCalled();
  });

  it("should refuse to flush writes during a simulation of a writable stub", async () => {
    // Given
    const internalStub = new TestChaincodeStub([], {}, {});
    internalStub.putState = jest.fn(internalStub.putState);
    const gcStub = createGalaChainStub(internalStub, false, undefined);
    await gcStub.putState("key", Buffer.from("value"));
    gcStub.setSimulation(true);

    // When
    const result = await gcStub.flushWrites().catch((e) => e);

    // Then
    expect(result).toBeInstanceOf(NotImplementedError);
    expect(internalStub.putState).not.toHaveBeenCalled();
  });

  it("should allow a same-channel invocation when not simulating", async () => {
    // Given
    const internalStub = new TestChaincodeStub([], {}, {});
    internalStub.invokeChaincode = jest.fn(internalStub.invokeChaincode);
    const gcStub = createGalaChainStub(internalStub, false, undefined);
    const args = ["Contract:Transfer", "{}"];
    const channel = internalStub.getChannelID();

    // When
    const result = await gcStub.invokeChaincode("chaincode-1", args, channel);

    // Then
    expect(result).toEqual(successInvoke);
    expect(internalStub.invokeChaincode).toHaveBeenCalledWith("chaincode-1", args, channel);
  });

  it("should treat an empty channel as the current channel", async () => {
    // Given
    const { internalStub, gcStub } = setupTest();
    const args = ["Contract:Method", "{}"];
    internalStub.getChannelID = jest.fn(() => "channel-A");

    // When
    const first = await gcStub.invokeChaincode("chaincode-1", args, "");
    const second = await gcStub.invokeChaincode("chaincode-1", args, "channel-A").catch((e) => e);

    // Then
    expect(first).toEqual(successInvoke);
    expect(second).toEqual(new DuplicateInvokeChaincodeError("chaincode-1", args, "channel-A"));
    expect(internalStub.invokeChaincode).toHaveBeenCalledTimes(1);
    expect(internalStub.invokeChaincode).toHaveBeenCalledWith("chaincode-1", args, "");
  });

  it("should treat a chaincode name with a channel suffix as the same target", async () => {
    // Given
    const { internalStub, gcStub } = setupTest();
    const args = ["Contract:Method", "{}"];

    // When
    const first = await gcStub.invokeChaincode("chaincode-1/channel-B", args, "");
    const second = await gcStub.invokeChaincode("chaincode-1", args, "channel-B").catch((e) => e);

    // Then
    expect(first).toEqual(successInvoke);
    expect(second).toEqual(new DuplicateInvokeChaincodeError("chaincode-1", args, "channel-B"));
    expect(internalStub.invokeChaincode).toHaveBeenCalledTimes(1);
    expect(internalStub.invokeChaincode).toHaveBeenCalledWith("chaincode-1/channel-B", args, "");
  });

  it.each([
    ["a version suffix", "chaincode-1:v2", ""],
    ["an empty channel suffix", "chaincode-1/", ""],
    ["a version and the current channel", "chaincode-1:v2", "channel-A"],
    ["a version and an empty channel suffix", "chaincode-1:v2/", ""]
  ])("should treat a chaincode name with %s as the same target", async (_case, name, channel) => {
    // Given
    const { internalStub, gcStub } = setupTest();
    const args = ["Contract:Method", "{}"];
    internalStub.getChannelID = jest.fn(() => "channel-A");

    // When
    const first = await gcStub.invokeChaincode("chaincode-1", args, "channel-A");
    const second = await gcStub.invokeChaincode(name, args, channel).catch((e) => e);

    // Then
    expect(first).toEqual(successInvoke);
    expect(second).toEqual(new DuplicateInvokeChaincodeError("chaincode-1", args, "channel-A"));
    expect(internalStub.invokeChaincode).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["chaincode-1", "", { name: "chaincode-1", channel: "channel-A" }],
    ["chaincode-1:v2", "", { name: "chaincode-1", channel: "channel-A" }],
    ["chaincode-1/", "", { name: "chaincode-1", channel: "channel-A" }],
    ["chaincode-1/channel-B", "", { name: "chaincode-1", channel: "channel-B" }],
    ["chaincode-1:v2/channel-B", "", { name: "chaincode-1", channel: "channel-B" }],
    ["chaincode-1:v2", "channel-B", { name: "chaincode-1", channel: "channel-B" }],
    ["chaincode-1/x", "channel-B", { name: "chaincode-1", channel: "x/channel-B" }]
  ])("should resolve %s on channel '%s' as Fabric does", (name, channel, expected) => {
    // When & Then
    expect(invocationTarget(name, channel, "channel-A")).toEqual(expected);
  });

  it.each([null, undefined])("should treat channel %s as the current channel", async (channel) => {
    // Given
    const { internalStub, gcStub } = setupTest();
    const args = ["Contract:Method", "{}"];
    internalStub.getChannelID = jest.fn(() => "channel-A");

    // When
    const first = await gcStub.invokeChaincode("chaincode-1", args, channel as unknown as string);
    const second = await gcStub.invokeChaincode("chaincode-1", args, "channel-A").catch((e) => e);

    // Then
    expect(first).toEqual(successInvoke);
    expect(second).toEqual(new DuplicateInvokeChaincodeError("chaincode-1", args, "channel-A"));
    expect(internalStub.invokeChaincode).toHaveBeenCalledTimes(1);
  });

  it("should record external chaincode invocation", async () => {
    // Given
    const { gcStub } = setupTest();
    const args = ["Contract:Method", "{}"];
    expect(gcStub.externalChaincodeWasInvoked).toBe(false);

    // When
    await gcStub.invokeChaincode("chaincode-1", args, "channel-A");

    // Then
    expect(gcStub.externalChaincodeWasInvoked).toBe(true);
  });

  it("should record external chaincode invocation for a DryRun method", async () => {
    // Given
    const { gcStub } = setupTest();
    const dryRunArgs = ["Contract:DryRun", "{}"];
    expect(gcStub.externalChaincodeWasInvoked).toBe(false);

    // When
    await gcStub.invokeChaincode("chaincode-1", dryRunArgs, "channel-A");

    // Then
    expect(gcStub.externalChaincodeWasInvoked).toBe(true);
  });
});

describe("unsupported state-changing methods", () => {
  it("should reject purgePrivateData instead of forwarding it to the stub", async () => {
    // Given
    const { internalStub, gcStub } = setupTest();
    internalStub.purgePrivateData = jest.fn(internalStub.purgePrivateData);

    // When
    const result = await Promise.resolve()
      .then(() => gcStub.purgePrivateData("collection", "key"))
      .catch((e) => e);

    // Then
    expect(result).toEqual(new NotImplementedError("purgePrivateData is not supported"));
    expect(internalStub.purgePrivateData).not.toHaveBeenCalled();
  });
});

describe("history query rejection handling", () => {
  it("should not leak an unhandled rejection when getHistoryForKey rejects", async () => {
    // Given
    const { internalStub, gcStub } = setupTest();
    const queryError = new Error("history query failed");
    internalStub.getHistoryForKey = jest.fn(() => Promise.reject(queryError)) as never;

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);

    // When
    const result = gcStub.getHistoryForKey("some-key");
    await expect(result).rejects.toThrow("history query failed");

    // Then
    await new Promise((resolve) => setTimeout(resolve, 20));
    process.off("unhandledRejection", onUnhandled);
    expect(unhandled).not.toContain(queryError);
  });
});

describe("otel fallback parent on stub", () => {
  it("should round-trip setActiveOtelSpan through the proxy", () => {
    // Given
    const { gcStub } = setupTest();
    const fakeSpan = { isRecording: () => true };

    // When
    gcStub.setActiveOtelSpan(fakeSpan as never);
    const stored = gcStub.getActiveOtelSpan();

    // Then
    expect(stored).toBe(fakeSpan);
  });
});

describe("read row count", () => {
  // A range response shaped like Fabric's: a promise of an iterator whose own async
  // iteration awaits the promise and calls the resolved iterator's next().
  const fabricLikeRange = (keys: string[]) => {
    const rows = keys.map((key) => ({ key, value: Buffer.from(key) }));
    let index = 0;
    const iterator = {
      next: async () =>
        index < rows.length ? { done: false, value: rows[index++] } : { done: true, value: undefined },
      close: async () => undefined
    };
    const promise = Promise.resolve(iterator) as Promise<typeof iterator> & AsyncIterable<CachedKV>;
    promise[Symbol.asyncIterator] = () => ({
      next: async () => {
        const resolved = await promise;
        return (await resolved.next()) as IteratorResult<CachedKV>;
      }
    });
    return promise;
  };

  it("should count a raw getState read", async () => {
    // Given
    const { gcStub } = setupTest({ a: "1", b: "2" });

    // When
    await gcStub.getState("a");
    await gcStub.getState("a");
    await gcStub.getState("b");

    // Then
    expect(gcStub.getReadRowCount()).toEqual(3);
    expect(Object.keys(gcStub.getReads())).toEqual([]);
  });

  it("should count rows read with explicit next() on the resolved iterator", async () => {
    // Given
    const { internalStub, gcStub } = setupTest();
    internalStub.getStateByRange = jest.fn(() =>
      fabricLikeRange(["a", "b", "c"])
    ) as unknown as typeof internalStub.getStateByRange;

    // When
    const iterator = (await gcStub.getStateByRange("a", "z")) as unknown as {
      next: () => Promise<{ done?: boolean }>;
    };
    while (!(await iterator.next()).done) {
      // consume
    }

    // Then
    expect(gcStub.getReadRowCount()).toEqual(3);
  });

  it("should count each row once when Fabric's async iteration goes through the resolved iterator", async () => {
    // Given
    const { internalStub, gcStub } = setupTest();
    internalStub.getStateByRange = jest.fn(() =>
      fabricLikeRange(["a", "b", "c"])
    ) as unknown as typeof internalStub.getStateByRange;

    // When
    const keys: string[] = [];
    for await (const kv of gcStub.getStateByRange("a", "z")) {
      keys.push(kv.key);
    }

    // Then
    expect(keys).toEqual(["a", "b", "c"]);
    expect(gcStub.getReadRowCount()).toEqual(3);
  });

  it("should charge rows an overlay hides from the caller", async () => {
    // Given
    const objectType = "TEST";
    const { internalStub, gcStub } = setupTest();
    const key1 = internalStub.createCompositeKey(objectType, ["1"]);
    const key2 = internalStub.createCompositeKey(objectType, ["2"]);
    await internalStub.putState(key1, Buffer.from("one"));
    await internalStub.putState(key2, Buffer.from("two"));
    await gcStub.deleteState(key1);

    // When
    const keys: string[] = [];
    for await (const kv of gcStub.getCachedStateByPartialCompositeKey(objectType, [])) {
      keys.push(kv.key);
    }

    // Then
    expect(keys).toEqual([key2]);
    expect(gcStub.getReadRowCount()).toEqual(2);
  });

  it("should count a nested context's reads in the enclosing stub", async () => {
    // Given
    const { gcStub } = setupTest({ a: "1", b: "2" });
    const nested = createGalaChainStub(gcStub, true, 0);

    // When
    await nested.getCachedState("a");
    await nested.getState("b");

    // Then
    expect(nested.getReadRowCount()).toEqual(2);
    expect(gcStub.getReadRowCount()).toEqual(2);
  });
});

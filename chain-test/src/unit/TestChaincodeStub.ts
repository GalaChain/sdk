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
  ChaincodeResponse,
  ClientIdentity,
  ChaincodeStub as FChaincodeStub,
  Iterators,
  StateQueryResponse
} from "fabric-shim";
import Long from "long";
import { nanoid } from "nanoid";

import { FabricIterable, asyncIterator, fabricIterable, filter } from "./FabricIterable";

/**
 * Minimal protobuf encoding of a ChaincodeInvocationSpec with the chaincode name and arguments.
 */
function encodeInvocationSpec(chaincodeName: string, args: string[]): Buffer {
  const varint = (n: number): Buffer => {
    const bytes: number[] = [];
    while (n > 127) {
      bytes.push((n & 127) | 128);
      n >>>= 7;
    }
    bytes.push(n);
    return Buffer.from(bytes);
  };
  const field = (num: number, value: Uint8Array): Buffer =>
    Buffer.concat([varint((num << 3) | 2), varint(value.length), value]);

  const chaincodeId = field(2, Buffer.from(chaincodeName));
  const input = Buffer.concat(args.map((a) => field(1, Buffer.from(a))));
  const chaincodeSpec = Buffer.concat([field(2, chaincodeId), field(3, input)]);
  return field(1, chaincodeSpec);
}

/**
 * Interface for the Hyperledger Fabric ChaincodeStub class type.
 * Extends the base FChaincodeStub with constructor and additional properties needed for testing.
 * @internal
 */
/* eslint-disable  @typescript-eslint/no-misused-new */
export interface ChaincodeStubClassType extends FChaincodeStub {
  new (client, channel_id, txId, chaincodeInput, signedProposal): ChaincodeStubClassType;

  creator: unknown;

  createCompositeKey(objectType: string, attributes: string[]): string;
}

// eslint-disable-next-line global-require
/* eslint-disable  @typescript-eslint/no-var-requires */
const ChaincodeStub = require("fabric-shim/lib/stub") as ChaincodeStubClassType;

const sampleIdBytes = Buffer.from(`-----BEGIN CERTIFICATE-----
MIICTzCCAfagAwIBAgIQKX7n2CQ9hyHjB/xBlumWmTAKBggqhkjOPQQDAjBmMQsw
CQYDVQQGEwJVUzETMBEGA1UECBMKQ2FsaWZvcm5pYTEWMBQGA1UEBxMNU2FuIEZy
YW5jaXNjbzERMA8GA1UEChMIcm9vdC5jb20xFzAVBgNVBAMTDnRsc2NhLnJvb3Qu
Y29tMB4XDTIxMTEwNTE0MTgwMFoXDTMxMTEwMzE0MTgwMFowVjELMAkGA1UEBhMC
VVMxEzARBgNVBAgTCkNhbGlmb3JuaWExFjAUBgNVBAcTDVNhbiBGcmFuY2lzY28x
GjAYBgNVBAMTEW9yZGVyZXIwLnJvb3QuY29tMFkwEwYHKoZIzj0CAQYIKoZIzj0D
AQcDQgAE8Kj9Ggxj2jPY+bPFJ4fS0yfDMf1RLqwzR+oL38MZ2Bb1PtjUhd6uayvl
qURcnkKPwwRlD8Rucu8NbooBXN1NK6OBlTCBkjAOBgNVHQ8BAf8EBAMCBaAwHQYD
VR0lBBYwFAYIKwYBBQUHAwEGCCsGAQUFBwMCMAwGA1UdEwEB/wQCMAAwKwYDVR0j
BCQwIoAgoOMq1siwgaiOmsuy+wG4hfxB0V5mD9FeuJGDYWNFCuowJgYDVR0RBB8w
HYIRb3JkZXJlcjAucm9vdC5jb22CCG9yZGVyZXIwMAoGCCqGSM49BAMCA0cAMEQC
IGYQH8J4+PICOoEcHZAuaQYh53DHSONgC1/A45aWNoE/AiAfnoxXiiD2f1MdiKx4
neOrBgBGMDzq2aBbdX5EeQZbAw==
-----END CERTIFICATE-----`);

/**
 * Creates a mock X.509 client identity for testing purposes.
 *
 * @param caUser - User identifier, typically in format "client|username"
 * @param mspId - Membership Service Provider ID
 * @returns Mock ClientIdentity with X.509 certificate information
 *
 * @example
 * ```typescript
 * const identity = x509Identity("client|alice", "CuratorOrg");
 * console.log(identity.getID()); // x509::/OU=client/CN=alice::...
 * ```
 */
export function x509Identity(caUser: string, mspId: string): ClientIdentity {
  const userInCert = caUser.replace("client|", "");
  const id = `x509::/OU=client/CN=${userInCert}::/C=US/ST=California/L=San Francisco/O=curator.local/CN=ca.curator.local`;

  return {
    assertAttributeValue(attrValue: string): boolean {
      throw new Error("Method 'assertAttributeValue' not implemented.");
    },
    getAttributeValue(attrName: string): string | null {
      throw new Error("Method 'getAttributeValue' not implemented.");
    },
    getMSPID: () => mspId,
    getID: () => id,
    getIDBytes: () => sampleIdBytes,
    // @ts-expect-error TS2353
    idBytes: sampleIdBytes,
    mspid: mspId
  };
}

const creatorMock = () => ({
  mspid: "CuratorOrg",
  id: "x509::/OU=client/CN=admin::/C=US/ST=California/L=San Francisco/O=curator.local/CN=ca.curator.local",
  idBytes: sampleIdBytes
});

/**
 * Mock implementation of Hyperledger Fabric ChaincodeStub for unit testing.
 *
 * Provides a complete testing environment that simulates blockchain state operations
 * without requiring an actual Fabric network. Supports state management, composite keys,
 * range queries, and identity mocking.
 *
 * @example
 * ```typescript
 * // Create stub with initial state
 * const stub = new TestChaincodeStub(
 *   ["methodName", "arg1", "arg2"],
 *   { "key1": "value1" },
 *   {}
 * );
 *
 * // Mock creator identity
 * stub.mockCreator("CuratorOrg", "client|admin");
 *
 * // Test state operations
 * await stub.putState("newKey", Buffer.from("newValue"));
 * const value = await stub.getState("newKey");
 * ```
 */
export class TestChaincodeStub extends ChaincodeStub {
  private static epoch = 0;
  public readonly state: Record<string, string>;
  public readonly writes: Record<string, string>;

  /**
   * Creates a new TestChaincodeStub instance.
   *
   * @param args - Array of arguments simulating chaincode invocation parameters
   * @param state - Initial blockchain state as key-value pairs
   * @param writes - Object to track state writes for testing assertions
   */
  constructor(
    args: string[],
    state: Record<string, string> | undefined,
    writes: Record<string, string> | undefined
  ) {
    super({}, "asset-channel", nanoid(), { getArgsList_asU8: () => args }, undefined);
    this.creator = creatorMock();
    this.state = state ?? {};
    this.writes = writes ?? {};
    this.setCurrentTime();

    TestChaincodeStub.epoch += 1;

    // eslint-disable-next-line @typescript-eslint/ban-ts-comment
    // @ts-ignore
    this.signedProposal = {
      proposal: {
        header: {
          channelHeader: {
            epoch: 0
          }
        },
        // Same shape as the generated ChaincodeProposalPayload set by fabric-shim.
        // The proposal carries the stub arguments, as for a direct client request.
        payload: {
          getInput_asU8: () => encodeInvocationSpec("basic-asset", args)
        }
      }
    };
  }

  private static prevTxTimestamp: Date | undefined;

  private setCurrentTime(): void {
    // We observed that with higly optimized testing code with a very short
    // latency, test process may fail silently with no stack trace because
    // of (1) a timestamp collision, or (2) a timestamp that equals or exceeds
    // the current time.
    //
    // To avoid this, we first force the timestamp to be at least 100 ms
    // in the past, and then in case of a timestamp collision, we increment
    // the timestamp by 1 millisecond.
    //
    let time = new Date(Date.now() - 100);

    const prevTxTimestamp = TestChaincodeStub?.prevTxTimestamp ?? new Date(0);
    if (time.getTime() <= prevTxTimestamp.getTime()) {
      time = new Date(prevTxTimestamp.getTime() + 1);
    }

    TestChaincodeStub.prevTxTimestamp = time;

    const unixMilliseconds = time.getTime();
    const seconds = Long.fromNumber(unixMilliseconds / 1_000);
    const nanos = (unixMilliseconds % 1_000) * 1_000_000;

    // eslint-disable-next-line @typescript-eslint/ban-ts-comment
    // @ts-ignore
    this.txTimestamp = {
      seconds,
      nanos,
      getSeconds: () => seconds,
      getNanos: () => nanos
    };
  }

  /**
   * Creates a client identity for the specified user and MSP.
   *
   * @param caUser - User identifier
   * @param mspId - Membership Service Provider ID
   * @returns ClientIdentity for the specified user
   */
  public getClientIdentity(caUser: string, mspId: string): ClientIdentity {
    return x509Identity(caUser, mspId);
  }

  /**
   * Adds a key-value pair to the mock blockchain state.
   *
   * @param key - State key
   * @param value - State value
   */
  public mockState(key: string, value: string): void {
    this.state[key] = value;
  }

  /**
   * Sets the mock creator identity for transactions.
   *
   * @param mspId - Membership Service Provider ID
   * @param caUser - User identifier
   */
  public mockCreator(mspId: string, caUser: string): void {
    this.creator = x509Identity(caUser, mspId);
  }

  /**
   * Stores a key-value pair in the blockchain state.
   * Updates both the current state and writes tracking.
   */
  putState: (key: string, value: Uint8Array) => Promise<void> = (key, value) => {
    const valueString = value.toString();
    this.state[key] = valueString;
    this.writes[key] = valueString;

    return Promise.resolve();
  };

  /**
   * Deletes a key from the blockchain state.
   * Removes from current state and marks as deleted in writes tracking.
   */
  deleteState: (key: string) => Promise<void> = (key) => {
    delete this.state[key];
    this.writes[key] = "";

    return Promise.resolve();
  };

  /**
   * Retrieves a value from the blockchain state by key.
   * Returns empty buffer if key doesn't exist.
   */
  getState: (key: string) => Promise<Uint8Array> = (key) => {
    const response = this.state[key] ?? "";
    return Promise.resolve(Buffer.from(response));
  };

  /**
   * Retrieves state entries that match a partial composite key.
   * Used for querying related objects by their composite key prefix.
   */
  getStateByPartialCompositeKey: (objectType: string, attributes: string[]) => FabricIterable<Iterators.KV> =
    (objectType, attributes) => {
      const partialCompositeKey = this.createCompositeKey(objectType, attributes);

      const kvs: Iterators.KV[] = Object.entries(this.state)
        .filter(([k]) => k.startsWith(partialCompositeKey))
        .map(([k, v]) => ({ namespace: "test-chaincode-name", key: k, value: Buffer.from(v) }));

      return fabricIterable(asyncIterator(kvs));
    };

  /**
   * Retrieves state entries by partial composite key with pagination support.
   *
   * @param indexKey - Index key for the composite key
   * @param keyParts - Parts of the composite key to match
   * @returns Iterable query response with pagination metadata
   */
  getStateByPartialCompositeKeyWithPagination(
    indexKey: string,
    keyParts: string[]
  ): Promise<StateQueryResponse<Iterators.StateQueryIterator>> & AsyncIterable<Iterators.KV> {
    const partialKey = "\u0000" + [indexKey, ...keyParts].join("\u0000");
    const keys = Object.keys(this.state)
      .filter((k) => k.startsWith(partialKey))
      .sort();

    const kvs: Iterators.KV[] = keys.map((key) => ({
      key,
      value: Buffer.from(this.state[key]),
      namespace: "???"
    }));

    const iterator = fabricIterable<Iterators.KV>(asyncIterator(kvs));

    // eslint-disable-next-line @typescript-eslint/ban-ts-comment
    // @ts-ignore
    iterator.metadata = {
      bookmark: "",
      fetchedRecordsCount: kvs.length
    };

    // eslint-disable-next-line @typescript-eslint/ban-ts-comment
    // @ts-ignore
    return iterator;
  }

  /**
   * Retrieves state entries within a specified key range.
   *
   * @param start - Start key (inclusive)
   * @param end - End key (exclusive)
   * @returns Iterable of key-value pairs within the range
   */
  getStateByRange(
    start: string,
    end: string
  ): Promise<Iterators.StateQueryIterator> & AsyncIterable<Iterators.KV> {
    const keys = Object.keys(this.state).sort();

    const kvs: Iterators.KV[] = keys.map((key) => ({
      key,
      value: Buffer.from(this.state[key]),
      namespace: "???"
    }));

    const iterator = asyncIterator(kvs);
    const filtered = filter((obj) => obj.key >= start && obj.key < end, iterator);
    return fabricIterable<Iterators.KV>(filtered);
  }

  /**
   * Retrieves the modification history of a key. The mock state keeps only the
   * current value, not a version log, so this returns a single entry for the key's
   * current value (or none if the key is absent) rather than every past revision.
   *
   * @param key - State key
   * @returns Promise resolving to an iterator over the key's modification history
   */
  getHistoryForKey(
    key: string
  ): Promise<Iterators.HistoryQueryIterator> & AsyncIterable<Iterators.KeyModification> {
    const value = this.state[key];
    const entries: Iterators.KeyModification[] =
      value === undefined
        ? []
        : [
            {
              value: Buffer.from(value),
              isDelete: false,
              timestamp: { seconds: Long.fromNumber(0), nanos: 0 },
              txId: "test-history-tx"
            }
          ];
    let index = 0;

    const iterator = {
      next: async () => {
        if (index < entries.length) {
          return { value: entries[index++], done: false };
        }
        return { value: undefined, done: true };
      },
      close: async () => undefined
    };

    // eslint-disable-next-line @typescript-eslint/ban-ts-comment
    // @ts-ignore
    return Promise.resolve(iterator);
  }

  /**
   * Mock implementation of chaincode invocation.
   * Always returns a successful response for testing purposes.
   *
   * @param chaincodeName - Name of the chaincode to invoke (unused in mock)
   * @param args - Arguments to pass to the chaincode (unused in mock)
   * @param channel - Channel name (unused in mock)
   * @returns Promise resolving to a successful ChaincodeResponse
   */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  async invokeChaincode(chaincodeName: string, args: string[], channel: string): Promise<ChaincodeResponse> {
    return {
      status: 200,
      message: "This is a test success response"
    };
  }
}

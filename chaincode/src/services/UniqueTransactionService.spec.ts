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
import { BatchDto, InvalidCompositeKeyError, UserAlias, createValidDTO } from "@gala-chain/api";
import {
  TestChaincode,
  fixture,
  transactionError,
  transactionErrorKey,
  transactionSuccess,
  users,
  writesMap
} from "@gala-chain/test";
import { plainToInstance } from "class-transformer";

import TestGalaContract, { KVDto, SuperheroDto } from "../__test__/TestGalaContract";
import { CallerUniqueTransaction, UniqueTransaction } from "./UniqueTransaction";
import { UniqueTransactionConflictError } from "./UniqueTransactionError";
import { UniqueTransactionService } from "./UniqueTransactionService";

describe("UniqueTransactionService", () => {
  it("should not error if transaction with uniqueKey does not exist on chain", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);
    const adminPrivateKey = process.env.DEV_ADMIN_PRIVATE_KEY as string;

    const dto = await createValidDTO(SuperheroDto, {
      name: "foo",
      age: 2,
      uniqueKey: "foo1"
    })
      .withOperation("asset-channel_basic-asset_TestGalaContract:CreateSuperhero")
      .signed(adminPrivateKey);

    const saveResponse = await chaincode.invoke("TestGalaContract:CreateSuperhero", dto.serialize());
    expect(saveResponse).toEqual(transactionSuccess());
  });

  it("should error if transaction with uniqueKey already exists on chain", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);

    const dto = await createValidDTO(SuperheroDto, {
      name: "foo",
      age: 2,
      uniqueKey: "foo2"
    });

    await chaincode.invoke("TestGalaContract:CreateSuperhero", dto.serialize());

    const saveResponse = await chaincode.invoke("TestGalaContract:CreateSuperhero", dto.serialize());
    expect(saveResponse).toEqual(transactionError());
  });

  it("should consume uniqueKey when the submit handler fails", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);
    const dto = await createValidDTO(KVDto, {
      uniqueKey: "failed-submit-uk",
      key: "should-not-persist",
      value: "robot"
    });

    // When
    const first = await chaincode.invoke("TestGalaContract:ErrorAfterPutKv", dto.serialize());
    const second = await chaincode.invoke("TestGalaContract:ErrorAfterPutKv", dto.serialize());

    // Then the business write is discarded, but the uniqueKey is consumed
    expect(first).toEqual(transactionError());
    expect(chaincode.getStateAll()["should-not-persist"]).toBeUndefined();
    expect(second).toEqual(transactionErrorKey("UNIQUE_TRANSACTION_CONFLICT"));
  });

  it("keeps a rollback-with-effect proof available when an atomic batch aborts", async () => {
    // Given a no-partial-success batch whose first op records a proof and credits a
    // value, and whose second op fails on a duplicate request key
    const chaincode = new TestChaincode([TestGalaContract]);
    const batchSubmit = plainToInstance(BatchDto, {
      uniqueKey: "batch-with-proof",
      operations: [
        { method: "PutKvWithProof", dto: { key: "credited-key", value: "proof-1", uniqueKey: "op-1" } },
        { method: "PutKv", dto: { key: "other-key", value: "v", uniqueKey: "op-1" } }
      ],
      noPartialSuccess: true
    });

    // When the batch aborts
    const response = await chaincode.invoke("TestGalaContract:BatchSubmit", batchSubmit.serialize());

    // Then the credited value is rolled back and the proof is not consumed
    expect(response).toEqual(transactionErrorKey("BATCH_PARTIAL_SUCCESS_REQUIRED"));
    expect(chaincode.getStateAll()["credited-key"]).toBeUndefined();

    // And the same proof can be recorded again in a fresh transaction
    const retry = await createValidDTO(KVDto, {
      key: "credited-key",
      value: "proof-1",
      uniqueKey: "retry-1"
    });
    const retryResponse = await chaincode.invoke("TestGalaContract:PutKvWithProof", retry.serialize());
    expect(retryResponse).toEqual(transactionSuccess());
    expect(chaincode.getStateAll()["credited-key"]).toBeDefined();
  });

  it("rejects a key an eth signer consumed before its identity was registered", async () => {
    // Given a key already consumed while the signer was an unregistered eth address
    const ethAddress = users.testUser1.ethAddress;
    const consumed = new CallerUniqueTransaction();
    consumed.caller = `eth|${ethAddress}`;
    consumed.uniqueKey = "shared-uk";
    consumed.created = 1;
    consumed.transactionId = "old-tx";

    // and a context for the same signer now registered under a client alias
    const { ctx } = fixture(TestGalaContract)
      .callingUser({ alias: "client|alice" as UserAlias, ethAddress, roles: users.testUser1.roles })
      .savedState(consumed);

    // When & Then the same key conflicts under the new alias
    await expect(UniqueTransactionService.ensureUniqueTransaction(ctx, "shared-uk")).rejects.toThrow(
      UniqueTransactionConflictError
    );
  });

  it("rejects a key already consumed under the registered alias scope", async () => {
    // Given a key consumed under the registered alias scope
    const ethAddress = users.testUser1.ethAddress;
    const consumed = new CallerUniqueTransaction();
    consumed.caller = "client|alice";
    consumed.uniqueKey = "alias-uk";
    consumed.created = 1;
    consumed.transactionId = "old-tx";

    const { ctx } = fixture(TestGalaContract)
      .callingUser({ alias: "client|alice" as UserAlias, ethAddress, roles: users.testUser1.roles })
      .savedState(consumed);

    // When & Then the key still conflicts even though the scope is now the address
    await expect(UniqueTransactionService.ensureUniqueTransaction(ctx, "alias-uk")).rejects.toThrow(
      UniqueTransactionConflictError
    );
  });

  it("records a key for an identity whose certificate subject uses an unsupported layout", async () => {
    // Given a caller with no application alias or address, whose authorized
    // certificate subject does not follow the OU-first layout
    const { ctx } = fixture(TestGalaContract);
    ctx.clientIdentity = {
      getMSPID: () => "CuratorOrg",
      getID: () => "x509::/CN=curator-admin/C=US::/C=US/CN=ca.curator.local",
      getIDBytes: () => Buffer.from(""),
      assertAttributeValue: () => {
        throw new Error("Method 'assertAttributeValue' not implemented.");
      },
      getAttributeValue: () => null
    } as unknown as typeof ctx.clientIdentity;

    // When & Then the unique key is recorded without a certificate format error
    await expect(
      UniqueTransactionService.ensureUniqueTransaction(ctx, "ca-layout-uk")
    ).resolves.toBeUndefined();
  });

  it("keeps a certificate caller's keys apart from an application alias with the same text", async () => {
    // Given a key consumed by an application account whose alias reads like the
    // certificate scope of an MSP named "client"
    const id = "x509::/CN=bob::/C=US/CN=ca.local";
    const consumed = new CallerUniqueTransaction();
    consumed.caller = `client|${id}`;
    consumed.uniqueKey = "shared-text-uk";
    consumed.created = 1;
    consumed.transactionId = "other-principal-tx";

    const { ctx } = fixture(TestGalaContract).savedState(consumed);
    ctx.clientIdentity = {
      getMSPID: () => "client",
      getID: () => id,
      getIDBytes: () => Buffer.from(""),
      assertAttributeValue: () => {
        throw new Error("Method 'assertAttributeValue' not implemented.");
      },
      getAttributeValue: () => null
    } as unknown as typeof ctx.clientIdentity;

    // When & Then the certificate caller can still use the same key
    await expect(
      UniqueTransactionService.ensureUniqueTransaction(ctx, "shared-text-uk")
    ).resolves.toBeUndefined();
  });

  it("rejects a key a certificate caller consumed under the old parsed-alias scope", async () => {
    // Given a key consumed before this version under the parsed CA-identity
    // alias scope of a certificate caller with no address or application alias
    const consumed = new CallerUniqueTransaction();
    consumed.caller = "client|alice";
    consumed.uniqueKey = "ca-legacy-uk";
    consumed.created = 1;
    consumed.transactionId = "old-tx";

    // and a context for the same certificate, whose subject parses to that alias
    const { ctx } = fixture(TestGalaContract).savedState(consumed);
    ctx.clientIdentity = {
      getMSPID: () => "CuratorOrg",
      getID: () => "x509::/OU=client/CN=alice::/C=US/CN=ca.curator.local",
      getIDBytes: () => Buffer.from(""),
      assertAttributeValue: () => {
        throw new Error("Method 'assertAttributeValue' not implemented.");
      },
      getAttributeValue: () => null
    } as unknown as typeof ctx.clientIdentity;

    // When & Then the key still conflicts even though the scope is now the Fabric identity
    await expect(UniqueTransactionService.ensureUniqueTransaction(ctx, "ca-legacy-uk")).rejects.toThrow(
      UniqueTransactionConflictError
    );
  });

  it("does not let a global key block a later caller-scoped use of the same key", async () => {
    // Given a key already consumed as a global record
    const ethAddress = users.testUser1.ethAddress;
    const { ctx } = fixture(TestGalaContract).callingUser({
      alias: "client|alice" as UserAlias,
      ethAddress,
      roles: users.testUser1.roles
    });
    await UniqueTransactionService.ensureUniqueTransaction(ctx, "shared-global", { global: true });

    // When & Then a caller-scoped use of the same key is still allowed
    await expect(
      UniqueTransactionService.ensureUniqueTransaction(ctx, "shared-global")
    ).resolves.toBeUndefined();
  });

  it("still rejects a repeated global use of the same key", async () => {
    // Given a key already consumed as a global record
    const { ctx } = fixture(TestGalaContract).callingUser({
      alias: "client|alice" as UserAlias,
      ethAddress: users.testUser1.ethAddress,
      roles: users.testUser1.roles
    });
    await UniqueTransactionService.ensureUniqueTransaction(ctx, "repeat-global", { global: true });

    // When & Then a second global use conflicts
    await expect(
      UniqueTransactionService.ensureUniqueTransaction(ctx, "repeat-global", { global: true })
    ).rejects.toThrow(UniqueTransactionConflictError);
  });

  it("rejects a global key already stored as a legacy single-part record", async () => {
    // Given a key consumed before scoping, stored without a caller
    const legacy = new UniqueTransaction();
    legacy.uniqueKey = "global-legacy-uk";
    legacy.created = 1;
    legacy.transactionId = "old-tx";
    const { ctx } = fixture(TestGalaContract).savedState(legacy);

    // When & Then a global use of the same key still conflicts
    await expect(
      UniqueTransactionService.ensureUniqueTransaction(ctx, "global-legacy-uk", { global: true })
    ).rejects.toThrow(UniqueTransactionConflictError);
  });

  it("rejects a uniqueKey whose NUL separators could collide with another caller's record", async () => {
    // Given a two-part record stored for another caller
    const other = new CallerUniqueTransaction();
    other.caller = "client|alice";
    other.uniqueKey = "shared-uk";
    other.created = 1;
    other.transactionId = "old-tx";

    const { ctx } = fixture(TestGalaContract)
      .callingUser({
        alias: "client|bob" as UserAlias,
        ethAddress: users.testUser1.ethAddress,
        roles: users.testUser1.roles
      })
      .savedState(other);

    // and a uniqueKey crafted so its NUL separator serializes like that two-part key
    const craftedKey = `client|alice${"\u0000"}shared-uk`;

    // When & Then the crafted key is rejected before it can read the other record
    await expect(UniqueTransactionService.ensureUniqueTransaction(ctx, craftedKey)).rejects.toThrow(
      InvalidCompositeKeyError
    );
  });

  it("rejects a key consumed before key rotation when the signing address changes", async () => {
    // Given a key consumed under the old signing address
    const oldAddress = users.testUser1.ethAddress;
    const newAddress = users.testUser2.ethAddress;
    const alias = "client|alice" as UserAlias;

    const consumed = new CallerUniqueTransaction();
    consumed.caller = alias;
    consumed.uniqueKey = "rotation-uk";
    consumed.created = 1;
    consumed.transactionId = "old-tx";

    // and a context where the same alias now signs with a different key (rotation)
    const { ctx } = fixture(TestGalaContract)
      .callingUser({ alias, ethAddress: newAddress, roles: users.testUser1.roles })
      .savedState(consumed);

    // When & Then the key still conflicts because the alias record persists
    await expect(UniqueTransactionService.ensureUniqueTransaction(ctx, "rotation-uk")).rejects.toThrow(
      UniqueTransactionConflictError
    );
  });

  it("writes an alias-scoped record so rotation cannot evade replay detection", async () => {
    // Given a context whose signing address differs from the alias
    const ethAddress = users.testUser1.ethAddress;
    const alias = "client|alice" as UserAlias;

    const { ctx } = fixture(TestGalaContract).callingUser({
      alias,
      ethAddress,
      roles: users.testUser1.roles
    });

    // When a unique key is consumed
    await UniqueTransactionService.ensureUniqueTransaction(ctx, "write-alias-uk");

    // Then there is both an address-scoped and an alias-scoped write
    const stub = ctx.stub as unknown as { getWrites(): Record<string, Uint8Array> };
    const writes = stub.getWrites();
    const callers = Object.values(writes)
      .filter((v) => v.length > 0)
      .map((v) => JSON.parse(Buffer.from(v).toString("utf8")) as { caller?: string })
      .filter((r) => r.caller !== undefined)
      .map((r) => r.caller!);
    expect(callers).toContain(`eth|${ethAddress}`);
    expect(callers).toContain(alias);
  });

  it("rejects a key already stored without a caller", async () => {
    const legacy = new UniqueTransaction();
    legacy.uniqueKey = "legacy-uk";
    legacy.created = 1;
    legacy.transactionId = "old-tx";
    const chaincode = new TestChaincode([TestGalaContract], writesMap(legacy));
    const dto = await createValidDTO(KVDto, {
      key: "legacy-key",
      value: "v",
      uniqueKey: "legacy-uk"
    });

    const response = await chaincode.invoke("TestGalaContract:PutKv", dto.serialize());

    expect(response).toEqual(transactionErrorKey("UNIQUE_TRANSACTION_CONFLICT"));
  });
});

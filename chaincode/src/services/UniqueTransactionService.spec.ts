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
import { BatchDto, createValidDTO } from "@gala-chain/api";
import {
  TestChaincode,
  transactionError,
  transactionErrorKey,
  transactionSuccess,
  writesMap
} from "@gala-chain/test";
import { plainToInstance } from "class-transformer";

import TestGalaContract, { KVDto, SuperheroDto } from "../__test__/TestGalaContract";
import { UniqueTransaction } from "./UniqueTransaction";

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

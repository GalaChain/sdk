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
  ApplyRequestsDto,
  GalaChainResponse,
  GalaChainResponseType,
  RangedChainObject,
  UpdateUserRolesDto,
  createValidSubmitDTO
} from "@gala-chain/api";
import { TestChaincode, fixture, transactionSuccess, users } from "@gala-chain/test";
import { plainToInstance } from "class-transformer";

import TestGalaContract, { KVDto } from "../__test__/TestGalaContract";
import {
  REQUEST_QUEUE_INDEX_KEY,
  RequestMethodHandler,
  applySavedRequests,
  saveRequest
} from "./GalaTransactionRequest";
import { PublicKeyContract } from "./PublicKeyContract";
import { createRegisteredUser } from "./authenticate.testutils.spec";

describe("ApplyRequests uniqueKey", () => {
  it("echoes the queued request uniqueKey on each applied item", async () => {
    const chaincode = new TestChaincode([TestGalaContract, PublicKeyContract]);
    const applier = await createRegisteredUser(chaincode);
    const grantRoles = await createValidSubmitDTO(UpdateUserRolesDto, {
      user: applier.alias,
      roles: ["REQUEST_APPLIER"]
    })
      .withOperation("asset-channel_basic-asset_PublicKeyContract:UpdateUserRoles")
      .signed(process.env.DEV_ADMIN_PRIVATE_KEY as string);
    expect(await chaincode.invoke("PublicKeyContract:UpdateUserRoles", grantRoles)).toEqual(
      transactionSuccess()
    );

    const requestDto = plainToInstance(KVDto, {
      key: "queued-key",
      value: "queued-value",
      uniqueKey: "request-uk-1"
    })
      .withOperation("asset-channel_basic-asset_TestGalaContract:RequestPutKv")
      .signed(process.env.DEV_ADMIN_PRIVATE_KEY as string);
    const requestResponse = await chaincode.invoke("TestGalaContract:RequestPutKv", requestDto.serialize());
    expect(requestResponse).toEqual(transactionSuccess({ scheduled: true }));

    const applyDto = plainToInstance(ApplyRequestsDto, {
      uniqueKey: "apply-uk-1",
      minDelayMs: 0
    })
      .withOperation("asset-channel_basic-asset_TestGalaContract:ApplyRequests")
      .signed(applier.privateKey);
    const applyResponse = await chaincode.invoke("TestGalaContract:ApplyRequests", applyDto.serialize());

    expect(applyResponse).toEqual(
      transactionSuccess([
        {
          requestKey: expect.any(String),
          callingUser: "client|admin",
          uniqueKey: "request-uk-1",
          result: {
            Status: GalaChainResponseType.Success,
            Data: { key: "queued-key", value: "queued-value" }
          }
        }
      ])
    );
    expect(await chaincode.invoke("TestGalaContract:Get", "queued-key")).toEqual(
      transactionSuccess("queued-value")
    );
  });

  it("fails the apply transaction when a queued request errors after invoking external chaincode", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract, PublicKeyContract]);
    const applier = await createRegisteredUser(chaincode);
    const grantRoles = await createValidSubmitDTO(UpdateUserRolesDto, {
      user: applier.alias,
      roles: ["REQUEST_APPLIER"]
    })
      .withOperation("asset-channel_basic-asset_PublicKeyContract:UpdateUserRoles")
      .signed(process.env.DEV_ADMIN_PRIVATE_KEY as string);
    expect(await chaincode.invoke("PublicKeyContract:UpdateUserRoles", grantRoles)).toEqual(
      transactionSuccess()
    );

    const requestDto = plainToInstance(KVDto, {
      key: "queued-key",
      value: "queued-value",
      uniqueKey: "request-uk-external"
    })
      .withOperation("asset-channel_basic-asset_TestGalaContract:RequestErrorAfterExternalCall")
      .signed(process.env.DEV_ADMIN_PRIVATE_KEY as string);
    expect(
      await chaincode.invoke("TestGalaContract:RequestErrorAfterExternalCall", requestDto.serialize())
    ).toEqual(transactionSuccess({ scheduled: true }));

    const applyDto = plainToInstance(ApplyRequestsDto, {
      uniqueKey: "apply-uk-external",
      minDelayMs: 0
    })
      .withOperation("asset-channel_basic-asset_TestGalaContract:ApplyRequests")
      .signed(applier.privateKey);

    // When
    const applyResponse = chaincode.invoke("TestGalaContract:ApplyRequests", applyDto.serialize());

    // Then
    await expect(applyResponse).rejects.toEqual(expect.stringMatching(/External chaincode call succeeded/));
    expect(await chaincode.invoke("TestGalaContract:Get", "queued-key")).toEqual(transactionSuccess(""));
  });
});

describe("saveRequest duplicate key", () => {
  it("rejects a second save of the same method within one transaction", async () => {
    // Given
    const contractName = "TestGalaContract";
    const { ctx } = fixture(TestGalaContract).callingUser(users.testUser1);

    await saveRequest(
      ctx,
      contractName,
      "TestGalaContract:ApplyPutKv",
      { key: "k1", value: "v1" },
      "request-uk-1"
    );

    // When & Then
    await expect(
      saveRequest(
        ctx,
        contractName,
        "TestGalaContract:ApplyPutKv",
        { key: "k2", value: "v2" },
        "request-uk-2"
      )
    ).rejects.toThrow(/already scheduled/);
  });

  it("allows different request methods within one transaction", async () => {
    // Given
    const contractName = "TestGalaContract";
    const { ctx } = fixture(TestGalaContract).callingUser(users.testUser1);

    // When
    const first = await saveRequest(
      ctx,
      contractName,
      "TestGalaContract:ApplyPutKv",
      { key: "k1", value: "v1" },
      "request-uk-1"
    );
    const second = await saveRequest(
      ctx,
      contractName,
      "TestGalaContract:ApplyErrorAfterExternalCall",
      { key: "k2", value: "v2" },
      "request-uk-2"
    );

    // Then
    expect(first).toEqual({ scheduled: true });
    expect(second).toEqual({ scheduled: true });
  });
});

describe("applySavedRequests handler results", () => {
  it("treats a returned error response as a failure and discards its writes", async () => {
    // Given
    const contractName = "TestGalaContract";
    const { ctx } = fixture(TestGalaContract).callingUser(users.testUser1);

    const handlers: Record<string, RequestMethodHandler> = {
      ["TestGalaContract:ApplyPutKv"]: async (sandboxCtx, params) => {
        await sandboxCtx.stub.putState(String(params.key), Buffer.from(String(params.value ?? "")));
        return GalaChainResponse.Error(new Error("handler failed"));
      }
    };

    await saveRequest(
      ctx,
      contractName,
      "TestGalaContract:ApplyPutKv",
      { key: "queued-key", value: "queued-value" },
      "request-uk-1"
    );
    await ctx.stub.flushWrites();
    ctx.stub.setWrites({});
    ctx.stub.setDeletes({});

    const dto = plainToInstance(ApplyRequestsDto, { uniqueKey: "apply-uk", minDelayMs: 0 });

    // When
    const applied = await applySavedRequests(ctx, contractName, dto, handlers);

    // Then
    expect(applied).toHaveLength(1);
    expect(applied[0].result.Status).toEqual(GalaChainResponseType.Error);
    expect(ctx.stub.getWrites()["queued-key"]).toBeUndefined();
  });
});

describe("applySavedRequests thrown values", () => {
  it("records a handler that throws null as a failed item and continues", async () => {
    // Given
    const contractName = "TestGalaContract";
    const { ctx } = fixture(TestGalaContract).callingUser(users.testUser1);

    const handlers: Record<string, RequestMethodHandler> = {
      ["TestGalaContract:ThrowNull"]: async () => {
        throw null;
      },
      ["TestGalaContract:ApplyPutKv"]: async (sandboxCtx, params) => {
        await sandboxCtx.stub.putState(String(params.key), Buffer.from(String(params.value ?? "")));
        return { key: params.key, value: params.value };
      }
    };

    await saveRequest(ctx, contractName, "TestGalaContract:ThrowNull", {}, "request-uk-null");
    await saveRequest(
      ctx,
      contractName,
      "TestGalaContract:ApplyPutKv",
      { key: "queued-key", value: "queued-value" },
      "request-uk-1"
    );
    await ctx.stub.flushWrites();
    ctx.stub.setWrites({});
    ctx.stub.setDeletes({});

    const dto = plainToInstance(ApplyRequestsDto, { uniqueKey: "apply-uk", minDelayMs: 0 });

    // When
    const applied = await applySavedRequests(ctx, contractName, dto, handlers);

    // Then
    expect(applied.map((a) => a.result.Status).sort()).toEqual(
      [GalaChainResponseType.Error, GalaChainResponseType.Success].sort()
    );
  });
});

describe("applySavedRequests repeated sweeps", () => {
  it("applies a saved request at most once across sweeps in the same transaction", async () => {
    // Given
    const contractName = "TestGalaContract";
    const { ctx } = fixture(TestGalaContract).callingUser(users.testUser1);

    let applyCount = 0;
    const handlers: Record<string, RequestMethodHandler> = {
      ["TestGalaContract:ApplyPutKv"]: async (sandboxCtx, params) => {
        applyCount += 1;
        await sandboxCtx.stub.putState(String(params.key), Buffer.from(String(params.value ?? "")));
        return { key: params.key, value: params.value };
      }
    };

    // Commit a queued request, then start the sweeps with a fresh write cache so the row
    // is only present in committed state, as it would be in a later transaction.
    await saveRequest(
      ctx,
      contractName,
      "TestGalaContract:ApplyPutKv",
      { key: "queued-key", value: "queued-value" },
      "request-uk-1"
    );
    await ctx.stub.flushWrites();
    ctx.stub.setWrites({});
    ctx.stub.setDeletes({});

    const dto = plainToInstance(ApplyRequestsDto, { uniqueKey: "apply-uk", minDelayMs: 0 });

    // When
    const first = await applySavedRequests(ctx, contractName, dto, handlers);
    const second = await applySavedRequests(ctx, contractName, dto, handlers);

    // Then
    expect(first).toHaveLength(1);
    expect(first[0].uniqueKey).toEqual("request-uk-1");
    expect(first[0].callingUser).toEqual(users.testUser1.identityKey);
    expect(first[0].requestKey).toEqual(expect.any(String));
    expect(second).toHaveLength(0);
    expect(applyCount).toEqual(1);
  });

  it("removes a parseable row without a request shape and still applies later requests", async () => {
    // Given
    const contractName = "TestGalaContract";
    const { ctx } = fixture(TestGalaContract).callingUser(users.testUser1);

    const handlers: Record<string, RequestMethodHandler> = {
      ["TestGalaContract:ApplyPutKv"]: async (sandboxCtx, params) => {
        await sandboxCtx.stub.putState(String(params.key), Buffer.from(String(params.value ?? "")));
        return { key: params.key, value: params.value };
      }
    };

    const nullRowKey = RangedChainObject.getRangedKeyFromParts(REQUEST_QUEUE_INDEX_KEY, [
      contractName,
      "0000000000000001",
      "TestGalaContract:ApplyPutKv",
      "null-row-tx"
    ]);
    await ctx.stub.putState(nullRowKey, Buffer.from("null"));
    await saveRequest(
      ctx,
      contractName,
      "TestGalaContract:ApplyPutKv",
      { key: "queued-key", value: "queued-value" },
      "request-uk-1"
    );
    await ctx.stub.flushWrites();
    ctx.stub.setWrites({});
    ctx.stub.setDeletes({});

    const dto = plainToInstance(ApplyRequestsDto, { uniqueKey: "apply-uk", minDelayMs: 0 });

    // When
    const applied = await applySavedRequests(ctx, contractName, dto, handlers);

    // Then
    expect(applied).toHaveLength(2);
    expect(applied[0].requestKey).toEqual(nullRowKey);
    expect(applied[0].result.Status).toEqual(GalaChainResponseType.Error);
    expect(applied[1].result.Status).toEqual(GalaChainResponseType.Success);
    expect(ctx.stub.getDeletes()[nullRowKey]).toBe(true);
  });

  it("removes a malformed row and still applies later eligible requests", async () => {
    // Given
    const contractName = "TestGalaContract";
    const { ctx } = fixture(TestGalaContract).callingUser(users.testUser1);

    let applyCount = 0;
    const handlers: Record<string, RequestMethodHandler> = {
      ["TestGalaContract:ApplyPutKv"]: async (sandboxCtx, params) => {
        applyCount += 1;
        await sandboxCtx.stub.putState(String(params.key), Buffer.from(String(params.value ?? "")));
        return { key: params.key, value: params.value };
      }
    };

    // A malformed row with an earlier time key is scanned before the valid request, so the
    // old behavior would abort the sweep on it and never reach the valid request.
    const malformedKey = RangedChainObject.getRangedKeyFromParts(REQUEST_QUEUE_INDEX_KEY, [
      contractName,
      "0000000000000001",
      "TestGalaContract:ApplyPutKv",
      "malformed-tx"
    ]);
    await ctx.stub.putState(malformedKey, Buffer.from("{not valid json"));
    await saveRequest(
      ctx,
      contractName,
      "TestGalaContract:ApplyPutKv",
      { key: "queued-key", value: "queued-value" },
      "request-uk-1"
    );
    await ctx.stub.flushWrites();
    ctx.stub.setWrites({});
    ctx.stub.setDeletes({});

    const dto = plainToInstance(ApplyRequestsDto, { uniqueKey: "apply-uk", minDelayMs: 0 });

    // When
    const first = await applySavedRequests(ctx, contractName, dto, handlers);
    const second = await applySavedRequests(ctx, contractName, dto, handlers);

    // Then
    expect(first).toHaveLength(2);
    expect(first[0].result.Status).toEqual(GalaChainResponseType.Error);
    expect(first[0].requestKey).toEqual(malformedKey);
    expect(first[0].callingUser).toBeUndefined();
    expect(first[1].uniqueKey).toEqual("request-uk-1");
    expect(first[1].callingUser).toEqual(users.testUser1.identityKey);
    expect(first[1].result.Status).toEqual(GalaChainResponseType.Success);
    expect(applyCount).toEqual(1);
    expect(second).toHaveLength(0);
  });

  it("rejects a request whose method key names an inherited object property", async () => {
    // Given
    const contractName = "TestGalaContract";
    const { ctx } = fixture(TestGalaContract).callingUser(users.testUser1);

    // No handler is registered, so the table only carries the inherited Object.prototype members.
    const handlers: Record<string, RequestMethodHandler> = {};

    // "toString" resolves to an inherited callable on a plain object and must not be dispatched.
    await saveRequest(
      ctx,
      contractName,
      "toString",
      { key: "queued-key", value: "queued-value" },
      "request-uk-1"
    );
    await ctx.stub.flushWrites();
    ctx.stub.setWrites({});
    ctx.stub.setDeletes({});

    const dto = plainToInstance(ApplyRequestsDto, { uniqueKey: "apply-uk", minDelayMs: 0 });

    // When
    const applied = await applySavedRequests(ctx, contractName, dto, handlers);

    // Then
    expect(applied).toHaveLength(1);
    expect(applied[0].result.Status).toEqual(GalaChainResponseType.Error);
    expect(applied[0].result.Message).toContain("No request handler for request method key 'toString'");
  });

  it("keeps same-uniqueKey requests from different callers distinguishable in the applied results", async () => {
    // Given
    const contractName = "TestGalaContract";
    const { ctx } = fixture(TestGalaContract).callingUser(users.testUser1);

    const handlers: Record<string, RequestMethodHandler> = {
      ["TestGalaContract:ApplyPutKvA"]: async (sandboxCtx, params) => {
        await sandboxCtx.stub.putState(String(params.key), Buffer.from(String(params.value ?? "")));
        return { key: params.key, value: params.value };
      },
      ["TestGalaContract:ApplyPutKvB"]: async (sandboxCtx, params) => {
        await sandboxCtx.stub.putState(String(params.key), Buffer.from(String(params.value ?? "")));
        return { key: params.key, value: params.value };
      }
    };

    // Two different callers each queue a request under the same self-chosen uniqueKey.
    await saveRequest(
      ctx,
      contractName,
      "TestGalaContract:ApplyPutKvA",
      { key: "key-a", value: "value-a" },
      "order-1"
    );

    ctx.resetCallingUser();
    ctx.callingUserData = {
      alias: users.testUser2.identityKey,
      roles: ["EVALUATE", "SUBMIT"],
      signedBy: [users.testUser2.identityKey],
      signatureQuorum: 1,
      allowedSigners: [users.testUser2.identityKey],
      isMultisig: false
    };

    await saveRequest(
      ctx,
      contractName,
      "TestGalaContract:ApplyPutKvB",
      { key: "key-b", value: "value-b" },
      "order-1"
    );

    await ctx.stub.flushWrites();
    ctx.stub.setWrites({});
    ctx.stub.setDeletes({});

    const dto = plainToInstance(ApplyRequestsDto, { uniqueKey: "apply-uk", minDelayMs: 0 });

    // When
    const applied = await applySavedRequests(ctx, contractName, dto, handlers);

    // Then
    expect(applied).toHaveLength(2);
    expect(applied.every((r) => r.uniqueKey === "order-1")).toBe(true);
    expect(applied.map((r) => r.callingUser).sort()).toEqual(
      [users.testUser1.identityKey, users.testUser2.identityKey].sort()
    );
    expect(new Set(applied.map((r) => r.requestKey)).size).toEqual(2);
  });
});

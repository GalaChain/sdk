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
  BatchDto,
  ChainCallDTO,
  ChainObject,
  DefaultError,
  DryRunDto,
  GalaChainResponse,
  GalaChainResponseType,
  GetObjectDto,
  PublicKey,
  UserAlias,
  UserProfile,
  UserRole,
  createValidChainObject,
  createValidDTO,
  serialize,
  signatures
} from "@gala-chain/api";
import { ChainUser } from "@gala-chain/client";
import {
  TestChaincode,
  fixture,
  transactionError,
  transactionErrorKey,
  transactionErrorMessageContains,
  transactionSuccess
} from "@gala-chain/test";
import { Span, SpanStatusCode } from "@opentelemetry/api";
import { instanceToPlain, plainToInstance } from "class-transformer";
import { Context } from "fabric-contract-api";
import { inspect } from "util";

import TestGalaContract, {
  KVDto,
  Superhero,
  SuperheroDto,
  SuperheroQueryDto
} from "../__test__/TestGalaContract";
import { PublicKeyService, invalidatedUserAlias } from "../services";
import * as tracing from "../tracing";
import { _resetTracingForTests } from "../tracing";
import { GalaChainContext, GalaChainOtel } from "../types";

/*
 * Test below verifies that the base class of TestGalaContract (i.e. GalaContract) provides stub to
 * handle transactionality in a way that when the method ends with error, no state is saved.
 */
describe("GalaContract transaction consistency", () => {
  let chaincode: TestChaincode;
  let contract: TestGalaContract;
  let originalCreateContext: typeof contract.createContext;
  let originalAfterTransaction: typeof contract.afterTransaction;

  beforeEach(() => {
    chaincode = new TestChaincode([TestGalaContract]);
    contract = chaincode.getContractInstance(TestGalaContract);
    originalCreateContext = contract.createContext.bind(contract);
    originalAfterTransaction = contract.afterTransaction.bind(contract);
  });

  it("should not save values on error", async () => {
    // Given
    const [key1, value1] = ["test-key-save", "robot"];
    const [key2, value2] = ["test-key-dont-save", "human"];

    // When
    const responseSuccess = await chaincode.invoke("TestGalaContract:Put", key1, value1);
    const responseError = await chaincode.invoke("TestGalaContract:ErrorAfterPut", key2, value2);

    // Then
    expect(responseSuccess).toEqual(transactionSuccess());
    expect(responseError).toEqual(transactionError());

    expect(await chaincode.invoke("TestGalaContract:Get", key1)).toEqual(transactionSuccess(value1));
    expect(await chaincode.invoke("TestGalaContract:Get", key2)).toEqual(transactionSuccess(""));
  });

  const contextWithoutCachedStub = (): GalaChainContext => {
    const ctx = originalCreateContext();
    ctx.setChaincodeStub = (stub) => {
      // Skip GalaChainStub wrap: writes hit Fabric immediately and flushWrites is missing.
      // eslint-disable-next-line @typescript-eslint/ban-ts-comment
      // @ts-ignore - missing typings for `setChaincodeStub` in `fabric-contract-api`
      Context.prototype.setChaincodeStub.call(ctx, stub);
    };
    return ctx;
  };

  it("should fail and save values when createContext is altered (no proper stub prepared)", async () => {
    // Given
    contract.createContext = contextWithoutCachedStub;

    const [key1, value1] = ["test-key-save", "robot"];
    const [key2, value2] = ["test-key-dont-save", "human"];

    // When
    const response1 = await chaincode
      .invoke("TestGalaContract:Put", key1, value1)
      .catch((e: Error) => e.message ?? e);
    const response2 = await chaincode
      .invoke("TestGalaContract:ErrorAfterPut", key2, value2)
      .catch((e: Error) => e.message ?? e);

    // Then
    expect(response1).toEqual("ctx.stub.flushWrites is not a function");
    expect(response2).toEqual(transactionError()); // original error

    contract.createContext = originalCreateContext;
    expect(await chaincode.invoke("TestGalaContract:Get", key1)).toEqual(transactionSuccess(value1));
    expect(await chaincode.invoke("TestGalaContract:Get", key2)).toEqual(transactionSuccess(value2));
  });

  it("should end the SERVER span as failed when afterTransaction throws before reaching its own end() call", async () => {
    // Given
    const previousEndpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://127.0.0.1:9";
    await _resetTracingForTests();

    let capturedSpan: Span | undefined;
    contract.createContext = () => {
      const ctx = contextWithoutCachedStub();
      const originalStart = ctx.otel.start.bind(ctx.otel);
      ctx.otel.start = (...args: Parameters<typeof originalStart>) => {
        originalStart(...args);
        capturedSpan = ctx.otel.current;
      };
      return ctx;
    };

    // When — flushWrites is missing on the unwrapped stub, so afterTransaction throws
    // before it reaches its own ctx.otel.end() call at the end of the happy path.
    const response = await chaincode
      .invoke("TestGalaContract:Put", "test-key-save", "robot")
      .catch((e: Error) => e.message ?? e);

    // Then
    expect(response).toEqual("ctx.stub.flushWrites is not a function");
    expect(capturedSpan?.isRecording()).toBe(false);
    expect((capturedSpan as unknown as { status?: { code?: SpanStatusCode } })?.status?.code).toBe(
      SpanStatusCode.ERROR
    );

    contract.createContext = originalCreateContext;
    await _resetTracingForTests();
    if (previousEndpoint === undefined) {
      delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    } else {
      process.env.OTEL_EXPORTER_OTLP_ENDPOINT = previousEndpoint;
    }
  });

  it("should not save anything when afterTransaction is altered (no proper flushWrites called)", async () => {
    // Given
    contract.afterTransaction = () => new Promise((res) => res());

    const [key1, value1] = ["test-key-save", "robot"];
    const [key2, value2] = ["test-key-dont-save", "human"];

    // When
    const responseSuccess = await chaincode.invoke("TestGalaContract:Put", key1, value1);
    const responseError = await chaincode.invoke("TestGalaContract:ErrorAfterPut", key2, value2);

    // Then
    expect(responseSuccess).toEqual(transactionSuccess());
    expect(responseError).toEqual(transactionError());

    contract.afterTransaction = originalAfterTransaction;
    expect(await chaincode.invoke("TestGalaContract:Get", key1)).toEqual(transactionSuccess(""));
    expect(await chaincode.invoke("TestGalaContract:Get", key2)).toEqual(transactionSuccess(""));
  });

  it("should save everything when both createContext and afterTransaction is altered", async () => {
    // Given
    contract.createContext = contextWithoutCachedStub;
    contract.afterTransaction = () => new Promise((res) => res());

    const [key1, value1] = ["test-key-save", "robot"];
    const [key2, value2] = ["test-key-dont-save", "human"];

    // When
    const responseSuccess = await chaincode.invoke("TestGalaContract:Put", key1, value1);
    const responseError = await chaincode.invoke("TestGalaContract:ErrorAfterPut", key2, value2);

    // Then
    expect(responseSuccess).toEqual(transactionSuccess());
    expect(responseError).toEqual(transactionError());

    contract.createContext = originalCreateContext;
    contract.afterTransaction = originalAfterTransaction;
    expect(await chaincode.invoke("TestGalaContract:Get", key1)).toEqual(transactionSuccess(value1));
    expect(await chaincode.invoke("TestGalaContract:Get", key2)).toEqual(transactionSuccess(value2));
  });
});

describe("GalaContract.GetObjectsByPartialCompositeKey", () => {
  const getTargetCompositeKey = (dto: SuperheroDto): string => {
    const separator = ChainObject.MIN_UNICODE_RUNE_VALUE;
    return `${separator}superhero${separator}${dto.name}${separator}`;
  };

  const createQueryDto = async (saveBeforeReturn: Array<SuperheroDto>): Promise<SuperheroQueryDto> =>
    createValidDTO(SuperheroQueryDto, {
      saveBeforeReturn: saveBeforeReturn
    });

  const createTestFixture = async () => {
    const chaincode = new TestChaincode([TestGalaContract]);
    const adminPrivateKey = process.env.DEV_ADMIN_PRIVATE_KEY as string;

    const batman = SuperheroDto.create("Batman", 32);
    const penguin = SuperheroDto.create("Penguin", 55);
    const unsubmittedJoker = SuperheroDto.create("Joker", 44);

    expect(
      await chaincode.invoke(
        "TestGalaContract:CreateSuperhero",
        batman
          .withOperation("asset-channel_basic-asset_TestGalaContract:CreateSuperhero")
          .signed(adminPrivateKey)
          .serialize()
      )
    ).toEqual(transactionSuccess());
    expect(
      await chaincode.invoke(
        "TestGalaContract:CreateSuperhero",
        penguin
          .withOperation("asset-channel_basic-asset_TestGalaContract:CreateSuperhero")
          .signed(adminPrivateKey)
          .serialize()
      )
    ).toEqual(transactionSuccess());

    return {
      chaincode: chaincode,
      batman: batman,
      penguin: penguin,
      unsubmittedJoker: unsubmittedJoker,
      querySuperheroes: async (dto: SuperheroQueryDto) => {
        const resp = (await chaincode.invoke(
          "TestGalaContract:QuerySuperheroes",
          dto.serialize()
        )) as GalaChainResponse<Record<string, unknown>[]>;
        if (GalaChainResponse.isSuccess(resp)) {
          return ChainObject.deserialize<Array<Superhero>>(Superhero, resp.Data);
        } else {
          throw new DefaultError(inspect(resp));
        }
      }
    };
  };

  it("should get values from both state and cache", async () => {
    // Given
    const fixture = await createTestFixture();
    const queryDto = await createQueryDto([fixture.unsubmittedJoker]);

    // When
    const results = await fixture.querySuperheroes(queryDto);

    // Then
    expect(results.map((r) => r.getCompositeKey()).sort()).toEqual(
      [
        getTargetCompositeKey(fixture.batman),
        getTargetCompositeKey(fixture.penguin),
        getTargetCompositeKey(fixture.unsubmittedJoker)
      ].sort()
    );
  });

  it("should get values from both state and cache (and prefer updated values)", async () => {
    // Given
    const fixture = await createTestFixture();
    const batmanKey = getTargetCompositeKey(fixture.batman);
    const updatedBatman = await createValidDTO<SuperheroDto>(SuperheroDto, {
      ...fixture.batman,
      age: 999
    });

    const queryDto = await createQueryDto([fixture.unsubmittedJoker, updatedBatman]);

    // When
    const results = await fixture.querySuperheroes(queryDto);

    // Then
    expect(results.map((r) => r.getCompositeKey()).sort()).toEqual(
      [
        batmanKey,
        getTargetCompositeKey(fixture.penguin),
        getTargetCompositeKey(fixture.unsubmittedJoker)
      ].sort()
    );

    expect(results.find((r) => r.getCompositeKey() === batmanKey)?.age).toEqual(updatedBatman.age);
  });
});

describe("GalaContract.DryRun", () => {
  const callerPublicKey = process.env.DEV_ADMIN_PUBLIC_KEY as string;
  const callerEthAddress = signatures.getEthAddress(callerPublicKey);
  const callerProfileKey = `\u0000GCUP\u0000${callerEthAddress}\u0000`;
  const callerAlias = process.env.DEV_ADMIN_USER_ID ?? `eth|${callerEthAddress}`;

  it("should support DryRun for submit operations", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);
    const method = "CreateSuperhero";
    const dto = SuperheroDto.create("Batman", 32);
    const superhero = await createValidChainObject(Superhero, dto);
    const dryRunDto = await createValidDTO(DryRunDto, {
      method,
      callerPublicKey,
      dto: instanceToPlain(dto) as Record<string, unknown>
    });

    // When
    const response = await chaincode.invoke("TestGalaContract:DryRun", dryRunDto);

    // Then
    expect(response).toEqual({
      Status: GalaChainResponseType.Success,
      Data: {
        response: { Status: GalaChainResponseType.Success },
        reads: {
          [callerProfileKey]: "",
          [`\u0000UNTX\u0000${callerAlias}\u0000${dto.uniqueKey}\u0000`]: "",
          [`\u0000UNTX\u0000${dto.uniqueKey}\u0000`]: "",
          // A key read before it is written stays in the read set rather than being evicted.
          [`\u0000UNTX\u0000eth|${callerEthAddress}\u0000${dto.uniqueKey}\u0000`]: ""
        },
        writes: {
          [superhero.getCompositeKey()]: serialize({ age: 32, name: "Batman" }),
          [`\u0000UNTX\u0000${callerAlias}\u0000${dto.uniqueKey}\u0000`]: expect.any(String),
          [`\u0000UNTX\u0000eth|${callerEthAddress}\u0000${dto.uniqueKey}\u0000`]: expect.any(String)
        },
        deletes: {}
      }
    });
  });

  it("should report an empty put as a delete", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);
    const dryRunDto = await createValidDTO(DryRunDto, {
      method: "PutKv",
      callerPublicKey,
      dto: { key: "emptied-key", value: "", uniqueKey: "unique-key-empty" }
    });

    // When
    const response = await chaincode.invoke("TestGalaContract:DryRun", dryRunDto);

    // Then
    expect(response).toEqual(
      transactionSuccess(
        expect.objectContaining({
          response: { Status: GalaChainResponseType.Success },
          deletes: { "emptied-key": true }
        })
      )
    );
    expect(Object.keys((response as { Data: { writes: object } }).Data.writes)).not.toContain("emptied-key");
  });

  it("should reject a dry run of a dry run", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);
    const innerDryRun = await createValidDTO(DryRunDto, {
      method: "PutKv",
      callerPublicKey,
      dto: { key: "nested-key", value: "zerg", uniqueKey: "unique-key-nested" }
    });
    const dryRunDto = await createValidDTO(DryRunDto, {
      method: "DryRun",
      callerPublicKey,
      dto: instanceToPlain(innerDryRun) as Record<string, unknown>
    });

    // When
    const response = await chaincode.invoke("TestGalaContract:DryRun", dryRunDto);

    // Then
    expect(response).toEqual(transactionErrorMessageContains("cannot simulate another dry run"));
  });

  it("should accept an inner dto that names the simulated operation", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);
    const method = "CreateSuperhero";
    const dto = SuperheroDto.create("Batman", 32);
    const innerOperation = "asset-channel_basic-asset_TestGalaContract:CreateSuperhero";
    const dryRunDto = await createValidDTO(DryRunDto, {
      method,
      callerPublicKey,
      dto: { ...(instanceToPlain(dto) as Record<string, unknown>), dtoOperation: innerOperation }
    });

    // When
    const response = await chaincode.invoke("TestGalaContract:DryRun", dryRunDto);

    // Then
    expect(response).toEqual(
      transactionSuccess(
        expect.objectContaining({
          response: { Status: GalaChainResponseType.Success }
        })
      )
    );
  });

  it("should support DryRun for evaluate operations (read existing object)", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);
    const adminPrivateKey = process.env.DEV_ADMIN_PRIVATE_KEY as string;
    const batman = SuperheroDto.create("Batman", 32);
    const batmanKey = (await createValidChainObject(Superhero, batman)).getCompositeKey();
    await chaincode.invoke(
      "TestGalaContract:CreateSuperhero",
      batman
        .withOperation("asset-channel_basic-asset_TestGalaContract:CreateSuperhero")
        .signed(adminPrivateKey)
        .serialize()
    );

    const method = "GetObjectByKey";
    const dto = await createValidDTO(GetObjectDto, { objectId: batmanKey });
    const dryRunDto = await createValidDTO(DryRunDto, {
      method,
      callerPublicKey,
      dto: instanceToPlain(dto) as Record<string, unknown>
    });

    // When
    const response = await chaincode.invoke("TestGalaContract:DryRun", dryRunDto);

    // Then
    const plainBatman = { age: 32, name: "Batman" };
    expect(response).toEqual({
      Status: GalaChainResponseType.Success,
      Data: {
        response: { Status: GalaChainResponseType.Success, Data: instanceToPlain(plainBatman) },
        reads: { [callerProfileKey]: "", [batmanKey]: serialize(plainBatman) },
        writes: {},
        deletes: {}
      }
    });
  });

  it("should support DryRun for operations with no dto", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);
    const dryRunDto = await createValidDTO(DryRunDto, { method: "GetContractVersion", callerPublicKey });

    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const expectedVersion = require("../../package.json").version;

    // When
    const response = await chaincode.invoke("TestGalaContract:DryRun", dryRunDto);

    // Then
    expect(response).toEqual({
      Status: GalaChainResponseType.Success,
      Data: {
        response: { Status: GalaChainResponseType.Success, Data: expectedVersion },
        reads: { [callerProfileKey]: "" },
        writes: {},
        deletes: {}
      }
    });
  });

  it("should support DryRun for evaluate operations (read missing object)", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);
    const batman = SuperheroDto.create("Batman", 32);
    const batmanKey = (await createValidChainObject(Superhero, batman)).getCompositeKey();
    // no save
    // await chaincode.invoke("TestGalaContract:CreateSuperhero", batman.serialize());

    const method = "GetObjectByKey";
    const dto = await createValidDTO(GetObjectDto, { objectId: batmanKey });
    const dryRunDto = await createValidDTO(DryRunDto, {
      method,
      callerPublicKey,
      dto: instanceToPlain(dto) as Record<string, unknown>
    });

    // When
    const response = await chaincode.invoke("TestGalaContract:DryRun", dryRunDto);

    // Then
    expect(response).toEqual({
      Status: GalaChainResponseType.Success,
      Data: {
        response: {
          Status: GalaChainResponseType.Error,
          ErrorCode: 404,
          ErrorKey: "OBJECT_NOT_FOUND",
          ErrorPayload: { objectId: batmanKey },
          Message: `No object with id ${batmanKey} exists`
        },
        reads: { [callerProfileKey]: "", [batmanKey]: "" }, // empty string because object is missing
        writes: {},
        deletes: {}
      }
    });
  });

  it("should return success response with error on chaincode error", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);
    const method = "CreateSuperhero";
    const dto = SuperheroDto.create("Batman", -1); // invalid age
    const dryRunDto = await createValidDTO(DryRunDto, {
      method,
      callerPublicKey,
      dto: instanceToPlain(dto) as Record<string, unknown>
    });

    // When
    const response = await chaincode.invoke("TestGalaContract:DryRun", dryRunDto);

    // Then
    expect(response).toEqual({
      Status: GalaChainResponseType.Success,
      Data: {
        response: {
          Status: GalaChainResponseType.Error,
          ErrorCode: 400,
          ErrorKey: "DTO_VALIDATION_FAILED",
          ErrorPayload: ["isPositive: age must be a positive number"],
          Message: "DTO validation failed: (1) isPositive: age must be a positive number"
        },
        reads: { [callerProfileKey]: "" },
        writes: {},
        deletes: {}
      }
    });
  });

  it("should discard attempted business writes on a failed simulated method, keeping only the replay reservation", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);
    const dto = await createValidDTO(KVDto, { key: "test-key-1", value: "robot", uniqueKey: "dry-run-uk" });
    const dryRunDto = await createValidDTO(DryRunDto, {
      method: "ReturnErrorAfterPutState",
      callerPublicKey,
      dto: instanceToPlain(dto) as Record<string, unknown>
    });

    // When
    const response = await chaincode.invoke("TestGalaContract:DryRun", dryRunDto);

    // Then
    expect(response).toEqual({
      Status: GalaChainResponseType.Success,
      Data: {
        response: transactionErrorMessageContains("Some error returned after put"),
        reads: {
          [callerProfileKey]: "",
          [`\u0000UNTX\u0000${callerAlias}\u0000${dto.uniqueKey}\u0000`]: "",
          [`\u0000UNTX\u0000${dto.uniqueKey}\u0000`]: "",
          [`\u0000UNTX\u0000eth|${callerEthAddress}\u0000${dto.uniqueKey}\u0000`]: ""
        },
        writes: {
          [`\u0000UNTX\u0000${callerAlias}\u0000${dto.uniqueKey}\u0000`]: expect.any(String),
          [`\u0000UNTX\u0000eth|${callerEthAddress}\u0000${dto.uniqueKey}\u0000`]: expect.any(String)
        },
        deletes: {}
      }
    });
  });

  it("should return error response on method not found", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);
    const method = "UnknownMethod";
    const dryRunDto = await createValidDTO(DryRunDto, {
      method,
      callerPublicKey,
      dto: instanceToPlain(new ChainCallDTO()) as Record<string, unknown>
    });

    // When
    const response = await chaincode.invoke("TestGalaContract:DryRun", dryRunDto);

    // Then
    expect(response).toEqual({
      Status: GalaChainResponseType.Error,
      ErrorCode: 404,
      ErrorKey: "NOT_FOUND",
      Message: expect.stringContaining("Method UnknownMethod is not available")
    });
  });

  it("should return error response if inner dto contains signature", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);
    const method = "CreateSuperhero";
    const dto = await createValidDTO(ChainCallDTO, { signature: "some-signature" });
    const dryRunDto = await createValidDTO(DryRunDto, {
      method,
      callerPublicKey,
      dto: instanceToPlain(dto) as Record<string, unknown>
    });

    // When
    const response = await chaincode.invoke("TestGalaContract:DryRun", dryRunDto);

    // Then
    expect(response).toEqual({
      Status: GalaChainResponseType.Error,
      ErrorCode: 400,
      ErrorKey: "VALIDATION_FAILED",
      Message: "The dto should have no signature for dry run execution"
    });
  });

  it("should reject DryRun from an organization other than the curator", async () => {
    const chaincode = new TestChaincode([TestGalaContract]).setCallingUserMsp("OtherOrg");
    const dryRunDto = await createValidDTO(DryRunDto, { method: "GetContractVersion", callerPublicKey });

    const response = await chaincode.query("TestGalaContract:DryRun", dryRunDto);

    expect(response).toEqual(transactionErrorMessageContains("CuratorOrg"));
  });

  it("should reject a same-channel external call during DryRun", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);
    const dto = plainToInstance(KVDto, { key: "test-key-1" });
    const dryRunDto = await createValidDTO(DryRunDto, {
      method: "ReadViaExternalCall",
      callerPublicKey,
      dto: instanceToPlain(dto) as Record<string, unknown>
    });

    // When
    const response = await chaincode.invoke("TestGalaContract:DryRun", dryRunDto);

    // Then
    expect(response).toEqual(
      transactionSuccess(
        expect.objectContaining({
          response: transactionErrorKey("SIMULATED_INVOKE_CHAINCODE")
        })
      )
    );
  });

  it("keeps dry run mode and the simulated caller in a nested batch operation", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);
    const dryRunDto = await createValidDTO(DryRunDto, {
      method: "BatchSubmit",
      callerPublicKey,
      dto: {
        uniqueKey: "dry-run-batch-outer",
        operations: [{ method: "GetCtxData", dto: { uniqueKey: "dry-run-batch-inner" } }]
      }
    });

    // When
    const response = await chaincode.invoke("TestGalaContract:DryRun", dryRunDto);

    // Then
    expect(response).toEqual(
      transactionSuccess(
        expect.objectContaining({
          response: transactionSuccess([
            transactionSuccess(expect.objectContaining({ callingUser: callerAlias }))
          ])
        })
      )
    );
  });

  it("keeps the multisig profile metadata when simulating on behalf of a caller", async () => {
    // Given
    const user = ChainUser.withRandomKeys();
    const signers = ["client|signer-a", "client|signer-b"] as UserAlias[];
    const profile = await createValidChainObject(UserProfile, {
      alias: user.identityKey as UserAlias,
      ethAddress: user.ethAddress,
      roles: [...UserProfile.ADMIN_ROLES, ...UserProfile.DEFAULT_ROLES].sort(),
      signers,
      signatureQuorum: 2
    });
    const profileKey = `\u0000GCUP\u0000${user.ethAddress}\u0000`;
    const chaincode = new TestChaincode([TestGalaContract], { [profileKey]: profile.serialize() });
    const dryRunDto = await createValidDTO(DryRunDto, {
      method: "GetAuthCtxData",
      callerPublicKey: user.publicKey,
      dto: instanceToPlain(new ChainCallDTO()) as Record<string, unknown>
    });

    // When
    const response = await chaincode.invoke("TestGalaContract:DryRun", dryRunDto);

    // Then
    expect(response).toEqual(
      transactionSuccess(
        expect.objectContaining({
          response: transactionSuccess({
            callingUser: user.identityKey,
            roles: [...UserProfile.ADMIN_ROLES, ...UserProfile.DEFAULT_ROLES].sort(),
            isMultisig: true,
            signatureQuorum: 2,
            allowedSigners: signers
          })
        })
      )
    );
  });

  it("loads the stored roles when simulating on behalf of a registered signer address", async () => {
    // Given
    const user = ChainUser.withRandomKeys();
    const storedRoles = [...UserProfile.ADMIN_ROLES, ...UserProfile.DEFAULT_ROLES].sort();
    const profile = await createValidChainObject(UserProfile, {
      alias: user.identityKey as UserAlias,
      ethAddress: user.ethAddress,
      roles: storedRoles,
      signatureQuorum: 1
    });
    const profileKey = `\u0000GCUP\u0000${user.ethAddress}\u0000`;
    const chaincode = new TestChaincode([TestGalaContract], { [profileKey]: profile.serialize() });
    const dryRunDto = await createValidDTO(DryRunDto, {
      method: "GetAuthCtxData",
      signerAddress: user.identityKey as UserAlias,
      dto: instanceToPlain(new ChainCallDTO()) as Record<string, unknown>
    });

    // When
    const response = await chaincode.invoke("TestGalaContract:DryRun", dryRunDto);

    // Then
    expect(response).toEqual(
      transactionSuccess(
        expect.objectContaining({
          response: transactionSuccess({
            callingUser: user.identityKey,
            roles: storedRoles,
            isMultisig: false,
            signatureQuorum: 1,
            allowedSigners: [user.identityKey]
          })
        })
      )
    );
  });

  it("loads the stored roles when simulating on behalf of a registered client alias", async () => {
    // Given
    const user = ChainUser.withRandomKeys("client|dry-run-user");
    const storedRoles = [UserRole.EVALUATE];
    const profile = await createValidChainObject(UserProfile, {
      alias: user.identityKey as UserAlias,
      ethAddress: user.ethAddress,
      roles: storedRoles,
      signatureQuorum: 1
    });
    const publicKey = await createValidChainObject(PublicKey, {
      publicKey: PublicKeyService.normalizePublicKey(user.publicKey)
    });
    const chaincode = new TestChaincode([TestGalaContract], {
      [`\u0000GCUP\u0000${user.ethAddress}\u0000`]: profile.serialize(),
      [`\u0000GCPK\u0000${user.identityKey}\u0000`]: publicKey.serialize()
    });
    const dryRunDto = await createValidDTO(DryRunDto, {
      method: "GetAuthCtxData",
      signerAddress: user.identityKey as UserAlias,
      dto: instanceToPlain(new ChainCallDTO()) as Record<string, unknown>
    });

    // When
    const response = await chaincode.invoke("TestGalaContract:DryRun", dryRunDto);

    // Then
    expect(response).toEqual(
      transactionSuccess(
        expect.objectContaining({
          response: transactionSuccess(
            expect.objectContaining({ callingUser: user.identityKey, roles: storedRoles })
          )
        })
      )
    );
  });

  it("keeps default roles when simulating on behalf of an unknown signer address", async () => {
    // Given
    const user = ChainUser.withRandomKeys();
    const chaincode = new TestChaincode([TestGalaContract]);
    const dryRunDto = await createValidDTO(DryRunDto, {
      method: "GetAuthCtxData",
      signerAddress: user.identityKey as UserAlias,
      dto: instanceToPlain(new ChainCallDTO()) as Record<string, unknown>
    });

    // When
    const response = await chaincode.invoke("TestGalaContract:DryRun", dryRunDto);

    // Then
    expect(response).toEqual(
      transactionSuccess(
        expect.objectContaining({
          response: transactionSuccess({
            callingUser: user.identityKey,
            roles: [...UserProfile.DEFAULT_ROLES],
            isMultisig: false,
            signatureQuorum: 1,
            allowedSigners: [user.identityKey]
          })
        })
      )
    );
  });
});

describe("GalaContract.DryRun caller profile", () => {
  it("fails like the real call when simulating an unregistered client alias", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);
    const dryRunDto = await createValidDTO(DryRunDto, {
      method: "GetAuthCtxData",
      signerAddress: "client|not-registered" as UserAlias,
      dto: instanceToPlain(new ChainCallDTO()) as Record<string, unknown>
    });

    // When
    const response = await chaincode.invoke("TestGalaContract:DryRun", dryRunDto);

    // Then
    expect(response).toEqual(transactionErrorMessageContains("client|not-registered is not registered"));
  });

  it("simulates a service alias with no roles, as a chaincode caller runs", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);
    const dryRunDto = await createValidDTO(DryRunDto, {
      method: "GetAuthCtxData",
      signerAddress: "service|some-chaincode" as UserAlias,
      dto: instanceToPlain(new ChainCallDTO()) as Record<string, unknown>
    });

    // When
    const response = await chaincode.invoke("TestGalaContract:DryRun", dryRunDto);

    // Then - the method allows no origin chaincodes, so the role check refuses the caller
    expect(response).toEqual(
      transactionSuccess(
        expect.objectContaining({
          response: expect.objectContaining({
            ErrorKey: "MISSING_ROLE",
            ErrorPayload: expect.objectContaining({
              callingUser: "service|some-chaincode",
              callingUserRoles: []
            })
          })
        })
      )
    );
  });

  it("refuses to simulate a caller whose public key has been retired", async () => {
    // Given
    const user = ChainUser.withRandomKeys();
    const retired = await createValidChainObject(UserProfile, {
      alias: invalidatedUserAlias as UserAlias,
      ethAddress: user.ethAddress,
      roles: [],
      signatureQuorum: 1
    });
    const chaincode = new TestChaincode([TestGalaContract], {
      [`\u0000GCUP\u0000${user.ethAddress}\u0000`]: retired.serialize()
    });
    const dryRunDto = await createValidDTO(DryRunDto, {
      method: "GetAuthCtxData",
      callerPublicKey: user.publicKey,
      dto: instanceToPlain(new ChainCallDTO()) as Record<string, unknown>
    });

    // When
    const response = await chaincode.invoke("TestGalaContract:DryRun", dryRunDto);

    // Then
    expect(response).toEqual(transactionErrorMessageContains("has been retired"));
  });

  it("does not present a multisig roster as the signers of a preview", () => {
    // Given
    const { ctx } = fixture(TestGalaContract);
    const signers = ["client|signer-a", "client|signer-b"] as UserAlias[];

    // When
    ctx.setDryRunOnBehalfOf({
      alias: "client|multisig" as UserAlias,
      roles: [...UserProfile.DEFAULT_ROLES],
      signers,
      signatureQuorum: 2
    });

    // Then
    expect(ctx.isMultisig).toBe(true);
    expect(ctx.callingUserAllowedSigners).toEqual(signers);
    expect(ctx.callingUserSignatureQuorum).toEqual(2);
    expect(() => ctx.callingUserSignedBy).toThrow("A dry run carries no signatures");
  });

  it("presents the caller as the only signer of a single-key preview", () => {
    // Given
    const { ctx } = fixture(TestGalaContract);

    // When
    ctx.setDryRunOnBehalfOf({
      alias: "client|single" as UserAlias,
      roles: [...UserProfile.DEFAULT_ROLES],
      signatureQuorum: 1
    });

    // Then
    expect(ctx.isMultisig).toBe(false);
    expect(ctx.callingUserSignedBy).toEqual(["client|single"]);
    expect(ctx.callingUserAllowedSigners).toEqual(["client|single"]);
    expect(ctx.callingUserSignatureQuorum).toEqual(1);
  });
});

describe("unique keys", () => {
  it("should let another caller use the same unique key", async () => {
    const chaincode = new TestChaincode([TestGalaContract]);
    const dto = await createValidDTO(KVDto, { key: "same-key", value: "v", uniqueKey: "shared-key" });

    const first = await chaincode.setCallingUser("client|alice").invoke("TestGalaContract:PutKv", dto);
    const second = await chaincode.setCallingUser("client|bob").invoke("TestGalaContract:PutKv", dto);
    const repeat = await chaincode.setCallingUser("client|alice").invoke("TestGalaContract:PutKv", dto);

    expect(first).toEqual(transactionSuccess());
    expect(second).toEqual(transactionSuccess());
    expect(repeat).toEqual(transactionErrorKey("UNIQUE_TRANSACTION_CONFLICT"));
  });
});

describe("response normalization", () => {
  it("should wrap a business payload that carries a Status field as success data", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);

    // When
    const response = await chaincode.invoke("TestGalaContract:ReturnStatusLikePayload");

    // Then
    expect(response).toEqual(transactionSuccess({ Status: 0, count: 3 }));
  });

  it("should wrap a null handler result as success data", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);

    // When
    const response = await chaincode.invoke("TestGalaContract:ReturnNull");

    // Then
    expect(response).toEqual(transactionSuccess(null));
  });

  it("should reject a response envelope with an unsupported status", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);

    // When
    const response = await chaincode.invoke("TestGalaContract:ReturnUnsupportedStatus");

    // Then
    expect(response).toEqual(transactionErrorMessageContains("unsupported status"));
  });

  it("should return a normal error response when a handler throws a non-Error value", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);

    // When
    const response = await chaincode.invoke("TestGalaContract:ThrowNull");

    // Then
    expect(response).toEqual(transactionError());
  });
});

describe("GalaContract.Batch", () => {
  it("checks an inner dto against the inner method", async () => {
    const chaincode = new TestChaincode([TestGalaContract]);
    const innerOperation = "asset-channel_basic-asset_TestGalaContract:PutKv";
    const accepted = plainToInstance(BatchDto, {
      uniqueKey: "batch-inner-op",
      operations: [
        {
          method: "PutKv",
          dto: { key: "op-key", value: "kept", uniqueKey: "uk-inner", dtoOperation: innerOperation }
        }
      ]
    });
    const rejected = plainToInstance(BatchDto, {
      uniqueKey: "batch-outer-op",
      operations: [
        {
          method: "PutKv",
          dto: {
            key: "op-key-2",
            value: "dropped",
            uniqueKey: "uk-outer",
            dtoOperation: "asset-channel_basic-asset_BatchSubmit"
          }
        }
      ]
    });

    const ok = await chaincode.invoke("TestGalaContract:BatchSubmit", accepted.serialize());
    const bad = await chaincode.invoke("TestGalaContract:BatchSubmit", rejected.serialize());

    expect(ok).toEqual(transactionSuccess([transactionSuccess()]));
    expect(bad).toEqual(
      transactionSuccess([transactionErrorMessageContains(`current operation is ${innerOperation}`)])
    );
  });

  it("should support batch operations properly", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);

    const [key1, value1] = ["test-key-1", "robot"];
    const [key2, value2] = ["test-key-2", "zerg"];
    const [key3, value3] = ["test-key-3", "human"];

    const batchSubmit = plainToInstance(BatchDto, {
      uniqueKey: "unique-key-batch",
      operations: [
        { method: "PutKv", dto: { key: key1, value: value1, uniqueKey: "unique-key-1" } },
        { method: "ErrorAfterPutKv", dto: { key: key2, value: value2, uniqueKey: "unique-key-2" } },
        { method: "PutKv", dto: { key: key3, value: value3, uniqueKey: "unique-key-3" } },
        { method: "GetKv", dto: { key: key3, uniqueKey: "unique-key-3" } }
      ]
    });

    await batchSubmit.validateOrReject();

    const expectedSubmitResponses = [
      transactionSuccess(),
      transactionErrorMessageContains("Some error after put was invoked"),
      transactionSuccess(),
      transactionErrorMessageContains("Method GetKv is not available")
    ];

    const batchEvaluate = plainToInstance(BatchDto, {
      operations: [
        { method: "GetKv", dto: { key: key1 } },
        { method: "GetKv", dto: { key: key2 } },
        { method: "GetKv", dto: { key: key3 } },
        { method: "PutKv", dto: { key: key3, value: "altered" } }
      ]
    });

    const expectedEvaluateResponses = [
      transactionSuccess(value1),
      transactionErrorMessageContains("Object test-key-2 not found"),
      transactionSuccess(value3),
      transactionErrorMessageContains("Method PutKv is not available")
    ];

    // When
    const submitResp = await chaincode.invoke("TestGalaContract:BatchSubmit", batchSubmit.serialize());
    const evaluateResp = await chaincode.invoke("TestGalaContract:BatchEvaluate", batchEvaluate.serialize());

    // Then
    expect(submitResp).toEqual(transactionSuccess(expectedSubmitResponses));
    expect(evaluateResp).toEqual(transactionSuccess(expectedEvaluateResponses));
  });

  it("should mark spans failed when a handler returns an error response", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);
    const failedSpans = jest.spyOn(tracing, "setSpanFailed");
    const dto = plainToInstance(KVDto, {
      key: "test-key-return-put",
      value: "zerg",
      uniqueKey: "unique-key-return-put"
    });

    // When
    await chaincode.invoke("TestGalaContract:ReturnErrorAfterPutState", dto.serialize());

    // Then
    expect(failedSpans).toHaveBeenCalledWith(undefined, "Some error returned after put");
    failedSpans.mockRestore();
  });

  it("should end the nested span when a batch operation aborts after an external call", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);
    const spanEnds = jest.spyOn(GalaChainOtel.prototype, "end");
    const batchSubmit = plainToInstance(BatchDto, {
      uniqueKey: "unique-key-batch",
      operations: [
        {
          method: "ErrorAfterExternalCall",
          dto: { key: "test-key-2", value: "zerg", uniqueKey: "unique-key-2" }
        }
      ]
    });

    // When
    await chaincode.invoke("TestGalaContract:BatchSubmit", batchSubmit.serialize()).catch(() => undefined);

    // Then — both the outer and the nested operation's own span are ended as failed
    const failedEndInstances = new Set(
      spanEnds.mock.instances.filter((_, i) => spanEnds.mock.calls[i][0] === true)
    );
    expect(failedEndInstances.size).toBe(2);
    spanEnds.mockRestore();
  });

  it("should not report kept reservations when an atomic batch aborts after an external call", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);
    const batchSubmit = plainToInstance(BatchDto, {
      uniqueKey: "unique-key-batch",
      noPartialSuccess: true,
      operations: [
        {
          method: "PutKvAfterExternalCall",
          dto: { key: "test-key-1", value: "robot", uniqueKey: "unique-key-1" }
        },
        { method: "ErrorAfterPutKv", dto: { key: "test-key-2", value: "zerg", uniqueKey: "unique-key-2" } }
      ]
    });

    // When
    const error = await chaincode
      .invoke("TestGalaContract:BatchSubmit", batchSubmit.serialize())
      .catch((e: string) => e);

    // Then
    expect(error).toEqual(expect.stringMatching(/External chaincode call succeeded/));
    expect(error).not.toEqual(expect.stringMatching(/reservations are kept/));
    expect(chaincode.getWrites()).toEqual({});
  });

  it("should fail the batch when an operation invokes external chaincode and then fails", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);
    const batchSubmit = plainToInstance(BatchDto, {
      uniqueKey: "unique-key-batch",
      operations: [
        { method: "PutKv", dto: { key: "test-key-1", value: "robot", uniqueKey: "unique-key-1" } },
        {
          method: "ErrorAfterExternalCall",
          dto: { key: "test-key-2", value: "zerg", uniqueKey: "unique-key-2" }
        }
      ]
    });

    // When
    const response = chaincode.invoke("TestGalaContract:BatchSubmit", batchSubmit.serialize());

    // Then
    await expect(response).rejects.toEqual(expect.stringMatching(/External chaincode call succeeded/));
    expect(chaincode.getWrites()).toEqual({});
  });

  it("should reject a same-channel external call during batch evaluate", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);
    const batchEvaluate = plainToInstance(BatchDto, {
      operations: [{ method: "ReadViaExternalCall", dto: { key: "test-key-1" } }]
    });

    // When
    const response = await chaincode.invoke("TestGalaContract:BatchEvaluate", batchEvaluate.serialize());

    // Then
    expect(response).toEqual(transactionSuccess([transactionErrorKey("SIMULATED_INVOKE_CHAINCODE")]));
  });

  it("should fail the batch evaluate when an operation fails after invoking external chaincode", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);
    const batchEvaluate = plainToInstance(BatchDto, {
      operations: [{ method: "ThrowAfterCrossChannelCall", dto: { key: "test-key-1" } }]
    });

    // When
    const response = chaincode.invoke("TestGalaContract:BatchEvaluate", batchEvaluate.serialize());

    // Then
    await expect(response).rejects.toEqual(expect.stringMatching(/External chaincode call succeeded/));
  });

  it("should fail the transaction when the after hook invokes external chaincode for a failed result", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);
    const dto = plainToInstance(KVDto, {
      key: "test-key-after-hook",
      value: "zerg",
      uniqueKey: "unique-key-after-hook"
    });

    // When
    const response = chaincode.invoke(
      "TestGalaContract:ReturnErrorThenExternalCallInAfterHook",
      dto.serialize()
    );

    // Then
    await expect(response).rejects.toEqual(expect.stringMatching(/External chaincode call succeeded/));
    expect(chaincode.getWrites()).toEqual({});
  });

  it("should fail the transaction when a handler returns an error after invoking external chaincode", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);
    const dto = plainToInstance(KVDto, {
      key: "test-key-return",
      value: "zerg",
      uniqueKey: "unique-key-return"
    });

    // When
    const response = chaincode.invoke("TestGalaContract:ReturnErrorAfterExternalCall", dto.serialize());

    // Then
    await expect(response).rejects.toEqual(expect.stringMatching(/External chaincode call succeeded/));
    expect(chaincode.getWrites()).toEqual({});
  });

  it("should support batch operations with no partial success", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);
    const batchSubmit = plainToInstance(BatchDto, {
      uniqueKey: "unique-key-batch",
      operations: [
        { method: "PutKv", dto: { key: "test-key-1", value: "robot", uniqueKey: "unique-key-1" } },
        { method: "PutKv", dto: { key: "test-key-2", value: "zerg", uniqueKey: "unique-key-1" } },
        { method: "PutKv", dto: { key: "test-key-3", value: "human", uniqueKey: "unique-key-3" } }
      ],
      noPartialSuccess: true
    });

    // When
    const response = await chaincode.invoke("TestGalaContract:BatchSubmit", batchSubmit.serialize());

    // Then
    expect(response).toEqual(transactionErrorKey("BATCH_PARTIAL_SUCCESS_REQUIRED"));
    expect(response).toEqual(
      transactionErrorMessageContains(
        "Batch operation with index 1 failed with error: UNIQUE_TRANSACTION_CONFLICT: Unique transaction key unique-key-1 is already saved"
      )
    );
  });

  it("should disclose retained replay reservations when an atomic batch aborts", async () => {
    // Given a no-partial-success batch whose first op succeeds and reserves a key,
    // and whose second op fails on a duplicate key
    const chaincode = new TestChaincode([TestGalaContract]);
    const batchSubmit = plainToInstance(BatchDto, {
      uniqueKey: "unique-key-batch",
      operations: [
        { method: "PutKv", dto: { key: "test-key-1", value: "robot", uniqueKey: "unique-key-1" } },
        { method: "PutKv", dto: { key: "test-key-2", value: "zerg", uniqueKey: "unique-key-1" } },
        { method: "PutKv", dto: { key: "test-key-3", value: "human", uniqueKey: "unique-key-3" } }
      ],
      noPartialSuccess: true
    });

    // When the batch aborts
    const response = await chaincode.invoke("TestGalaContract:BatchSubmit", batchSubmit.serialize());

    // Then the error lists the replay reservations kept across the rollback
    expect(response).toEqual(transactionErrorKey("BATCH_PARTIAL_SUCCESS_REQUIRED"));
    expect(response).toEqual(
      transactionErrorMessageContains(
        "Rolled back, but these replay reservations are kept: unique-key-1, unique-key-batch."
      )
    );
  });

  it("should escape control characters in retained replay reservations", async () => {
    // Given a no-partial-success batch whose retained key contains a newline
    const chaincode = new TestChaincode([TestGalaContract]);
    const batchSubmit = plainToInstance(BatchDto, {
      uniqueKey: "unique-key-batch",
      operations: [
        {
          method: "PutKv",
          dto: { key: "test-key-1", value: "robot", uniqueKey: "unique-key-1\nFAKE LOG LINE" }
        },
        {
          method: "PutKv",
          dto: { key: "test-key-2", value: "zerg", uniqueKey: "unique-key-1\nFAKE LOG LINE" }
        },
        { method: "PutKv", dto: { key: "test-key-3", value: "human", uniqueKey: "unique-key-3" } }
      ],
      noPartialSuccess: true
    });

    // When the batch aborts
    const response = await chaincode.invoke("TestGalaContract:BatchSubmit", batchSubmit.serialize());

    // Then the error message escapes the newline instead of reproducing it as is
    expect(response).toEqual(transactionErrorKey("BATCH_PARTIAL_SUCCESS_REQUIRED"));
    expect(response).toEqual(
      transactionErrorMessageContains(
        "Rolled back, but these replay reservations are kept: unique-key-1\\x0aFAKE LOG LINE, unique-key-batch."
      )
    );
  });

  it("should fail on writes limit exceeded", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);
    const batchSubmit1 = plainToInstance(BatchDto, {
      uniqueKey: "unique-key-batch-1",
      operations: [
        { method: "PutKv", dto: { key: "test-key-1", value: "robot", uniqueKey: "unique-key-1" } },
        { method: "PutKv", dto: { key: "test-key-2", value: "zerg", uniqueKey: "unique-key-2" } },
        { method: "PutKv", dto: { key: "test-key-3", value: "human", uniqueKey: "unique-key-3" } },
        { method: "PutKv", dto: { key: "test-key-4", value: "alien", uniqueKey: "unique-key-4" } },
        { method: "PutKv", dto: { key: "test-key-5", value: "ai", uniqueKey: "unique-key-5" } }
      ],
      writesLimit: 4
    });

    const batchSubmit2 = plainToInstance(BatchDto, {
      uniqueKey: "unique-key-batch-2",
      operations: batchSubmit1.operations.slice(2),
      writesLimit: 3
    });

    // When
    const response1 = await chaincode.invoke("TestGalaContract:BatchSubmit", batchSubmit1.serialize());
    const savedKeys1 = Object.keys(chaincode.getStateAll()).sort();
    const response2 = await chaincode.invoke("TestGalaContract:BatchSubmit", batchSubmit2.serialize());
    const savedKeys2 = Object.keys(chaincode.getStateAll())
      .filter((k) => !savedKeys1.includes(k))
      .sort();

    // Then
    expect(response1).toEqual(
      transactionSuccess([
        transactionSuccess(),
        transactionSuccess(),
        transactionErrorKey("BATCH_WRITE_LIMIT_EXCEEDED"),
        transactionErrorKey("BATCH_WRITE_LIMIT_EXCEEDED"),
        transactionErrorKey("BATCH_WRITE_LIMIT_EXCEEDED")
      ])
    );
    expect(savedKeys1).toEqual([
      expect.stringContaining("unique-key-1"),
      expect.stringContaining("unique-key-2"),
      expect.stringContaining("unique-key-batch-1"),
      expect.stringContaining("test-key-1"),
      expect.stringContaining("test-key-2")
    ]);

    expect(response2).toEqual(
      transactionSuccess([
        transactionSuccess(),
        transactionErrorKey("BATCH_WRITE_LIMIT_EXCEEDED"),
        transactionErrorKey("BATCH_WRITE_LIMIT_EXCEEDED")
      ])
    );
    expect(savedKeys2).toEqual([
      expect.stringContaining("unique-key-3"),
      expect.stringContaining("unique-key-batch-2"),
      expect.stringContaining("test-key-3")
    ]);
  });

  it("should fail on reads limit exceeded", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);
    const batchSubmit = plainToInstance(BatchDto, {
      uniqueKey: "unique-key-batch",
      operations: [
        { method: "PutKv", dto: { key: "test-key-1", value: "robot", uniqueKey: "unique-key-1" } },
        { method: "PutKv", dto: { key: "test-key-2", value: "zerg", uniqueKey: "unique-key-2" } },
        { method: "PutKv", dto: { key: "test-key-3", value: "human", uniqueKey: "unique-key-3" } }
      ]
    });
    await chaincode.invoke("TestGalaContract:BatchSubmit", batchSubmit.serialize());

    const batchEvaluate = plainToInstance(BatchDto, {
      operations: [
        { method: "GetCachedKv", dto: { key: "test-key-1" } },
        { method: "GetCachedKv", dto: { key: "test-key-2" } },
        { method: "GetCachedKv", dto: { key: "test-key-3" } }
      ],
      readsLimit: 2
    });

    // When
    const response = await chaincode.invoke("TestGalaContract:BatchEvaluate", batchEvaluate.serialize());

    // Then
    expect(response).toEqual(
      transactionSuccess([
        transactionSuccess("robot"),
        transactionSuccess("zerg"),
        transactionErrorKey("BATCH_READ_LIMIT_EXCEEDED")
      ])
    );
  });

  it("should count raw getState reads toward the reads limit", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);
    const batchSubmit = plainToInstance(BatchDto, {
      uniqueKey: "unique-key-batch-raw",
      operations: [
        { method: "PutKv", dto: { key: "test-key-1", value: "robot", uniqueKey: "unique-key-1" } },
        { method: "PutKv", dto: { key: "test-key-2", value: "zerg", uniqueKey: "unique-key-2" } },
        { method: "PutKv", dto: { key: "test-key-3", value: "human", uniqueKey: "unique-key-3" } }
      ]
    });
    await chaincode.invoke("TestGalaContract:BatchSubmit", batchSubmit.serialize());

    const batchEvaluate = plainToInstance(BatchDto, {
      operations: [
        { method: "GetKv", dto: { key: "test-key-1" } },
        { method: "GetKv", dto: { key: "test-key-2" } },
        { method: "GetKv", dto: { key: "test-key-3" } }
      ],
      readsLimit: 2
    });

    // When
    const response = await chaincode.invoke("TestGalaContract:BatchEvaluate", batchEvaluate.serialize());

    // Then
    expect(response).toEqual(
      transactionSuccess([
        transactionSuccess("robot"),
        transactionSuccess("zerg"),
        transactionErrorKey("BATCH_READ_LIMIT_EXCEEDED")
      ])
    );
  });

  it("should drop a response that would exceed the response size budget and fail the rest", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);
    const batchSubmit = plainToInstance(BatchDto, {
      uniqueKey: "unique-key-batch-bytes",
      operations: [
        { method: "PutKv", dto: { key: "test-key-1", value: "robot", uniqueKey: "unique-key-1" } },
        { method: "PutKv", dto: { key: "test-key-2", value: "zerg", uniqueKey: "unique-key-2" } },
        { method: "PutKv", dto: { key: "test-key-3", value: "x".repeat(200), uniqueKey: "unique-key-3" } },
        { method: "PutKv", dto: { key: "test-key-4", value: "y", uniqueKey: "unique-key-4" } }
      ]
    });
    await chaincode.invoke("TestGalaContract:BatchSubmit", batchSubmit.serialize());

    const sizeOf = (value: string) => Buffer.byteLength(serialize(GalaChainResponse.Success(value)));
    const limit = sizeOf("robot") + sizeOf("zerg") + 50;
    const replaced = jest.replaceProperty(BatchDto, "EVALUATE_RESPONSE_BYTES_LIMIT", limit);

    const batchEvaluate = plainToInstance(BatchDto, {
      operations: [
        { method: "GetCachedKv", dto: { key: "test-key-1" } },
        { method: "GetCachedKv", dto: { key: "test-key-2" } },
        { method: "GetCachedKv", dto: { key: "test-key-3" } },
        { method: "GetCachedKv", dto: { key: "test-key-4" } }
      ]
    });

    // When
    const response = await chaincode.invoke("TestGalaContract:BatchEvaluate", batchEvaluate.serialize());
    replaced.restore();

    // Then
    expect(response).toEqual(
      transactionSuccess([
        transactionSuccess("robot"),
        transactionSuccess("zerg"),
        transactionErrorKey("BATCH_RESPONSE_SIZE_LIMIT_EXCEEDED"),
        transactionErrorKey("BATCH_RESPONSE_SIZE_LIMIT_EXCEEDED")
      ])
    );
  });

  it("should count rows fetched by a paginated read toward the reads limit", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);
    const adminPrivateKey = process.env.DEV_ADMIN_PRIVATE_KEY as string;

    const createSuperhero = (dto: SuperheroDto) =>
      chaincode.invoke(
        "TestGalaContract:CreateSuperhero",
        dto
          .withOperation("asset-channel_basic-asset_TestGalaContract:CreateSuperhero")
          .signed(adminPrivateKey)
          .serialize()
      );

    await createSuperhero(SuperheroDto.create("Batman", 32));
    await createSuperhero(SuperheroDto.create("Penguin", 55));
    await createSuperhero(SuperheroDto.create("Joker", 44));

    const batchEvaluate = plainToInstance(BatchDto, {
      operations: [
        { method: "QuerySuperheroesWithPagination", dto: { limit: 10 } },
        { method: "QuerySuperheroesWithPagination", dto: { limit: 10 } }
      ],
      readsLimit: 2
    });

    // When
    const response = await chaincode.invoke("TestGalaContract:BatchEvaluate", batchEvaluate.serialize());

    // Then
    expect(response).toEqual(
      transactionSuccess([transactionSuccess(), transactionErrorKey("BATCH_READ_LIMIT_EXCEEDED")])
    );
  });

  it("should count rows fetched by a history read toward the reads limit", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);
    const batchSubmit = plainToInstance(BatchDto, {
      uniqueKey: "unique-key-batch-history",
      operations: [
        { method: "PutKv", dto: { key: "test-key-1", value: "robot", uniqueKey: "unique-key-1" } },
        { method: "PutKv", dto: { key: "test-key-2", value: "zerg", uniqueKey: "unique-key-2" } }
      ]
    });
    await chaincode.invoke("TestGalaContract:BatchSubmit", batchSubmit.serialize());

    const batchEvaluate = plainToInstance(BatchDto, {
      operations: [
        { method: "GetObjectHistory", dto: { objectId: "test-key-1" } },
        { method: "GetObjectHistory", dto: { objectId: "test-key-2" } }
      ],
      readsLimit: 1
    });

    // When
    const response = await chaincode.invoke("TestGalaContract:BatchEvaluate", batchEvaluate.serialize());

    // Then
    expect(response).toEqual(
      transactionSuccess([transactionSuccess(), transactionErrorKey("BATCH_READ_LIMIT_EXCEEDED")])
    );
  });

  it("should fail on duplicate unique keys", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);
    const batchSubmit = plainToInstance(BatchDto, {
      uniqueKey: "unique-key-1",
      operations: [
        { method: "PutKv", dto: { key: "test-key-1", value: "robot", uniqueKey: "unique-key-1" } },
        { method: "PutKv", dto: { key: "test-key-2", value: "zerg", uniqueKey: "unique-key-2" } },
        { method: "PutKv", dto: { key: "test-key-3", value: "human", uniqueKey: "unique-key-2" } }
      ]
    });

    // When
    const response = await chaincode.invoke("TestGalaContract:BatchSubmit", batchSubmit.serialize());
    const savedKeys = Object.keys(chaincode.getStateAll()).sort();

    // Then
    expect(response).toEqual(
      transactionSuccess([
        transactionErrorKey("UNIQUE_TRANSACTION_CONFLICT"),
        transactionSuccess(),
        transactionErrorKey("UNIQUE_TRANSACTION_CONFLICT")
      ])
    );
    expect(savedKeys).toEqual([
      expect.stringContaining("unique-key-1"),
      expect.stringContaining("unique-key-2"),
      expect.stringContaining("test-key-2")
    ]);
  });

  it("should reset writes occurring during failed transactions", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);
    const batchSubmit1 = plainToInstance(BatchDto, {
      operations: [
        {
          method: "PutNestedKv",
          dto: { key: "test-key-1", array: ["robot"], uniqueKey: "unique-key-1-1" }
        },
        {
          method: "ErrorAfterPutNestedKv",
          dto: { key: "test-key-1", array: ["robot", "zerg"], uniqueKey: "unique-key-1-2" }
        },
        {
          method: "GetSetPutNestedKv",
          dto: { key: "test-key-1", array: ["human"], uniqueKey: "unique-key-1-3" }
        }
      ],
      uniqueKey: "unique-key-batch-1",
      writesLimit: 1000
    });

    const batchSubmit2 = plainToInstance(BatchDto, {
      operations: [
        {
          method: "PutNestedKv",
          dto: { key: "test-key-2", array: ["robot"], uniqueKey: "unique-key-2-1" }
        },
        {
          method: "GetSetPutNestedKv",
          dto: { key: "test-key-2", array: ["zerg"], uniqueKey: "unique-key-2-2" }
        },
        {
          method: "GetSetPutNestedKv",
          dto: { key: "test-key-2", array: ["human"], uniqueKey: "unique-key-2-3" }
        }
      ],
      uniqueKey: "unique-key-batch-2",
      writesLimit: 1000
    });

    // When
    const response1 = await chaincode.invoke("TestGalaContract:BatchSubmit", batchSubmit1.serialize());
    const response2 = await chaincode.invoke("TestGalaContract:BatchSubmit", batchSubmit2.serialize());

    // Then
    expect(response1).toEqual(
      transactionSuccess([
        transactionSuccess(),
        transactionErrorMessageContains("Some error after put was invoked"),
        transactionSuccess({ key: "test-key-1", array: ["robot", "human"] })
      ])
    );
    expect(response2).toEqual(
      transactionSuccess([
        transactionSuccess(),
        transactionSuccess({ key: "test-key-2", array: ["robot", "zerg"] }),
        transactionSuccess({ key: "test-key-2", array: ["robot", "zerg", "human"] })
      ])
    );
  });

  it("should reset writes occurring during unterminated async operation", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);
    const batchSubmit = plainToInstance(BatchDto, {
      operations: [
        {
          method: "UnterminatedAsyncErrorOp",
          dto: { key: "test-key-1", text: "robot", uniqueKey: "unique-key-1" }
        },
        {
          method: "DelayedOp",
          dto: { key: "test-key-1", text: "human", uniqueKey: "unique-key-2" }
        }
      ],
      uniqueKey: "unique-key-batch-1",
      writesLimit: 1000
    });

    // When
    const response = await chaincode.invoke("TestGalaContract:BatchSubmit", batchSubmit.serialize());

    // Then
    expect(response).toEqual(
      transactionSuccess([
        transactionErrorMessageContains("Async operation was not awaited"),
        transactionSuccess()
      ])
    );

    expect(chaincode.getStateAll()).toMatchObject({
      "test-key-1": "human"
    });
  });

  it("should persist uniqueKey of a failed inner batch operation", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);
    const firstBatch = plainToInstance(BatchDto, {
      uniqueKey: "unique-key-batch-1",
      operations: [
        {
          method: "ErrorAfterPutKv",
          dto: { key: "test-key-1", value: "robot", uniqueKey: "failed-inner-uk" }
        }
      ]
    });
    const secondBatch = plainToInstance(BatchDto, {
      uniqueKey: "unique-key-batch-2",
      operations: [
        {
          method: "PutKv",
          dto: { key: "test-key-2", value: "human", uniqueKey: "failed-inner-uk" }
        }
      ]
    });

    // When
    const first = await chaincode.invoke("TestGalaContract:BatchSubmit", firstBatch.serialize());
    const second = await chaincode.invoke("TestGalaContract:BatchSubmit", secondBatch.serialize());

    // Then the inner uniqueKey is consumed even though the inner op failed
    expect(first).toEqual(
      transactionSuccess([transactionErrorMessageContains("Some error after put was invoked")])
    );
    expect(chaincode.getStateAll()["test-key-1"]).toBeUndefined();
    expect(second).toEqual(transactionSuccess([transactionErrorKey("UNIQUE_TRANSACTION_CONFLICT")]));
    expect(chaincode.getStateAll()["test-key-2"]).toBeUndefined();
  });

  it("should get proper ctx data for transactions in batch", async () => {
    // Given
    const { user: user1, state: state1 } = await generateUser("user1");
    const { user: user2, state: state2 } = await generateUser();

    const signedDto = (u: ChainUser, uniqueKey: string) =>
      u.sign(
        plainToInstance(ChainCallDTO, { uniqueKey }).withOperation(
          "asset-channel_basic-asset_TestGalaContract:GetCtxData"
        )
      );

    const chaincode = new TestChaincode([TestGalaContract], { ...state1, ...state2 });

    const batchSubmit = plainToInstance(BatchDto, {
      operations: [
        { method: "GetCtxData", dto: signedDto(user1, "test-key-1") },
        { method: "GetCtxData", dto: signedDto(user2, "test-key-2") }
      ],
      uniqueKey: "unique-key-batch-1"
    });

    // When
    const response = await chaincode.invoke<GalaChainResponse<GalaChainResponse<unknown>[]>>(
      "TestGalaContract:BatchSubmit",
      batchSubmit.serialize()
    );

    // Then
    const firstOperationResponse = response?.Data?.[0]?.Data as { txUnixTime: number; txId: string };

    expect(response).toEqual(
      transactionSuccess([
        transactionSuccess({
          callingUser: user1.identityKey,
          txId: expect.stringMatching(/^[a-zA-Z0-9_-]+|0$/),
          txUnixTime: expect.any(Number)
        }),
        transactionSuccess({
          callingUser: user2.identityKey,
          txId: firstOperationResponse?.txId?.replace("|0", "|1"),
          txUnixTime: firstOperationResponse?.txUnixTime
        })
      ])
    );
  });
});

async function generateUser(name?: string) {
  const user = ChainUser.withRandomKeys(name);

  const publicKey = await createValidChainObject(PublicKey, {
    publicKey: signatures.normalizePublicKey(user.publicKey).toString("base64")
  });

  const userProfile = await createValidChainObject(UserProfile, {
    alias: user.identityKey as UserAlias,
    ethAddress: user.ethAddress
  });

  const state = {
    [`\u0000GCPK\u0000${user.identityKey}\u0000`]: publicKey.serialize(),
    [`\u0000GCUP\u0000${user.ethAddress}\u0000`]: userProfile.serialize()
  };

  return { user, state };
}

describe("transaction expiration", () => {
  it("should fail if dto expires at is in the past", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);
    const dto1 = await createValidDTO(KVDto, {
      dtoExpiresAt: Date.now() - 1000,
      uniqueKey: "test-key-1",
      key: "test-key-1"
    });

    const dto2 = await createValidDTO(KVDto, {
      dtoExpiresAt: Date.now() + 1000,
      uniqueKey: "test-key-2",
      key: "test-key-2"
    });

    // When
    const response1 = await chaincode.invoke("TestGalaContract:GetKv", dto1.serialize());
    const response2 = await chaincode.invoke("TestGalaContract:GetKv", dto2.serialize());

    // Then
    expect(response1).toEqual(transactionErrorKey("EXPIRED"));
    expect(response1).toEqual(transactionErrorMessageContains("DTO expired at"));
    expect(response2).toEqual(transactionErrorKey("NOT_FOUND"));
  });

  it("should fail when dto expires at is zero", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);
    const dto = await createValidDTO(KVDto, {
      dtoExpiresAt: 0,
      uniqueKey: "test-key-0",
      key: "test-key-0"
    });

    // When
    const response = await chaincode.invoke("TestGalaContract:GetKv", dto.serialize());

    // Then
    expect(response).toEqual(transactionErrorKey("EXPIRED"));
  });
});

describe("GalaContract operation id", () => {
  it("should accept a DTO signed for Contract:Method when the call has no contract prefix", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);
    const adminPrivateKey = process.env.DEV_ADMIN_PRIVATE_KEY as string;
    const dto = SuperheroDto.create("Batman", 32)
      .withOperation("asset-channel_basic-asset_TestGalaContract:CreateSuperhero")
      .signed(adminPrivateKey);

    // When
    const response = await chaincode.invoke("CreateSuperhero", dto.serialize());

    // Then
    expect(response).toEqual(transactionSuccess());
  });

  it("should reject a DTO signed for a bare method name", async () => {
    // Given
    const chaincode = new TestChaincode([TestGalaContract]);
    const adminPrivateKey = process.env.DEV_ADMIN_PRIVATE_KEY as string;
    const dto = SuperheroDto.create("Batman", 32)
      .withOperation("asset-channel_basic-asset_CreateSuperhero")
      .signed(adminPrivateKey);

    // When
    const response = await chaincode.invoke("CreateSuperhero", dto.serialize());

    // Then
    expect(response).toEqual(transactionErrorKey("UNAUTHORIZED"));
  });
});

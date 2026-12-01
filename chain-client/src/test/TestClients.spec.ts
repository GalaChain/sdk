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
import { buildChainUserAPI, commonContractAPI, publicKeyContractAPI } from "../api";
import { ChainClient, ChainUser, ContractConfig } from "../generic";
import { genKeyPair } from "../generic/keys";
import { GalaChainResponse } from "../wire";
import { TestClients } from "./TestClients";
import { createChainClient } from "./createChainClient";

/**
 * Test suite for TestClients factory functionality.
 *
 * Verifies that TestClients can create properly configured chain clients
 * with default and custom configurations, and that the resulting clients
 * have the expected API methods available.
 */

jest.mock("./createChainClient");

beforeAll(() => {
  process.env.DEV_ADMIN_PRIVATE_KEY ??= genKeyPair().privateKey;
  (createChainClient as jest.Mock).mockImplementation(() => new ChainClientMock());
});

afterEach(() => {
  (createChainClient as jest.Mock).mockImplementation(() => new ChainClientMock());
});

afterAll(() => {
  jest.restoreAllMocks();
});

it("should create client for default config", async () => {
  // When
  const clients = await TestClients.create();

  // Then (some random checks verifying that the clients are created, and compilation succeeds)
  expect(typeof clients.pk).toEqual("object");
  expect(typeof clients.pk.RegisterUser).toEqual("function");
  expect(typeof clients.assets.GetContractVersion).toEqual("function");
  expect(typeof clients.disconnect).toEqual("function");
});

it("should create client for custom config", async () => {
  // Given
  const customConfig = {
    token: {
      channel: "product-channel",
      chaincode: "basic-product",
      contract: "GalaChainToken",
      api: commonContractAPI
    },
    auth: {
      channel: "product-channel",
      chaincode: "basic-product",
      contract: "PublicKeyContract",
      api: publicKeyContractAPI
    }
  };

  // When
  const clients = await TestClients.create(customConfig);

  // Then
  expect(typeof clients.token).toEqual("object");
  expect(typeof clients.token.GetContractVersion).toEqual("function");
  expect(typeof clients.auth).toEqual("object");
  expect(typeof clients.auth.RegisterUser).toEqual("function");
  expect(typeof clients.disconnect).toEqual("function");
});

it("should include and admin API for admin client", async () => {
  // Given
  const customConfig = {
    token: {
      channel: "product-channel",
      chaincode: "basic-product",
      contract: "GalaChainToken",
      api: commonContractAPI
    }
  };

  // When
  const clients = await TestClients.createForAdmin(customConfig);

  // Then
  expect(typeof clients.token).toEqual("object");
  expect(typeof clients.token.GetContractVersion).toEqual("function");
  expect(typeof clients.createRegisteredUser).toEqual("function");
});

it("should register a new user with a bound operation and a key-possession proof when no alias is given", async () => {
  // Given
  const submitTransaction = jest.fn().mockResolvedValue(GalaChainResponse.Success("client|generated"));
  (createChainClient as jest.Mock).mockImplementation((user: ChainUser, contract: ContractConfig) =>
    new RegisterUserClientMock(contract, submitTransaction).extendAPI(buildChainUserAPI(user))
  );
  const clients = await TestClients.createForAdmin();

  // When
  await clients.createRegisteredUser();

  // Then
  const registerUserCall = submitTransaction.mock.calls.find(([method]) => method === "RegisterUser");
  const dto = registerUserCall?.[1];
  expect(dto.user).toMatch(/^client\|/);
  expect(dto.dtoOperation).toEqual("product-channel_basic-product_PublicKeyContract:RegisterUser");
  expect(dto.publicKeySignature).toBeDefined();
  expect(dto.signature).toBeDefined();
});

class RegisterUserClientMock extends ChainClient {
  constructor(
    contract: ContractConfig,
    private readonly submit: jest.Mock
  ) {
    // eslint-disable-next-line @typescript-eslint/ban-ts-comment
    // @ts-ignore
    super(undefined, undefined, contract, undefined);
  }

  disconnect(): Promise<void> {
    return Promise.resolve(undefined);
  }

  evaluateTransaction(): Promise<GalaChainResponse<unknown>> {
    return Promise.resolve(GalaChainResponse.Success({}));
  }

  submitTransaction(method: string, dto?: unknown): Promise<GalaChainResponse<unknown>> {
    return this.submit(method, dto);
  }
}

class ChainClientMock extends ChainClient {
  constructor() {
    // eslint-disable-next-line @typescript-eslint/ban-ts-comment
    // @ts-ignore
    super(undefined, undefined, undefined);
  }

  disconnect(): Promise<void> {
    return Promise.resolve(undefined);
  }

  evaluateTransaction(): Promise<GalaChainResponse<unknown>> {
    return Promise.resolve(GalaChainResponse.Success({}));
  }

  submitTransaction(): Promise<GalaChainResponse<unknown>> {
    return Promise.resolve(GalaChainResponse.Success({}));
  }
}

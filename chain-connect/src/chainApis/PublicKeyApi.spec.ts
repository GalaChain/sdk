/**
 * @jest-environment node
 */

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
  RegisterUserDto,
  UpdatePublicKeyDto,
  UserAlias,
  createValidSubmitDTO,
  signatures
} from "@gala-chain/api";
import type { PublicKeyContract as PublicKeyContractClass } from "@gala-chain/chaincode";
import { TestChaincode } from "@gala-chain/test";

import { mockFetch } from "../../test/test-utils";
import { SigningClient } from "../customClients";
import { SigningType } from "../types";
import { PublicKeyApi } from "./PublicKeyApi";

const adminKey = "88698cb1145865953be1a6dafd9646c3dd4c0ec3955b35d89676242129636a0b";
const userKey = "1111111111111111111111111111111111111111111111111111111111111111";
const newKey = "62fa12aaf85829fab618755747a7f75c256bfc5ceab2cc24c668c55f1985cfad";
const userAlias = "client|rotator" as UserAlias;
const operationTarget = { channel: "asset-channel", chaincode: "basic-asset", contract: "PublicKeyContract" };

describe("PublicKeyApi.withNewKeyProof", () => {
  const originalEnv = { ...process.env };

  let PublicKeyContract: typeof PublicKeyContractClass;

  beforeAll(async () => {
    process.env.DEV_ADMIN_USER_ID = "client|admin";
    process.env.DEV_ADMIN_PUBLIC_KEY = signatures.getPublicKey(adminKey);
    process.env.CORE_CHAINCODE_LOGGING_LEVEL = "error";
    process.env.LOG_LEVEL = "error";

    // The chaincode reads its log level and reports its package check when it is loaded
    const log = jest.spyOn(console, "log").mockImplementation(() => undefined);
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    ({ PublicKeyContract } = await import("@gala-chain/chaincode"));
    log.mockRestore();
    warn.mockRestore();
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  /** Sends every request the client makes to an in-memory PublicKeyContract. */
  function chainBehindFetch(chaincode: TestChaincode) {
    global.fetch = jest.fn(async (url: string, init: { body: string }) => {
      const method = url.split("/").pop();
      const response = await chaincode.invoke(`PublicKeyContract:${method}`, init.body);
      const text = JSON.stringify(response);
      return { ok: true, text: async () => text, headers: { get: () => undefined } };
    }) as unknown as typeof fetch;
  }

  it.each([SigningType.SIGN_TYPED_DATA, SigningType.PERSONAL_SIGN])(
    "should register and rotate a key on chain with %s",
    async (signingType) => {
      // Given
      const chaincode = new TestChaincode([PublicKeyContract]);
      chainBehindFetch(chaincode);
      const options = { network: "DEV" as const, ...operationTarget, signingType };
      const adminApi = new PublicKeyApi("https://example.com", new SigningClient(adminKey, options));
      const userApi = new PublicKeyApi("https://example.com", new SigningClient(userKey, options));

      const registration = await adminApi.withNewKeyProof(
        "RegisterUser",
        await createValidSubmitDTO(RegisterUserDto, {
          user: userAlias,
          publicKey: signatures.getPublicKey(userKey)
        }),
        userKey
      );
      const rotation = await userApi.withNewKeyProof(
        "UpdatePublicKey",
        await createValidSubmitDTO(UpdatePublicKeyDto, {
          publicKey: signatures.getPublicKey(newKey),
          userAlias
        }),
        newKey
      );

      // When
      const registered = await adminApi.RegisterUser(registration);
      const rotated = await userApi.UpdatePublicKey(rotation);

      // Then
      expect(registered.Data).toEqual(userAlias);
      expect(rotated.Status).toEqual(1);
      expect(rotation.dtoOperation).toEqual("asset-channel_basic-asset_PublicKeyContract:UpdatePublicKey");
      expect(rotation.domainName).toEqual("GalaChainDev");
    }
  );
});

describe("PublicKeyApi with a new-key proof that misses fields", () => {
  const options = { ...operationTarget, signingType: SigningType.PERSONAL_SIGN };

  async function rotation(fields: { dtoOperation?: string; domainName?: string }) {
    const dto = await createValidSubmitDTO(UpdatePublicKeyDto, {
      publicKey: signatures.getPublicKey(newKey),
      userAlias,
      ...fields
    });
    return dto.withPublicKeySignedBy(newKey);
  }

  it("should refuse to sign when dtoOperation is missing", async () => {
    // Given
    mockFetch({ Data: {}, Status: 1 });
    const api = new PublicKeyApi("https://example.com", new SigningClient(userKey, options));
    const dto = await rotation({ domainName: "GalaChainDev" });

    // When & Then
    await expect(api.UpdatePublicKey(dto)).rejects.toThrow(
      "The new-key proof does not cover dtoOperation. Set dtoOperation before creating the " +
        "new-key proof, or prepare the payload with PublicKeyApi.withNewKeyProof."
    );
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("should refuse to sign when domainName is missing outside mainnet", async () => {
    // Given
    mockFetch({ Data: "client|rotator", Status: 1 });
    const api = new PublicKeyApi(
      "https://example.com",
      new SigningClient(userKey, { ...options, network: "STG" })
    );
    const dto = (
      await createValidSubmitDTO(RegisterUserDto, {
        user: userAlias,
        publicKey: signatures.getPublicKey(newKey),
        dtoOperation: "asset-channel_basic-asset_PublicKeyContract:RegisterUser"
      })
    ).withPublicKeySignedBy(newKey);

    // When & Then
    await expect(api.RegisterUser(dto)).rejects.toThrow(
      "The new-key proof does not cover domainName. Set domainName to GalaChainStage before " +
        "creating the new-key proof, or prepare the payload with PublicKeyApi.withNewKeyProof."
    );
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("should sign without domainName on mainnet", async () => {
    // Given
    mockFetch({ Data: {}, Status: 1 });
    const api = new PublicKeyApi(
      "https://example.com",
      new SigningClient(userKey, { ...options, network: "MNT" })
    );
    const dto = await rotation({
      dtoOperation: "asset-channel_basic-asset_PublicKeyContract:UpdatePublicKey"
    });

    // When
    await api.UpdatePublicKey(dto);

    // Then
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it("should refuse to create a proof when no operation can be named", async () => {
    // Given
    const api = new PublicKeyApi("https://example.com", new SigningClient(userKey, { network: "DEV" }));
    const dto = await createValidSubmitDTO(UpdatePublicKeyDto, {
      publicKey: signatures.getPublicKey(newKey),
      userAlias
    });

    // When & Then
    await expect(api.withNewKeyProof("UpdatePublicKey", dto, newKey)).rejects.toThrow(
      "Cannot create a new-key proof without an operation. Set channel, chaincode, and contract " +
        "on the client, or set dtoOperation on the payload."
    );
  });
});

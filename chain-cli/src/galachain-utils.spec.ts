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
import axios from "axios";

import { consts } from "./__test__/data";
import { getDeploymentResponse, readDeploymentResponse, streamLogs } from "./galachain-utils";

jest.mock("axios");

const mockedAxios = axios as jest.Mocked<typeof axios>;

describe("service portal requests", () => {
  afterEach(() => {
    jest.useRealTimers();
    jest.resetAllMocks();
  });

  it("bounds a deployment status request", async () => {
    mockedAxios.get.mockResolvedValue({
      data: {
        network: "test",
        channel: "product-channel",
        chaincode: "basic-product",
        imageName: "basic-product",
        sequence: 1,
        status: "CC_DEPLOYED",
        adminPublicKey: "0x01",
        lastUpdated: "2026-01-01T00:00:00.000Z",
        developersPublicKeys: []
      }
    });

    await getDeploymentResponse({
      privateKey: consts.developerPrivateKey,
      chaincodeName: consts.chaincodeName
    });

    expect(mockedAxios.get).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        timeout: 30_000,
        maxContentLength: 10 * 1024 * 1024,
        maxBodyLength: 10 * 1024 * 1024
      })
    );
  });

  it("rejects a deployment response that omits required fields", async () => {
    mockedAxios.get.mockResolvedValue({ data: { status: "CC_DEPLOYED" } });

    await expect(
      getDeploymentResponse({
        privateKey: consts.developerPrivateKey,
        chaincodeName: consts.chaincodeName
      })
    ).rejects.toThrow(/Deployment response is missing/);
  });

  it("accepts a registration response without network or sequence", () => {
    // Given
    const data = {
      channel: "testnet01",
      chaincode: consts.chaincodeName,
      imageName: null,
      status: "CH_CREATED",
      adminPublicKey: consts.chaincodeAdminPublicKey,
      lastUpdated: "2025-04-08T13:50:16.881Z",
      developersPublicKeys: [consts.developerPublicKey]
    };

    // When
    const result = readDeploymentResponse(data);

    // Then
    expect(result.status).toBe("CH_CREATED");
    expect(result.imageName).toBeNull();
    expect(result.network).toBeUndefined();
    expect(result.sequence).toBeUndefined();
  });

  it("accepts a scheduled-deployment response with a null image name", () => {
    // Given
    const data = {
      network: "TNT",
      channel: "testnet01",
      chaincode: consts.chaincodeName,
      adminPublicKey: consts.chaincodeAdminPublicKey,
      developersPublicKeys: [consts.developerPublicKey],
      imageName: null,
      sequence: 1,
      status: "CC_DEPLOY_SCHEDULED",
      lastUpdated: "2025-04-08T16:30:03.757Z"
    };

    // When
    const result = readDeploymentResponse(data);

    // Then
    expect(result.status).toBe("CC_DEPLOY_SCHEDULED");
    expect(result.imageName).toBeNull();
    expect(result.sequence).toBe(1);
  });

  it("requires image-specific fields for a confirmed deployed artifact", () => {
    // Given
    const data = {
      network: "TNT",
      channel: "testnet01",
      chaincode: consts.chaincodeName,
      adminPublicKey: consts.chaincodeAdminPublicKey,
      developersPublicKeys: [consts.developerPublicKey],
      imageName: null,
      sequence: 1,
      status: "CC_DEPLOYED",
      lastUpdated: "2025-04-08T16:30:03.757Z"
    };

    // When & Then
    expect(() => readDeploymentResponse(data)).toThrow(/Deployment response is missing imageName/);
  });

  it("bounds only the start of a log stream", async () => {
    jest.useFakeTimers();
    mockedAxios.get.mockResolvedValue({
      data: {
        on(event: string, listener: () => void) {
          if (event === "end") {
            listener();
          }
        },
        removeAllListeners() {
          return undefined;
        }
      },
      headers: { "content-type": "text/event-stream" }
    });

    await streamLogs({ privateKey: consts.developerPrivateKey }, () => undefined);

    const config = mockedAxios.get.mock.calls[0][1] as { timeout?: number; signal: AbortSignal };
    expect(config.timeout).toBeUndefined();
    expect(config.signal.aborted).toBe(false);

    await jest.advanceTimersByTimeAsync(30_000);
    expect(config.signal.aborted).toBe(false);
  });
});

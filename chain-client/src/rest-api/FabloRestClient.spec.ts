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

import { ChainClientBuilder } from "../generic";
import { GalaChainResponse } from "../wire";
import { FabloRestClient } from "./FabloRestClient";
import { globalRestApiConfig } from "./GlobalRestApiConfig";

const url = "https://fablo.example";
const contract = { channel: "product", chaincode: "assets", contract: "GalaChainToken" };
const credentials = { adminKey: "admin", adminSecret: "secret" };
const builder = Promise.resolve(undefined as unknown as ChainClientBuilder);

function newClient() {
  return new FabloRestClient(builder, url, contract, credentials, Promise.resolve("token-a"), "Org1");
}

describe("Fablo REST client", () => {
  beforeEach(() => {
    globalRestApiConfig.setContractApi(url, {
      channelName: contract.channel,
      chaincodeName: contract.chaincode,
      contractName: contract.contract,
      contractPath: "product/assets",
      api: {
        methods: [
          { methodName: "Ping", isWrite: false },
          { methodName: "Save", isWrite: true }
        ]
      }
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("queries a read method through the authenticated query route", async () => {
    // Given a directly constructed Fablo client
    const post = jest
      .spyOn(axios, "post")
      .mockResolvedValue({ data: { response: { Status: 1, Data: "pong" } } });
    const client = newClient();

    // When a read-only method is evaluated
    const result = await client.evaluateTransaction("Ping");

    // Then it posts to the Fablo query route with a bearer token and the Fablo payload
    expect(GalaChainResponse.isSuccess(result)).toBe(true);
    const [path, payload, config] = post.mock.calls[0];
    expect(path).toBe(`${url}/query/${contract.channel}/${contract.chaincode}`);
    expect(payload).toEqual({ method: `${contract.contract}:Ping`, args: [] });
    expect(config?.headers).toMatchObject({ Authorization: "Bearer token-a" });
  });

  it("submits a write method through the authenticated invoke route", async () => {
    // Given a directly constructed Fablo client
    const post = jest
      .spyOn(axios, "post")
      .mockResolvedValue({ data: { response: { Status: 1, Data: "saved" } } });
    const client = newClient();

    // When a write method is submitted
    const result = await client.submitTransaction("Save");

    // Then it posts to the Fablo invoke route
    expect(GalaChainResponse.isSuccess(result)).toBe(true);
    expect(post.mock.calls[0][0]).toBe(`${url}/invoke/${contract.channel}/${contract.chaincode}`);
  });

  it("keeps a top-level chain error that also carries a nested success response", async () => {
    // Given a failed request whose chain error body also embeds a successful Fablo response
    jest.spyOn(axios, "post").mockRejectedValue({
      response: {
        data: { error: { Status: 0, Message: "denied", response: { Status: 1, Data: "pong" } } }
      }
    });
    const client = newClient();

    // When
    const result = await client.evaluateTransaction("Ping");

    // Then
    expect(GalaChainResponse.isSuccess(result)).toBe(false);
    expect(result).toMatchObject({ Status: 0, Message: "denied" });
  });

  it("reports a metadata response without a wrapper as a failed lookup", async () => {
    // Given a metadata endpoint that returns no body
    jest.spyOn(axios, "post").mockResolvedValue({ data: undefined });

    // When
    const lookup = FabloRestClient.getContractApis("token-a", url, {
      channels: [
        {
          channelName: contract.channel,
          contracts: [{ chaincodeName: contract.chaincode, contractName: contract.contract }]
        }
      ]
    } as never);

    // Then
    await expect(lookup).rejects.toThrow(`Failed to get ${contract.contract}:GetContractAPI`);
  });

  it("does not leave the derived readiness promise unobserved when its builder fails", async () => {
    // Given a builder that rejects during initialization
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);

    try {
      const failingBuilder = Promise.reject(new Error("builder failed"));
      void failingBuilder.catch(() => undefined); // observe the input; only the derived promise is under test
      const client = new FabloRestClient(
        failingBuilder,
        url,
        contract,
        credentials,
        Promise.resolve("token-a"),
        "Org1"
      );

      // When the caller observes readiness through its normal path and catches the failure
      await expect(client.isReady()).rejects.toThrow("builder failed");
      await new Promise((resolve) => setImmediate(resolve));

      // Then no derived promise rejects without a handler
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});

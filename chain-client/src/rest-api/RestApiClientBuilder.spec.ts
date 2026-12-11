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

import { GalaChainResponse } from "../wire";
import { RestApiStatus, globalRestApiConfig } from "./GlobalRestApiConfig";
import { RestApiClientBuilder } from "./RestApiClientBuilder";

const contract = { channel: "product", chaincode: "assets", contract: "GalaChainToken" };
const credentials = { adminKey: "admin", adminSecret: "secret" };
const restConfig = {
  channels: [
    {
      channelName: "product",
      pathFragment: "product",
      contracts: [{ chaincodeName: "assets", contractName: "GalaChainToken", pathFragment: "assets" }]
    }
  ]
};

describe("chain REST client", () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it("loads contract metadata and does not call user enrollment", async () => {
    const url = "https://gcrest.example";
    const get = jest.spyOn(axios, "get");
    const post = jest.spyOn(axios, "post").mockResolvedValue({
      data: { Status: 1, Data: { methods: [{ methodName: "Ping", isWrite: false }] } }
    });
    const builder = new RestApiClientBuilder(url, "Org1", credentials, restConfig);

    await builder.forContract(contract).evaluateTransaction("Ping");

    const urls = post.mock.calls.map((call) => String(call[0]));
    expect(urls).toContain(`${url}/product/assets/GetContractAPI`);
    expect(urls.some((called) => called.includes("/user/enroll"))).toBe(false);
    expect(get).not.toHaveBeenCalled();
  });

  it("retries initialization after a failed attempt", async () => {
    const url = "https://retry-init.example";
    jest
      .spyOn(axios, "post")
      .mockRejectedValueOnce(new Error("metadata down"))
      .mockResolvedValue({ data: { Status: 1, Data: { methods: [] } } });

    const builder = new RestApiClientBuilder(url, "Org1", credentials, restConfig);
    const first = builder.forContract(contract);
    await expect(first.evaluateTransaction("Ping")).rejects.toThrow("metadata down");
    expect(globalRestApiConfig.getStatus(url)).toBe(RestApiStatus.NONE);

    const second = builder.forContract(contract);
    await expect(second.evaluateTransaction("Ping")).rejects.toThrow(/Cannot find method API/);
    expect(globalRestApiConfig.getStatus(url)).toBe(RestApiStatus.INITIALIZED);
  });

  it("keeps one builder's discovery failure from rejecting another builder at the same endpoint", async () => {
    // Given two builders at one endpoint with different credentials and routes
    const url = "https://shared-discovery.example";
    const credsA = { adminKey: "admin", adminSecret: "a" };
    const credsB = { adminKey: "admin", adminSecret: "b" };
    const channelFor = (fragment: string) => ({
      channelName: "product",
      pathFragment: fragment,
      contracts: [{ chaincodeName: "assets", contractName: "GalaChainToken", pathFragment: "tokens" }]
    });
    jest.spyOn(axios, "post").mockImplementation((requestUrl: unknown) => {
      if (String(requestUrl).includes("route-a")) {
        return Promise.reject(new Error("route-a down"));
      }
      return Promise.resolve({
        data: { Status: 1, Data: { methods: [{ methodName: "Ping", isWrite: false }] } }
      });
    });

    const builderA = new RestApiClientBuilder(url, "Org1", credsA, { channels: [channelFor("route-a")] });
    const builderB = new RestApiClientBuilder(url, "Org1", credsB, { channels: [channelFor("route-b")] });

    // When one builder's own discovery fails while the other is concurrently initializing
    const clientA = builderA.forContract(contract);
    const clientB = builderB.forContract(contract);
    const resultA = clientA.evaluateTransaction("Ping");
    const resultB = clientB.evaluateTransaction("Ping");

    // Then the other builder's own valid configuration still initializes and succeeds
    await expect(resultA).rejects.toThrow("route-a down");
    await expect(resultB).resolves.toBeDefined();
  });

  it("recovers on a later call after the same client's initialization fails", async () => {
    // Given the first discovery attempt fails, then the gateway recovers
    const url = "https://recover-same-client.example";
    jest
      .spyOn(axios, "post")
      .mockRejectedValueOnce(new Error("gateway down"))
      .mockResolvedValue({
        data: { Status: 1, Data: { methods: [{ methodName: "Ping", isWrite: false }] } }
      });

    const builder = new RestApiClientBuilder(url, "Org1", credentials, restConfig);
    const client = builder.forContract(contract);

    await expect(client.evaluateTransaction("Ping")).rejects.toThrow("gateway down");
    expect(globalRestApiConfig.getStatus(url)).toBe(RestApiStatus.NONE);

    // When the same client instance is used again
    const result = await client.evaluateTransaction("Ping");

    // Then it rebuilds readiness and succeeds
    expect(GalaChainResponse.isSuccess(result)).toBe(true);
    expect(globalRestApiConfig.getStatus(url)).toBe(RestApiStatus.INITIALIZED);
  });

  it("keeps clients working when the caller changes its credential or config objects later", async () => {
    // Given a client created from caller-owned credential and config objects
    const url = "https://mutated-inputs.example";
    jest.spyOn(axios, "post").mockResolvedValue({
      data: { Status: 1, Data: { methods: [{ methodName: "Ping", isWrite: false }] } }
    });
    const ownCredentials = { ...credentials };
    const ownConfig = structuredClone(restConfig);
    const builder = new RestApiClientBuilder(url, "Org1", ownCredentials, ownConfig);
    const client = builder.forContract(contract);

    // When the caller changes those objects before readiness completes
    ownCredentials.adminSecret = "rotated-secret";
    ownConfig.channels = [];

    // Then discovery publishes under the client's scope and the call succeeds
    const result = await client.evaluateTransaction("Ping");
    expect(GalaChainResponse.isSuccess(result)).toBe(true);
    expect(builder.credentials.adminSecret).toBe(credentials.adminSecret);
  });

  it("rediscovers contract metadata for a published scope after an explicit refresh", async () => {
    // Given a builder whose contract metadata has already been published
    const url = "https://refresh-scope.example";
    jest
      .spyOn(axios, "post")
      .mockResolvedValueOnce({
        data: { Status: 1, Data: { methods: [{ methodName: "Ping", isWrite: false }] } }
      })
      .mockResolvedValue({
        data: { Status: 1, Data: { methods: [{ methodName: "Ping", isWrite: true }] } }
      });

    const builder = new RestApiClientBuilder(url, "Org1", credentials, restConfig);
    await builder.forContract(contract).evaluateTransaction("Ping");
    await expect(builder.forContract(contract).submitTransaction("Ping")).rejects.toThrow(/read-only/);

    // When the gateway's metadata changes and the builder scope is refreshed
    await builder.refreshContractApis();

    // Then a new client for the same scope resolves methods against the refreshed metadata
    const refreshed = builder.forContract(contract);
    await expect(refreshed.submitTransaction("Ping")).resolves.toBeDefined();
    await expect(refreshed.evaluateTransaction("Ping")).rejects.toThrow(/not read-only/);
  });

  it("keeps serving the published metadata when a refresh fails", async () => {
    // Given a builder whose contract metadata has already been published
    const url = "https://refresh-failure.example";
    let discoveries = 0;
    jest.spyOn(axios, "post").mockImplementation(async (path: string) => {
      if (path.endsWith("/GetContractAPI")) {
        discoveries += 1;
        if (discoveries > 1) {
          throw new Error("gateway down");
        }
        return { data: { Status: 1, Data: { methods: [{ methodName: "Ping", isWrite: false }] } } };
      }
      return { data: { Status: 1, Data: "pong" } };
    });
    const builder = new RestApiClientBuilder(url, "Org1", credentials, restConfig);
    await builder.forContract(contract).evaluateTransaction("Ping");

    // When
    await expect(builder.refreshContractApis()).rejects.toThrow("gateway down");

    // Then
    await expect(builder.forContract(contract).evaluateTransaction("Ping")).resolves.toBeDefined();
  });

  it("rejects malformed discovery metadata instead of publishing it", async () => {
    // Given discovery returns a method descriptor without an explicit isWrite flag
    const url = "https://malformed-metadata.example";
    jest.spyOn(axios, "post").mockResolvedValue({
      data: { Status: 1, Data: { methods: [{ methodName: "Ping" }] } }
    });

    const builder = new RestApiClientBuilder(url, "Org1", credentials, restConfig);

    // When a client is used against that endpoint
    await expect(builder.forContract(contract).evaluateTransaction("Ping")).rejects.toThrow(
      /Invalid ContractAPI/
    );

    // Then the builder scope is not marked as successfully published
    expect(globalRestApiConfig.getStatus(url)).toBe(RestApiStatus.NONE);
  });

  it("coalesces concurrent discovery for the same builder scope once the REST URL is already initialized", async () => {
    // Given a REST URL already initialized through one builder scope
    const url = "https://coalesce-scope.example";
    let discoveryCalls = 0;
    jest.spyOn(axios, "post").mockImplementation((requestUrl: unknown) => {
      if (String(requestUrl).includes("GetContractAPI")) {
        discoveryCalls++;
      }
      return Promise.resolve({
        data: { Status: 1, Data: { methods: [{ methodName: "Ping", isWrite: false }] } }
      });
    });

    const firstBuilder = new RestApiClientBuilder(url, "Org1", credentials, restConfig);
    await firstBuilder.forContract(contract).evaluateTransaction("Ping");
    expect(globalRestApiConfig.getStatus(url)).toBe(RestApiStatus.INITIALIZED);
    discoveryCalls = 0;

    // When two clients for a different, unpublished scope at that same URL start concurrently
    const otherCredentials = { adminKey: "admin", adminSecret: "other-scope" };
    const secondBuilder = new RestApiClientBuilder(url, "Org1", otherCredentials, restConfig);
    const clientA = secondBuilder.forContract(contract);
    const clientB = secondBuilder.forContract(contract);
    await Promise.all([clientA.evaluateTransaction("Ping"), clientB.evaluateTransaction("Ping")]);

    // Then discovery for that scope runs only once instead of once per concurrent caller
    expect(discoveryCalls).toBe(1);
  });

  it("treats a zero timeout as no timeout while waiting for readiness", async () => {
    // Given discovery that answers only after a short delay
    const url = "https://zero-timeout.example";
    jest.spyOn(axios, "post").mockImplementation(async (path: string) => {
      if (path.endsWith("/GetContractAPI")) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return { data: { Status: 1, Data: { methods: [{ methodName: "Ping", isWrite: false }] } } };
      }
      return { data: { Status: 1, Data: "pong" } };
    });
    const client = new RestApiClientBuilder(url, "Org1", credentials, restConfig).forContract(contract);

    // When
    const result = client.evaluateTransaction("Ping", undefined, undefined, { timeoutMs: 0 });

    // Then
    await expect(result).resolves.toBeDefined();
  });

  it("rejects an invalid timeout before waiting for readiness", async () => {
    // Given
    const client = new RestApiClientBuilder(
      "https://invalid-timeout.example",
      "Org1",
      credentials,
      restConfig
    ).forContract(contract);

    // When & Then
    await expect(
      client.evaluateTransaction("Ping", undefined, undefined, { timeoutMs: Number.NaN })
    ).rejects.toThrow("Invalid timeoutMs");
  });

  it("aborts discovery when an initialization waiter times out", async () => {
    jest.useFakeTimers();
    const url = "https://slow-init.example";
    let discoverySignal: AbortSignal | undefined;
    jest.spyOn(axios, "post").mockImplementation((_url, _body, config) => {
      discoverySignal = config?.signal as AbortSignal | undefined;
      return new Promise((_resolve, reject) => {
        discoverySignal?.addEventListener("abort", () => reject(new Error("discovery aborted")));
      });
    });

    const builder = new RestApiClientBuilder(url, "Org1", credentials, restConfig);
    const client = builder.forContract(contract);
    const pending = client.evaluateTransaction("Ping");
    const assertion = expect(pending).rejects.toThrow(
      `Rest API at ${url}/ did not finish initializing within 10000 ms`
    );

    await jest.advanceTimersByTimeAsync(10_000);
    await assertion;
    expect(discoverySignal?.aborted).toBe(true);
    await Promise.resolve();
    expect(globalRestApiConfig.getStatus(url)).toBe(RestApiStatus.NONE);
  });

  it("rejects a caller's own timeout without waiting for shared readiness, and keeps that readiness running for other callers", async () => {
    // Given client readiness is still being discovered when the caller's deadline is short
    jest.useFakeTimers();
    const url = "https://short-deadline.example";
    jest.spyOn(axios, "post").mockImplementation(
      () =>
        new Promise((resolve) => {
          setTimeout(
            () =>
              resolve({
                data: { Status: 1, Data: { methods: [{ methodName: "Ping", isWrite: false }] } }
              }),
            50
          );
        })
    );

    const builder = new RestApiClientBuilder(url, "Org1", credentials, restConfig);
    const client = builder.forContract(contract);

    // When a call is made with a timeout shorter than the readiness delay
    const timedOut = client.evaluateTransaction("Ping", undefined, undefined, { timeoutMs: 5 });
    const assertion = expect(timedOut).rejects.toThrow("Request timed out after 5 ms");
    await jest.advanceTimersByTimeAsync(5);
    await assertion;

    // Then that caller's deadline does not cancel the shared readiness
    expect(globalRestApiConfig.getStatus(url)).toBe(RestApiStatus.PENDING);

    // When another caller keeps waiting without a short deadline
    const ready = client.evaluateTransaction("Ping");
    await jest.advanceTimersByTimeAsync(100);

    // Then it still resolves against the readiness that kept running in the background
    await expect(ready).resolves.toBeDefined();
    expect(globalRestApiConfig.getStatus(url)).toBe(RestApiStatus.INITIALIZED);
  });
});

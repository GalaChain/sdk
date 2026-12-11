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

import {
  GlobalRestApiConfig,
  globalRestApiConfig,
  requireSecureRestApiUrl,
  validateContractApi
} from "./GlobalRestApiConfig";
import { RestApiClientBuilder, builderScopeKey } from "./RestApiClientBuilder";

const contract = { channel: "product", chaincode: "assets", contract: "GalaChainToken" };

describe("REST cache scope", () => {
  let post: jest.SpyInstance;

  beforeEach(() => {
    post = jest.spyOn(axios, "post").mockResolvedValue({ data: { token: "enrolled" } });
  });

  afterEach(() => {
    post.mockRestore();
  });

  it("keeps contract metadata per endpoint", () => {
    const first = "http://one.example";
    const second = "http://two.example";

    globalRestApiConfig.setContractApi(first, {
      channelName: contract.channel,
      chaincodeName: contract.chaincode,
      contractName: contract.contract,
      contractPath: "product/assets",
      api: { methods: [] }
    });
    globalRestApiConfig.setContractApi(`${second}/`, {
      channelName: contract.channel,
      chaincodeName: contract.chaincode,
      contractName: contract.contract,
      contractPath: "other/assets",
      api: { methods: [{ methodName: "Other", isWrite: false }] }
    });

    expect(globalRestApiConfig.getContractApi(first, contract).contractPath).toBe("product/assets");
    expect(globalRestApiConfig.getContractApi(second, contract).contractPath).toBe("other/assets");
  });

  it("loads a later builder's identity and contracts on an initialized endpoint", async () => {
    const url = "https://later-builder.example";
    const firstCredentials = { adminKey: "admin", adminSecret: "one" };
    const secondCredentials = { adminKey: "admin", adminSecret: "two" };
    const channel = {
      channelName: "product",
      pathFragment: "product",
      contracts: [{ chaincodeName: "assets", contractName: "GalaChainToken", pathFragment: "token" }]
    };
    const extra = { channel: "product", chaincode: "assets", contract: "ExtraContract" };
    post.mockResolvedValue({
      data: { Status: 1, Data: { methods: [{ methodName: "Ping", isWrite: false }] } }
    });

    const first = new RestApiClientBuilder(url, "Org1", firstCredentials, { channels: [channel] });
    const second = new RestApiClientBuilder(url, "Org1", secondCredentials, {
      channels: [
        {
          ...channel,
          contracts: [
            ...channel.contracts,
            { chaincodeName: "assets", contractName: "ExtraContract", pathFragment: "extra" }
          ]
        }
      ]
    });

    await first.forContract(contract).disconnect();
    const extraClient = second.forContract(extra);
    await extraClient.disconnect();

    const urls = post.mock.calls.map((call) => String(call[0]));
    expect(urls.some((called) => called.includes("/user/enroll"))).toBe(false);

    post.mockClear();
    await extraClient.evaluateTransaction("Ping");
    const called = post.mock.calls.map((call) => String(call[0]));
    expect(called).toContain(`${url}/product/extra/Ping`);
  });

  it("keeps each builder's route when another scope publishes the same contract", async () => {
    // Given two builders at one endpoint resolving the same contract via different routes
    const url = "https://shared-endpoint.example";
    const credsA = { adminKey: "admin", adminSecret: "a" };
    const credsB = { adminKey: "admin", adminSecret: "b" };
    const channelFor = (fragment: string) => ({
      channelName: "product",
      pathFragment: fragment,
      contracts: [{ chaincodeName: "assets", contractName: "GalaChainToken", pathFragment: "tokens" }]
    });
    post.mockResolvedValue({
      data: { Status: 1, Data: { methods: [{ methodName: "Ping", isWrite: false }] } }
    });

    const builderA = new RestApiClientBuilder(url, "Org1", credsA, { channels: [channelFor("route-a")] });
    const builderB = new RestApiClientBuilder(url, "Org1", credsB, { channels: [channelFor("route-b")] });

    const clientA = builderA.forContract(contract);
    await clientA.disconnect();

    // When another builder publishes the same contract under a different route
    await builderB.forContract(contract).disconnect();

    // Then the first builder's client still targets its own route
    post.mockClear();
    await clientA.evaluateTransaction("Ping");
    const called = post.mock.calls.map((call) => String(call[0]));
    expect(called).toContain(`${url}/route-a/tokens/Ping`);
    expect(called.some((requested) => requested.includes("route-b"))).toBe(false);
  });
});

describe("builder scope refresh", () => {
  const url = "https://scope-generation.example";
  const apiWith = (isWrite: boolean) => ({
    channelName: contract.channel,
    chaincodeName: contract.chaincode,
    contractName: contract.contract,
    contractPath: "product/assets",
    api: { methods: [{ methodName: "Ping", isWrite }] }
  });

  it("keeps a refresh's metadata when an earlier discovery finishes after it", async () => {
    // Given an initial discovery that is still running
    const config = new GlobalRestApiConfig();
    const scope = "scope-a";
    let finishInitial: (apis: ReturnType<typeof apiWith>[]) => void = () => undefined;
    const initial = config.publishBuilderScopeApis(
      url,
      scope,
      () => new Promise((resolve) => (finishInitial = resolve))
    );

    // When a refresh publishes first and the earlier discovery finishes afterwards
    await config.refreshBuilderScopeApis(url, scope, async () => [apiWith(true)]);
    finishInitial([apiWith(false)]);
    await initial;

    // Then
    expect(config.getContractApi(url, contract, scope).api.methods[0].isWrite).toBe(true);
  });

  it("keeps the previous metadata usable when a refresh fails", async () => {
    // Given
    const config = new GlobalRestApiConfig();
    const scope = "scope-b";
    await config.publishBuilderScopeApis(url, scope, async () => [apiWith(false)]);

    // When
    const refresh = config.refreshBuilderScopeApis(url, scope, async () => {
      throw new Error("discovery failed");
    });

    // Then
    await expect(refresh).rejects.toThrow("discovery failed");
    expect(config.getContractApi(url, contract, scope).api.methods[0].isWrite).toBe(false);
    expect(config.hasPublishedBuilderScope(scope)).toBe(true);
  });
});

describe("getContractApi", () => {
  it("throws when contract metadata is missing", () => {
    const params = { channel: "missing", chaincode: "assets", contract: "Unknown" };

    expect(() => globalRestApiConfig.getContractApi("http://missing.example", params)).toThrow(
      "Cannot find contract API for channel missing, chaincode assets and contract Unknown at http://missing.example/"
    );
  });

  it("does not echo the builder scope or URL user info when metadata is missing", () => {
    // Given
    const params = { channel: "missing", chaincode: "assets", contract: "Unknown" };

    // When
    const lookup = () =>
      globalRestApiConfig.getContractApi("https://user:url-secret@missing.example", params, "scope-secret");

    // Then
    expect(lookup).toThrow("at https://missing.example/");
    expect(lookup).not.toThrow(/scope-secret|url-secret|user:/);
  });
});

describe("builderScopeKey", () => {
  it("separates builders by credentials without containing them", () => {
    // Given
    const config = { channels: [] };
    const first = { adminKey: "admin-key-secret", adminSecret: "first-pass-secret" };
    const second = { adminKey: "admin-key-secret", adminSecret: "second-pass-secret" };

    // When
    const firstScope = builderScopeKey("https://u:url-secret@host.example", "Org", first, config);
    const sameScope = builderScopeKey("https://u:url-secret@host.example", "Org", { ...first }, config);
    const secondScope = builderScopeKey("https://u:url-secret@host.example", "Org", second, config);

    // Then
    expect(sameScope).toBe(firstScope);
    expect(secondScope).not.toBe(firstScope);
    expect(firstScope).not.toMatch(/admin-key-secret|first-pass-secret|url-secret/);
  });
});

describe("validateContractApi", () => {
  it("accepts a well-formed methods array", () => {
    // Given a response with uniquely named, explicitly flagged methods
    const data = {
      methods: [
        { methodName: "Ping", isWrite: false },
        { methodName: "Save", isWrite: true }
      ]
    };

    // When & Then it is returned as-is
    expect(validateContractApi(data, "product/assets")).toBe(data);
  });

  it("rejects a response whose methods field is missing or not an array", () => {
    // Given & When & Then
    expect(() => validateContractApi({}, "product/assets")).toThrow(/methods must be an array/);
    expect(() => validateContractApi({ methods: "Ping" }, "product/assets")).toThrow(
      /methods must be an array/
    );
    expect(() => validateContractApi(null, "product/assets")).toThrow(/methods must be an array/);
  });

  it("rejects a method descriptor missing a non-empty methodName", () => {
    // Given & When & Then
    expect(() => validateContractApi({ methods: [{ isWrite: false }] }, "product/assets")).toThrow(
      /non-empty methodName/
    );
    expect(() =>
      validateContractApi({ methods: [{ methodName: "", isWrite: false }] }, "product/assets")
    ).toThrow(/non-empty methodName/);
  });

  it("rejects a method descriptor without an explicit boolean isWrite flag", () => {
    // Given & When & Then
    expect(() =>
      validateContractApi({ methods: [{ methodName: "Ping", isWrite: "false" }] }, "product/assets")
    ).toThrow(/boolean isWrite/);
    expect(() => validateContractApi({ methods: [{ methodName: "Ping" }] }, "product/assets")).toThrow(
      /boolean isWrite/
    );
  });

  it("rejects duplicate method names", () => {
    // Given two descriptors sharing one method name
    const data = {
      methods: [
        { methodName: "Ping", isWrite: false },
        { methodName: "Ping", isWrite: true }
      ]
    };

    // When & Then
    expect(() => validateContractApi(data, "product/assets")).toThrow(/duplicate method name Ping/);
  });

  it("rejects a methodName that is not a single path segment", () => {
    // Given a methodName carrying route-changing characters
    const data = { methods: [{ methodName: "Ping/../other", isWrite: false }] };

    // When & Then
    expect(() => validateContractApi(data, "product/assets")).toThrow(/single path segment/);
  });

  it("rejects an apiMethodName that is not a single path segment", () => {
    // Given an apiMethodName carrying a query string
    const data = { methods: [{ methodName: "Ping", apiMethodName: "Ping?x=1", isWrite: false }] };

    // When & Then
    expect(() => validateContractApi(data, "product/assets")).toThrow(/single path segment/);
  });
});

describe("requireSecureRestApiUrl", () => {
  it("allows https and local http", () => {
    expect(() => requireSecureRestApiUrl("https://remote.example")).not.toThrow();
    expect(() => requireSecureRestApiUrl("http://localhost:3010")).not.toThrow();
    expect(() => requireSecureRestApiUrl("http://127.0.0.1:3010")).not.toThrow();
    expect(() => requireSecureRestApiUrl("http://[::1]:3010")).not.toThrow();
  });

  it("rejects a remote http URL", () => {
    expect(() => requireSecureRestApiUrl("http://remote.example")).toThrow(/https/);
  });

  it("rejects a base URL carrying a query string or fragment", () => {
    // Given a base URL whose query/fragment would otherwise be appended to as route text
    // When & Then
    expect(() => requireSecureRestApiUrl("https://host.example/api?tenant=1")).toThrow(
      /query string or fragment/
    );
    expect(() => requireSecureRestApiUrl("https://host.example/api#tenant")).toThrow(
      /query string or fragment/
    );
  });

  it("does not echo credentials from a rejected URL", () => {
    // Given
    const unparseable = "https://user:url-secret@[bad-host";
    const withQuery = "https://user:url-secret@host.example/api?token=query-secret";

    // When & Then
    expect(() => requireSecureRestApiUrl(unparseable)).toThrow("Invalid REST API URL");
    expect(() => requireSecureRestApiUrl(unparseable)).not.toThrow(/url-secret/);
    expect(() => requireSecureRestApiUrl(withQuery)).toThrow(
      "REST API URL must not include a query string or fragment: https://host.example/api"
    );
    expect(() => requireSecureRestApiUrl(withQuery)).not.toThrow(/url-secret|query-secret/);
  });
});

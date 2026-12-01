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
import axios, { AxiosError } from "axios";

import { RestApiClient } from "./RestApiClient";
import { catchAxiosError } from "./catchAxiosError";
import { DEFAULT_MAX_RESPONSE_BYTES, DEFAULT_REQUEST_TIMEOUT_MS, withRequestTimeout } from "./requestTimeout";

describe("REST request timeout", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("bounds a contract call", async () => {
    const post = jest.spyOn(axios, "post").mockResolvedValue({ data: { Status: 1 } });
    const client = new RestApiClient(
      Promise.resolve({} as never),
      "https://rest.example",
      { channel: "product", chaincode: "basic", contract: "GalaChainToken" },
      "Org1"
    );

    await client.post("http://rest.example/product/GalaChainToken/Ping");

    expect(post).toHaveBeenCalledWith(
      "http://rest.example/product/GalaChainToken/Ping",
      {},
      expect.objectContaining({
        timeout: DEFAULT_REQUEST_TIMEOUT_MS,
        maxContentLength: DEFAULT_MAX_RESPONSE_BYTES,
        maxBodyLength: DEFAULT_MAX_RESPONSE_BYTES
      })
    );
  });

  it("uses caller timeout for a contract call", async () => {
    const post = jest.spyOn(axios, "post").mockResolvedValue({ data: { Status: 1 } });
    const client = new RestApiClient(
      Promise.resolve({} as never),
      "https://rest.example",
      { channel: "product", chaincode: "basic", contract: "GalaChainToken" },
      "Org1"
    );
    const controller = new AbortController();

    await client.post("http://rest.example/product/GalaChainToken/Ping", undefined, undefined, {
      signal: controller.signal,
      timeoutMs: 1234
    });

    expect(post).toHaveBeenCalledWith(
      "http://rest.example/product/GalaChainToken/Ping",
      {},
      expect.objectContaining({ timeout: 1234 })
    );
  });

  it("propagates a caller's abort signal through the request deadline", async () => {
    // Given a transport call that only settles when its forwarded signal aborts
    jest.spyOn(axios, "post").mockImplementation(
      (_url, _body, config) =>
        new Promise((_resolve, reject) => {
          config?.signal?.addEventListener?.("abort", () => reject(new Error("aborted")));
        })
    );
    const client = new RestApiClient(
      Promise.resolve({} as never),
      "https://rest.example",
      { channel: "product", chaincode: "basic", contract: "GalaChainToken" },
      "Org1"
    );
    const controller = new AbortController();

    // When
    const pending = client.post("http://rest.example/product/GalaChainToken/Ping", undefined, undefined, {
      signal: controller.signal,
      timeoutMs: 1234
    });
    controller.abort();

    // Then
    await expect(pending).rejects.toThrow("aborted");
  });

  it("disables the timeout when the caller timeout is 0", async () => {
    // Given
    const post = jest.spyOn(axios, "post").mockResolvedValue({ data: { Status: 1 } });
    const client = new RestApiClient(
      Promise.resolve({} as never),
      "https://rest.example",
      { channel: "product", chaincode: "basic", contract: "GalaChainToken" },
      "Org1"
    );

    // When
    await client.post("http://rest.example/product/GalaChainToken/Ping", undefined, undefined, {
      timeoutMs: 0
    });

    // Then
    expect(post).toHaveBeenCalledWith(
      "http://rest.example/product/GalaChainToken/Ping",
      {},
      expect.objectContaining({ timeout: 0 })
    );
  });

  it("rejects a caller timeout that is not a finite, non-negative number", async () => {
    // Given
    const post = jest.spyOn(axios, "post").mockResolvedValue({ data: { Status: 1 } });
    const client = new RestApiClient(
      Promise.resolve({} as never),
      "https://rest.example",
      { channel: "product", chaincode: "basic", contract: "GalaChainToken" },
      "Org1"
    );

    // When & Then
    await expect(
      client.post("http://rest.example/product/GalaChainToken/Ping", undefined, undefined, {
        timeoutMs: Number.NaN
      })
    ).rejects.toThrow("Invalid timeoutMs");
    expect(post).not.toHaveBeenCalled();
  });

  it("bounds contract discovery", async () => {
    const post = jest.spyOn(axios, "post").mockResolvedValue({
      data: { Status: 1, Data: { methods: [] } }
    });

    await RestApiClient.getContractApis({ adminKey: "key", adminSecret: "secret" }, "https://rest.example", {
      channels: [
        {
          channelName: "product",
          pathFragment: "product",
          contracts: [
            {
              chaincodeName: "basic",
              contractName: "GalaChainToken",
              pathFragment: "GalaChainToken"
            }
          ]
        }
      ]
    });

    expect(post).toHaveBeenCalledWith(
      "https://rest.example/product/GalaChainToken/GetContractAPI",
      undefined,
      expect.objectContaining({ timeout: DEFAULT_REQUEST_TIMEOUT_MS })
    );
  });

  it("rejects a timed out request instead of treating it as a chain response", () => {
    const error = new AxiosError<{ error?: { Status?: number } }>(
      "timeout of 30000ms exceeded",
      "ECONNABORTED"
    );

    expect(() => catchAxiosError(error)).toThrow(error);
  });
});

describe("withRequestTimeout deadline", () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it("aborts on its own once the timeout elapses, independent of any other activity", () => {
    // Given
    jest.useFakeTimers();
    const { config } = withRequestTimeout(undefined, { timeoutMs: 1_000 });

    // When
    jest.advanceTimersByTime(999);

    // Then
    expect(config.signal.aborted).toBe(false);

    // When
    jest.advanceTimersByTime(1);

    // Then
    expect(config.signal.aborted).toBe(true);
  });

  it("schedules no deadline when the timeout is 0", () => {
    // Given
    jest.useFakeTimers();
    const { config } = withRequestTimeout(undefined, { timeoutMs: 0 });

    // When
    jest.advanceTimersByTime(DEFAULT_REQUEST_TIMEOUT_MS * 2);

    // Then
    expect(config.timeout).toBe(0);
    expect(config.signal.aborted).toBe(false);
  });

  it("forwards a caller's abort to the deadline signal", () => {
    // Given
    const controller = new AbortController();
    const { config, release } = withRequestTimeout(undefined, {
      signal: controller.signal,
      timeoutMs: 60_000
    });

    // When
    controller.abort(new Error("caller cancelled"));

    // Then
    expect(config.signal.aborted).toBe(true);
    release();
  });

  it("stops the deadline timer once released", () => {
    // Given
    jest.useFakeTimers();
    const { config, release } = withRequestTimeout(undefined, { timeoutMs: 1_000 });

    // When
    release();
    jest.advanceTimersByTime(2_000);

    // Then
    expect(config.signal.aborted).toBe(false);
  });
});

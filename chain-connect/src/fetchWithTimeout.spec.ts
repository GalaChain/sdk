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
import { TextDecoder as NodeTextDecoder } from "util";

import { GalaChainProvider } from "./GalaChainClient";
import { DEFAULT_MAX_RESPONSE_BYTES, DEFAULT_REQUEST_TIMEOUT_MS, fetchWithTimeout } from "./fetchWithTimeout";

class TestProvider extends GalaChainProvider {
  public async sign<T extends object>(): Promise<T & { signature: string }> {
    throw new Error("unused");
  }
}

describe("fetchWithTimeout", () => {
  const originalFetch = global.fetch;

  beforeAll(() => {
    // jsdom does not provide TextDecoder, which browsers and Node do.
    Object.assign(global, { TextDecoder: global.TextDecoder ?? NodeTextDecoder });
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.useRealTimers();
  });

  it("stops a request that does not answer within the default timeout", async () => {
    jest.useFakeTimers();
    let signal: AbortSignal | undefined;
    global.fetch = jest.fn((_url: string, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("The operation was aborted", "AbortError"));
        });
      });
    }) as typeof fetch;

    const pending = fetchWithTimeout("https://example.test/submit", { method: "POST" });
    const assertion = expect(pending).rejects.toThrow(
      `Request timed out after ${DEFAULT_REQUEST_TIMEOUT_MS}ms`
    );

    await jest.advanceTimersByTimeAsync(DEFAULT_REQUEST_TIMEOUT_MS - 1);
    expect(signal?.aborted).toBe(false);

    await jest.advanceTimersByTimeAsync(1);
    await assertion;
  });

  it("uses the provider timeout for a submit", async () => {
    jest.useFakeTimers();
    global.fetch = jest.fn((_url: string, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("The operation was aborted", "AbortError"));
        });
      });
    }) as typeof fetch;

    const client = new TestProvider({ timeoutMs: 5_000 });
    const pending = client.submit({
      url: "https://example.test",
      method: "Ping",
      payload: {},
      sign: false
    });
    const assertion = expect(pending).rejects.toThrow("Request timed out after 5000ms");

    await jest.advanceTimersByTimeAsync(5_000);
    await assertion;
  });

  it("times out when the body stalls after the headers arrive", async () => {
    // Given
    jest.useFakeTimers();
    global.fetch = jest.fn(() =>
      Promise.resolve({
        ok: true,
        headers: { get: () => null },
        text: () => new Promise<string>(() => undefined)
      } as unknown as Response)
    ) as typeof fetch;
    const client = new TestProvider({ timeoutMs: 5_000 });

    // When
    const pending = client.submit({ url: "https://example.test", method: "Ping", payload: {}, sign: false });
    const assertion = expect(pending).rejects.toThrow("Request timed out after 5000ms");
    await jest.advanceTimersByTimeAsync(5_000);

    // Then
    await assertion;
  });

  it("keeps the transaction id from the headers when the body stalls after they arrive", async () => {
    // Given
    jest.useFakeTimers();
    global.fetch = jest.fn(() =>
      Promise.resolve({
        ok: true,
        headers: { get: (key: string) => (key === "x-transaction-id" ? "abc123" : null) },
        text: () => new Promise<string>(() => undefined)
      } as unknown as Response)
    ) as typeof fetch;
    const client = new TestProvider({ timeoutMs: 5_000 });

    // When
    const pending = client.submit({ url: "https://example.test", method: "Ping", payload: {}, sign: false });
    const assertion = expect(pending).rejects.toMatchObject({ Hash: "abc123" });
    await jest.advanceTimersByTimeAsync(5_000);

    // Then
    await assertion;
  });

  it.each([
    ["the body exceeds the limit", () => Promise.resolve("x".repeat(2_000))],
    ["reading the body fails", () => Promise.reject(new Error("network error"))]
  ])("keeps the transaction id from the headers when %s", async (_case, text) => {
    // Given
    global.fetch = jest.fn(() =>
      Promise.resolve({
        ok: true,
        headers: { get: (key: string) => (key === "x-transaction-id" ? "abc123" : null) },
        text
      } as unknown as Response)
    ) as typeof fetch;
    const client = new TestProvider({ maxResponseBytes: 1_000 });

    // When
    const pending = client.submit({ url: "https://example.test", method: "Ping", payload: {}, sign: false });

    // Then
    await expect(pending).rejects.toMatchObject({ Hash: "abc123" });
  });

  it("does not attach a transaction id when the timeout happens before any response arrives", async () => {
    // Given
    jest.useFakeTimers();
    global.fetch = jest.fn(() => new Promise<Response>(() => undefined)) as typeof fetch;
    const client = new TestProvider({ timeoutMs: 5_000 });

    // When
    const pending = client.submit({ url: "https://example.test", method: "Ping", payload: {}, sign: false });
    const assertion = expect(pending).rejects.not.toHaveProperty("Hash");
    await jest.advanceTimersByTimeAsync(5_000);

    // Then
    await assertion;
  });

  it("times out when a streamed body stops sending", async () => {
    // Given
    jest.useFakeTimers();
    const stalled = {
      getReader: () => ({
        read: () => new Promise(() => undefined),
        cancel: () => Promise.resolve()
      })
    };
    global.fetch = jest.fn(() =>
      Promise.resolve({ ok: true, headers: { get: () => null }, body: stalled } as unknown as Response)
    ) as typeof fetch;

    // When
    const pending = fetchWithTimeout("https://example.test", { method: "POST" }, { timeoutMs: 1_000 });
    const assertion = expect(pending).rejects.toThrow("Request timed out after 1000ms");
    await jest.advanceTimersByTimeAsync(1_000);

    // Then
    await assertion;
  });

  it("rejects a body larger than the limit", async () => {
    // Given
    const chunks = [new Uint8Array(600), new Uint8Array(600)];
    const cancel = jest.fn(() => Promise.resolve());
    const streamed = {
      getReader: () => ({
        read: () => Promise.resolve(chunks.length ? { done: false, value: chunks.shift() } : { done: true }),
        cancel
      })
    };
    global.fetch = jest.fn(() =>
      Promise.resolve({ ok: true, headers: { get: () => null }, body: streamed } as unknown as Response)
    ) as typeof fetch;

    // When
    const pending = fetchWithTimeout("https://example.test", { method: "POST" }, { maxResponseBytes: 1_000 });

    // Then
    await expect(pending).rejects.toThrow("Response exceeds 1000 bytes");
    expect(cancel).toHaveBeenCalled();
  });

  it("cancels the response body when a streamed body exceeds the limit even if cancellation never settles", async () => {
    // Given
    const chunks = [new Uint8Array(600), new Uint8Array(600)];
    const streamed = {
      getReader: () => ({
        read: () => Promise.resolve(chunks.length ? { done: false, value: chunks.shift() } : { done: true }),
        cancel: () => new Promise(() => undefined)
      })
    };
    global.fetch = jest.fn(() =>
      Promise.resolve({ ok: true, headers: { get: () => null }, body: streamed } as unknown as Response)
    ) as typeof fetch;

    // When
    const pending = fetchWithTimeout("https://example.test", { method: "POST" }, { maxResponseBytes: 1_000 });

    // Then
    await expect(pending).rejects.toThrow("Response exceeds 1000 bytes");
  });

  it("cancels the response body when the declared content-length exceeds the limit", async () => {
    // Given
    const cancel = jest.fn(() => Promise.resolve());
    global.fetch = jest.fn(() =>
      Promise.resolve({
        ok: true,
        headers: {
          get: (key: string) => (key === "content-length" ? `${DEFAULT_MAX_RESPONSE_BYTES + 1}` : null)
        },
        body: { cancel }
      } as unknown as Response)
    ) as typeof fetch;

    // When
    const pending = fetchWithTimeout("https://example.test", { method: "POST" });

    // Then
    await expect(pending).rejects.toThrow(`Response exceeds ${DEFAULT_MAX_RESPONSE_BYTES} bytes`);
    expect(cancel).toHaveBeenCalled();
  });

  it("aborts the request controller when the response body is rejected for size", async () => {
    // Given
    let fetchSignal: AbortSignal | undefined;
    global.fetch = jest.fn((_url: string, init?: RequestInit) => {
      fetchSignal = init?.signal ?? undefined;
      return Promise.resolve({
        ok: true,
        headers: {
          get: (key: string) => (key === "content-length" ? `${DEFAULT_MAX_RESPONSE_BYTES + 1}` : null)
        },
        body: { cancel: () => Promise.resolve() }
      } as unknown as Response);
    }) as typeof fetch;

    // When
    const pending = fetchWithTimeout("https://example.test", { method: "POST" });

    // Then
    await expect(pending).rejects.toThrow(`Response exceeds ${DEFAULT_MAX_RESPONSE_BYTES} bytes`);
    expect(fetchSignal?.aborted).toBe(true);
  });

  it("rejects maxResponseBytes that is not a positive finite number", async () => {
    // Given
    const fetchMock = jest.fn();
    global.fetch = fetchMock as typeof fetch;

    // When & Then
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, 0, -1]) {
      await expect(
        fetchWithTimeout("https://example.test", { method: "POST" }, { maxResponseBytes: value })
      ).rejects.toThrow("Invalid maxResponseBytes");
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a timeout that is not a finite, non-negative number", async () => {
    // Given
    const fetchMock = jest.fn();
    global.fetch = fetchMock as typeof fetch;

    // When & Then
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, -1]) {
      await expect(
        fetchWithTimeout("https://example.test", { method: "POST" }, { timeoutMs: value })
      ).rejects.toThrow("Invalid timeoutMs");
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not time out when timeoutMs is 0", async () => {
    // Given
    jest.useFakeTimers();
    global.fetch = jest.fn(() => new Promise<Response>(() => undefined)) as typeof fetch;

    // When
    let settled = false;
    fetchWithTimeout("https://example.test", { method: "POST" }, { timeoutMs: 0 }).then(
      () => (settled = true),
      () => (settled = true)
    );
    await jest.advanceTimersByTimeAsync(DEFAULT_REQUEST_TIMEOUT_MS * 2);

    // Then
    expect(settled).toBe(false);
  });

  it("rejects a declared content-length above the default limit", async () => {
    // Given
    const text = jest.fn();
    global.fetch = jest.fn(() =>
      Promise.resolve({
        ok: true,
        headers: {
          get: (key: string) => (key === "content-length" ? `${DEFAULT_MAX_RESPONSE_BYTES + 1}` : null)
        },
        text
      } as unknown as Response)
    ) as typeof fetch;

    // When
    const pending = fetchWithTimeout("https://example.test", { method: "POST" });

    // Then
    await expect(pending).rejects.toThrow(`Response exceeds ${DEFAULT_MAX_RESPONSE_BYTES} bytes`);
    expect(text).not.toHaveBeenCalled();
  });

  it("returns the body text read within the deadline", async () => {
    // Given
    global.fetch = jest.fn(() =>
      Promise.resolve({
        ok: true,
        headers: { get: () => null },
        text: () => Promise.resolve('{"a":1}')
      } as unknown as Response)
    ) as typeof fetch;

    // When
    const { body } = await fetchWithTimeout("https://example.test", { method: "POST" });

    // Then
    expect(body).toBe('{"a":1}');
  });

  it("cancels the request when the caller signal aborts", async () => {
    // Given
    let fetchSignal: AbortSignal | undefined;
    global.fetch = jest.fn((_url: string, init?: RequestInit) => {
      fetchSignal = init?.signal ?? undefined;
      return new Promise<Response>(() => undefined);
    }) as typeof fetch;
    const caller = new AbortController();

    // When
    const pending = fetchWithTimeout("https://example.test", { method: "POST" }, { signal: caller.signal });
    caller.abort();

    // Then
    await expect(pending).rejects.toThrow("Request was aborted");
    expect(fetchSignal?.aborted).toBe(true);
  });

  it("does not send a request when the caller signal is already aborted", async () => {
    // Given
    global.fetch = jest.fn() as unknown as typeof fetch;
    const caller = new AbortController();
    caller.abort();

    // When
    const pending = fetchWithTimeout("https://example.test", { method: "POST" }, { signal: caller.signal });

    // Then
    await expect(pending).rejects.toThrow("Request was aborted");
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("rejects a remote http URL without sending a request", async () => {
    // Given
    global.fetch = jest.fn() as unknown as typeof fetch;

    // When
    const pending = fetchWithTimeout("http://example.test", { method: "POST" });

    // Then
    await expect(pending).rejects.toThrow(
      "Request URL must use https. http is allowed only for localhost unless allowInsecureHttp is set."
    );
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("allows an http URL for a loopback host", async () => {
    // Given
    global.fetch = jest.fn(() =>
      Promise.resolve({
        ok: true,
        headers: { get: () => null },
        text: () => Promise.resolve("{}")
      } as unknown as Response)
    ) as typeof fetch;

    // When
    const pending = fetchWithTimeout("http://localhost:3000", { method: "POST" });

    // Then
    await expect(pending).resolves.toEqual({ response: expect.anything(), body: "{}" });
  });

  it("resolves a relative URL against the page origin in a browser", async () => {
    // Given
    const originalLocation = Object.getOwnPropertyDescriptor(globalThis, "location");
    Object.defineProperty(globalThis, "location", {
      value: { href: "https://app.example/wallet" },
      configurable: true
    });
    let requestedUrl: string | undefined;
    global.fetch = jest.fn((url: string) => {
      requestedUrl = url;
      return Promise.resolve({
        ok: true,
        headers: { get: () => null },
        text: () => Promise.resolve("{}")
      } as unknown as Response);
    }) as unknown as typeof fetch;

    // When
    try {
      const pending = fetchWithTimeout("/v1/Submit", { method: "POST" });

      // Then
      await expect(pending).resolves.toEqual({ response: expect.anything(), body: "{}" });
      expect(requestedUrl).toBe("/v1/Submit");
    } finally {
      if (originalLocation) {
        Object.defineProperty(globalThis, "location", originalLocation);
      }
    }
  });

  it("does not echo a rejected URL that carries credentials", async () => {
    // Given
    global.fetch = jest.fn() as unknown as typeof fetch;

    // When
    const pending = fetchWithTimeout("https://user:url-secret@[bad-host/?token=query-secret", {
      method: "POST"
    });

    // Then
    await expect(pending).rejects.toThrow("Invalid request URL");
    await expect(pending).rejects.not.toThrow(/url-secret|query-secret/);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("rejects a relative URL when no page origin is available", async () => {
    // Given
    const originalLocation = Object.getOwnPropertyDescriptor(globalThis, "location");
    Object.defineProperty(globalThis, "location", { value: undefined, configurable: true });
    global.fetch = jest.fn() as unknown as typeof fetch;

    // When
    try {
      const pending = fetchWithTimeout("/v1/Submit", { method: "POST" });

      // Then
      await expect(pending).rejects.toThrow("Invalid request URL");
      expect(global.fetch).not.toHaveBeenCalled();
    } finally {
      if (originalLocation) {
        Object.defineProperty(globalThis, "location", originalLocation);
      }
    }
  });

  it("allows a remote http URL when allowInsecureHttp is set", async () => {
    // Given
    global.fetch = jest.fn(() =>
      Promise.resolve({
        ok: true,
        headers: { get: () => null },
        text: () => Promise.resolve("{}")
      } as unknown as Response)
    ) as typeof fetch;

    // When
    const pending = fetchWithTimeout("http://gateway:8080", { method: "POST" }, { allowInsecureHttp: true });

    // Then
    await expect(pending).resolves.toEqual({ response: expect.anything(), body: "{}" });
    expect(global.fetch).toHaveBeenCalled();
  });
});

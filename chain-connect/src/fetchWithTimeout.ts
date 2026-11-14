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

export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
export const DEFAULT_MAX_RESPONSE_BYTES = 10 * 1024 * 1024;

const LOCAL_HTTP_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

/**
 * Rejects request URLs that would send signed payloads or registration data in
 * cleartext. https is always accepted; http is accepted only for loopback hosts,
 * so a local development server keeps working without opening up remote cleartext.
 */
function requireSecureUrl(rawUrl: string): void {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid request URL: ${rawUrl}`);
  }

  if (url.protocol === "https:") {
    return;
  }

  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (url.protocol === "http:" && LOCAL_HTTP_HOSTS.has(host)) {
    return;
  }

  throw new Error("Request URL must use https. http is allowed only for localhost.");
}

export interface FetchWithTimeoutOptions {
  /** Deadline for the whole request, including reading the body. Must be a positive, finite number of milliseconds; any other value falls back to the default and there is no unlimited mode. */
  timeoutMs?: number;
  /** Caller signal that cancels the request. */
  signal?: AbortSignal;
  /** Largest response body accepted, in bytes. Must be a positive, finite number; any other value falls back to the default and there is no unlimited mode. */
  maxResponseBytes?: number;
}

function resolvePositiveFiniteLimit(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

export interface FetchedResponse {
  response: Response;
  /** Response body as text, read within the same deadline as the request. */
  body: string;
}

/**
 * Thrown when the request is aborted or times out. If the response headers had
 * already arrived, they are attached so a caller can still read a transaction
 * id for correlation, even though the body was never read.
 */
export class FetchWithTimeoutError extends Error {
  constructor(
    message: string,
    public readonly response?: Response
  ) {
    super(message);
    this.name = "FetchWithTimeoutError";
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * Sends a request and reads its body under one deadline and size limit.
 * The response body is returned as text, so callers do not read the stream again.
 */
export async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  options: FetchWithTimeoutOptions = {}
): Promise<FetchedResponse> {
  requireSecureUrl(url);

  const timeoutMs = resolvePositiveFiniteLimit(options.timeoutMs, DEFAULT_REQUEST_TIMEOUT_MS);
  const maxBytes = resolvePositiveFiniteLimit(options.maxResponseBytes, DEFAULT_MAX_RESPONSE_BYTES);
  const controller = new AbortController();
  let abortError: Error | undefined;
  let rejectAborted: (error: Error) => void = () => undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAborted = reject;
  });
  // Avoid an unhandled rejection when nothing is waiting on it.
  aborted.catch(() => undefined);

  const abort = (error: Error) => {
    if (abortError) {
      return;
    }
    abortError = error;
    controller.abort();
    rejectAborted(error);
  };

  const timer = setTimeout(() => abort(new Error(`Request timed out after ${timeoutMs}ms`)), timeoutMs);
  const onCallerAbort = () => abort(new Error("Request was aborted"));
  if (options.signal?.aborted) {
    onCallerAbort();
  } else {
    options.signal?.addEventListener("abort", onCallerAbort);
  }

  let response: Response | undefined;
  try {
    if (abortError) {
      throw abortError;
    }
    response = await Promise.race([fetch(url, { ...init, signal: controller.signal }), aborted]);
    const body = await Promise.race([readBody(response, maxBytes), aborted]);
    return { response, body };
  } catch (error) {
    if (abortError) {
      throw new FetchWithTimeoutError(abortError.message, response);
    }
    controller.abort();
    throw error;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onCallerAbort);
  }
}

function tooLarge(maxBytes: number): Error {
  return new Error(`Response exceeds ${maxBytes} bytes`);
}

function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

async function readBody(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers?.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    response.body?.cancel().catch(() => undefined);
    throw tooLarge(maxBytes);
  }

  const reader = response.body?.getReader();
  if (!reader) {
    const text = await response.text();
    if (utf8ByteLength(text) > maxBytes) {
      throw tooLarge(maxBytes);
    }
    return text;
  }

  const decoder = new TextDecoder();
  let received = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    received += value.byteLength;
    if (received > maxBytes) {
      reader.cancel().catch(() => undefined);
      throw tooLarge(maxBytes);
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

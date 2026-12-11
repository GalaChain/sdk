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
 * When allowInsecureHttp is set, remote http is accepted too, for internal networks
 * that terminate TLS elsewhere.
 */
// The rejected input is never echoed: it may carry credentials in its user info or query.
function requireSecureUrl(rawUrl: string, allowInsecureHttp = false): void {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    // In a browser, a relative URL (for example "/api/...") has no scheme of its
    // own; resolve it against the page origin before the scheme check. Outside a
    // browser there is no base, so a relative URL stays rejected.
    const base = globalThis.location?.href;
    if (base === undefined) {
      throw new Error("Invalid request URL");
    }
    try {
      url = new URL(rawUrl, base);
    } catch {
      throw new Error("Invalid request URL");
    }
  }

  if (url.protocol === "https:") {
    return;
  }

  if (url.protocol === "http:") {
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (allowInsecureHttp || LOCAL_HTTP_HOSTS.has(host)) {
      return;
    }
  }

  throw new Error(
    "Request URL must use https. http is allowed only for localhost unless allowInsecureHttp is set."
  );
}

export interface FetchWithTimeoutOptions {
  /** Deadline for the whole request, including reading the body. 0 means no timeout; any negative or non-finite value is rejected. */
  timeoutMs?: number;
  /** Caller signal that cancels the request. */
  signal?: AbortSignal;
  /** Largest response body accepted, in bytes. Must be a positive, finite number; any other value is rejected and there is no unlimited mode. */
  maxResponseBytes?: number;
  /** Accept remote http URLs, not just https and loopback http. Off by default; set only for internal networks that terminate TLS elsewhere. */
  allowInsecureHttp?: boolean;
}

function resolveTimeoutMs(value: number | undefined): number {
  if (value === undefined) {
    return DEFAULT_REQUEST_TIMEOUT_MS;
  }
  // 0 means no timeout; any other non-finite or negative value is rejected rather than silently defaulted.
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Error(
      `Invalid timeoutMs: ${value}. Use 0 for no timeout or a positive, finite number of milliseconds.`
    );
  }
  return value;
}

function resolveMaxResponseBytes(value: number | undefined): number {
  if (value === undefined) {
    return DEFAULT_MAX_RESPONSE_BYTES;
  }
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error(`Invalid maxResponseBytes: ${value}. Use a positive, finite number of bytes.`);
  }
  return value;
}

export interface FetchedResponse {
  response: Response;
  /** Response body as text, read within the same deadline as the request. */
  body: string;
}

/**
 * Thrown when the request is aborted or times out, or when the body cannot be read
 * after the response headers arrived (it exceeds the size limit or the stream fails).
 * If the response headers had already arrived, they are attached so a caller can
 * still read a transaction id for correlation, even though the body was never read.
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
  requireSecureUrl(url, options.allowInsecureHttp);

  const timeoutMs = resolveTimeoutMs(options.timeoutMs);
  const maxBytes = resolveMaxResponseBytes(options.maxResponseBytes);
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

  // A zero timeout disables the deadline, so no timer is scheduled.
  const timer =
    timeoutMs > 0
      ? setTimeout(() => abort(new Error(`Request timed out after ${timeoutMs}ms`)), timeoutMs)
      : undefined;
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
    if (response !== undefined) {
      // The headers arrived but the body could not be read (too large or a stream error).
      // Keep the response so the caller can still read the transaction id.
      throw new FetchWithTimeoutError(error instanceof Error ? error.message : String(error), response);
    }
    throw error;
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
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

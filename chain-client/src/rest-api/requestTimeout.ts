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
import { ChainClientRequestOptions } from "../generic";

export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
export const DEFAULT_MAX_RESPONSE_BYTES = 10 * 1024 * 1024;

function resolveTimeoutMs(value: number | undefined): number {
  if (value === undefined) {
    return DEFAULT_REQUEST_TIMEOUT_MS;
  }
  // 0 disables the timeout, matching Axios's own `timeout: 0` behavior. Any other
  // non-finite or negative value is rejected rather than silently defaulted.
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Error(
      `Invalid timeoutMs: ${value}. Use 0 for no timeout or a positive, finite number of milliseconds.`
    );
  }
  return value;
}

export interface RequestDeadline<T extends object> {
  readonly config: T & {
    timeout: number;
    signal: AbortSignal;
    maxContentLength: number;
    maxBodyLength: number;
    maxRedirects: number;
  };
  // Stops the deadline timer and detaches from the caller's signal. Call this once the
  // response has been fully read so the deadline cannot fire after the call is already done.
  release(): void;
}

export function withRequestTimeout<T extends object>(
  config?: T,
  options?: ChainClientRequestOptions
): RequestDeadline<T> {
  // Milliseconds to wait; 0 means no timeout and any invalid value is rejected.
  const timeoutMs = resolveTimeoutMs(options?.timeoutMs);
  const callerSignal = options?.signal;

  // An independent deadline, separate from Axios's own `timeout` option. That option only
  // measures socket inactivity, so a transport that keeps delivering headers or body chunks
  // within that window can hold the call open well past timeoutMs. This timer fires at
  // timeoutMs regardless of any such activity and aborts the call outright.
  const controller = new AbortController();
  if (callerSignal?.aborted) {
    controller.abort(callerSignal.reason);
  }
  const onCallerAbort = () => controller.abort(callerSignal?.reason);
  callerSignal?.addEventListener("abort", onCallerAbort);
  // A zero timeout disables the deadline, so no timer is scheduled.
  const timer =
    timeoutMs > 0
      ? setTimeout(() => controller.abort(new Error(`Request timed out after ${timeoutMs} ms`)), timeoutMs)
      : undefined;
  // Node-only; avoids keeping the process alive solely for this deadline.
  (timer as Partial<{ unref(): void }> | undefined)?.unref?.();

  return {
    config: {
      ...(config ?? ({} as T)),
      timeout: timeoutMs,
      signal: controller.signal,
      // Bound buffered response reads (decompressed) so a misbehaving endpoint cannot
      // force unlimited memory allocation before the body is parsed.
      maxContentLength: DEFAULT_MAX_RESPONSE_BYTES,
      maxBodyLength: DEFAULT_MAX_RESPONSE_BYTES,
      // Requests carry signed DTOs and credentials, and the destination was validated only
      // before the first request, so a redirect is not followed to an unchecked target.
      maxRedirects: 0
    },
    release: () => {
      if (timer) {
        clearTimeout(timer);
      }
      callerSignal?.removeEventListener("abort", onCallerAbort);
    }
  };
}

// Waits for a value shared with other callers, giving up when this request's deadline signal
// fires. The shared promise itself is left running for its other waiters.
export function awaitWithinDeadline<T>(value: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(signal.reason);
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    value.then(
      (result) => {
        signal.removeEventListener("abort", onAbort);
        resolve(result);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      }
    );
  });
}

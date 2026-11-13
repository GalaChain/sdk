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

function resolvePositiveFiniteLimit(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

export interface RequestDeadline<T extends object> {
  readonly config: T & {
    timeout: number;
    signal: AbortSignal;
    maxContentLength: number;
    maxBodyLength: number;
  };
  // Stops the deadline timer and detaches from the caller's signal. Call this once the
  // response has been fully read so the deadline cannot fire after the call is already done.
  release(): void;
}

export function withRequestTimeout<T extends object>(
  config?: T,
  options?: ChainClientRequestOptions
): RequestDeadline<T> {
  // A positive, finite value in milliseconds; any other caller value falls back to the default and there is no unlimited mode.
  const timeoutMs = resolvePositiveFiniteLimit(options?.timeoutMs, DEFAULT_REQUEST_TIMEOUT_MS);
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
  const timer = setTimeout(
    () => controller.abort(new Error(`Request timed out after ${timeoutMs} ms`)),
    timeoutMs
  );
  // Node-only; avoids keeping the process alive solely for this deadline.
  (timer as Partial<{ unref(): void }>).unref?.();

  return {
    config: {
      ...(config ?? ({} as T)),
      timeout: timeoutMs,
      signal: controller.signal,
      // Bound buffered response reads (decompressed) so a misbehaving endpoint cannot
      // force unlimited memory allocation before the body is parsed.
      maxContentLength: DEFAULT_MAX_RESPONSE_BYTES,
      maxBodyLength: DEFAULT_MAX_RESPONSE_BYTES
    },
    release: () => {
      clearTimeout(timer);
      callerSignal?.removeEventListener("abort", onCallerAbort);
    }
  };
}

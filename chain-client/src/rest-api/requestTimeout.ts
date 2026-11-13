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

export function withRequestTimeout<T extends object>(
  config?: T,
  options?: ChainClientRequestOptions
): T & { timeout: number; signal?: AbortSignal; maxContentLength: number; maxBodyLength: number } {
  return {
    ...(config ?? ({} as T)),
    // A positive, finite value in milliseconds; any other caller value falls back to the default and there is no unlimited mode.
    timeout: resolvePositiveFiniteLimit(options?.timeoutMs, DEFAULT_REQUEST_TIMEOUT_MS),
    signal: options?.signal,
    // Bound buffered response reads (decompressed) so a misbehaving endpoint cannot
    // force unlimited memory allocation before the body is parsed.
    maxContentLength: DEFAULT_MAX_RESPONSE_BYTES,
    maxBodyLength: DEFAULT_MAX_RESPONSE_BYTES
  };
}

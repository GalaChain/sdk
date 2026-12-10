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

export type ClassType<T> = {
  new (...args: unknown[]): T;
};

export const isClassType = (obj: unknown): obj is ClassType<unknown> => typeof obj === "function";

export type Inferred<T> = T extends (infer U)[] ? U : T;

export interface Serializable {
  serialize?: () => string;
}

export interface ChainClientRequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

// Validates a caller's timeoutMs before any wait: undefined stays undefined, 0 means no
// timeout (matching Axios's own `timeout: 0`), and any other non-finite or negative value is
// rejected rather than silently defaulted. Shared by every client wrapper so they agree.
export function validateTimeoutMs(value: number | undefined): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Error(
      `Invalid timeoutMs: ${value}. Use 0 for no timeout or a positive, finite number of milliseconds.`
    );
  }
  return value;
}

export type UserAlias = string & { __userAlias__: void };

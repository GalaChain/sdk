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
import { prepareSigningDomainName, signatures } from "@gala-chain/api";
import { instanceToPlain } from "class-transformer";
import { randomBytes } from "crypto";
import stringify from "json-stringify-deterministic";

import { normalizePrivateKey } from "../generic/keys";

export function randomUniqueKey(): string {
  return randomBytes(32).toString("base64");
}

export function signPlain(
  plain: Record<string, unknown>,
  privateKey: string
): Record<string, unknown> & {
  serialize(): string;
} {
  // Drop helpers copied from an earlier signed result (such as its serialize method) along
  // with the previous approval, so only data is signed and sent.
  const payload: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(plain)) {
    if (typeof value !== "function" && field !== "signature" && field !== "multisig") {
      payload[field] = value;
    }
  }
  prepareSigningDomainName(payload);
  // Build the signed bytes with the same canonicalization the verifier uses
  // (trace exclusion, prefix and typed-data handling) so signing and
  // verification agree on the preimage.
  const key = normalizePrivateKey(privateKey);
  const signature = signatures.getSignature(payload, key);
  const signed = { ...payload, signature };
  const serialized = stringify(instanceToPlain(signed));
  const result: Record<string, unknown> = { ...signed };
  // Non-enumerable, so passing this result to signPlain again does not copy it.
  Object.defineProperty(result, "serialize", { value: () => serialized });
  return result as Record<string, unknown> & { serialize(): string };
}

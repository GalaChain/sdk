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
import { signatures } from "@gala-chain/api";
import { randomBytes } from "crypto";

import { normalizePrivateKey } from "../generic/keys";
import { serialize } from "./serialize";

export function randomUniqueKey(): string {
  return randomBytes(32).toString("base64");
}

export function signPlain(
  plain: Record<string, unknown>,
  privateKey: string
): Record<string, unknown> & {
  serialize(): string;
} {
  const payload = { ...plain };
  delete payload.signature;
  delete payload.multisig;
  // Build the signed bytes with the same canonicalization the verifier uses
  // (trace exclusion, prefix and typed-data handling) so signing and
  // verification agree on the preimage.
  const key = normalizePrivateKey(privateKey);
  const signature = signatures.getSignature(payload, key);
  const signed = { ...payload, signature };
  // Serialize the plain signed data directly instead of dispatching back
  // through the returned object's own serialize method, which would recurse.
  return Object.assign({ ...signed }, { serialize: () => serialize(signed) });
}

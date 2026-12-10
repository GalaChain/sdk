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
import { instanceToPlain } from "class-transformer";

import serialize from "./serialize";

function isEip712Object(obj: object): boolean {
  if (!obj || typeof obj !== "object") {
    return false;
  }
  const record = obj as Record<string, unknown>;
  return (
    record.domain !== null &&
    typeof record.domain === "object" &&
    !Array.isArray(record.domain) &&
    record.types !== null &&
    typeof record.types === "object" &&
    !Array.isArray(record.types)
  );
}

export function getPayloadToSign(
  obj: object,
  _eipOverride: { chainId?: number | string | "delete" } = {}
): Buffer {
  void _eipOverride;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { signature, multisig, trace, prefix, ...plain } = instanceToPlain(obj);

  if (isEip712Object(plain)) {
    throw new Error("EIP-712 typed data is not supported by the CLI signer");
  }

  // Drop the EIP-712 metadata fields the chain excludes from personal-sign
  // verification, so the CLI and chain reconstruct the same body. Without this a
  // DTO carrying a leftover domain/types value (for example domain: null) would
  // be signed over bytes the chain never hashes.
  delete plain.domain;
  delete plain.types;

  const serialized = serialize(plain);
  if (typeof prefix === "string" && prefix.startsWith("0x")) {
    const hex = prefix.slice(2);
    if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
      throw new Error("Invalid hexadecimal signing prefix");
    }
    return Buffer.concat([Buffer.from(hex, "hex"), Buffer.from(serialized, "utf8")]);
  }

  return Buffer.from(`${prefix ?? ""}${serialized}`);
}

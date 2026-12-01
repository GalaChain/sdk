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
import { ConflictError } from "@gala-chain/api";

// The uniqueKey is caller-supplied. A readable logger renders the message text as
// is, so a key containing line breaks or other control characters could add
// apparent log lines and confuse line-based review. Escape control characters in
// the rendered message while keeping the raw values in the structured payload.
// Escapes char-by-char (rather than a control-char regex) to avoid an eslint
// no-control-regex literal.
export function escapeControlCharacters(value: string): string {
  let escaped = "";
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    const isControlCharacter = code < 32 || code === 127;
    escaped += isControlCharacter ? "\\x" + code.toString(16).padStart(2, "0") : value[i];
  }
  return escaped;
}

export class UniqueTransactionConflictError extends ConflictError {
  constructor(uniqueKey: string, transactionId: string) {
    super(
      `Unique transaction key ${escapeControlCharacters(uniqueKey)} is already saved ` +
        `for transaction ${escapeControlCharacters(transactionId)}`,
      {
        uniqueKey,
        transactionId
      }
    );
  }
}

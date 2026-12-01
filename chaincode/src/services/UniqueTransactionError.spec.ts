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
import { UniqueTransactionConflictError } from "./UniqueTransactionError";

function hasControlCharacter(value: string): boolean {
  return [...value].some((ch) => {
    const code = ch.charCodeAt(0);
    return code < 32 || code === 127;
  });
}

describe("UniqueTransactionConflictError", () => {
  it("should escape control characters in the rendered message", () => {
    // Given
    const uniqueKey = "key\nwith\rbreaks\tand\x00null";
    const transactionId = "tx-123";

    // When
    const error = new UniqueTransactionConflictError(uniqueKey, transactionId);

    // Then
    expect(hasControlCharacter(error.message)).toBe(false);
    expect(error.message).toBe(
      "Unique transaction key key\\x0awith\\x0dbreaks\\x09and\\x00null is already saved " +
        "for transaction tx-123"
    );
  });

  it("should keep the raw values in the structured payload", () => {
    // Given
    const uniqueKey = "key\nwith\rbreaks";
    const transactionId = "tx\n456";

    // When
    const error = new UniqueTransactionConflictError(uniqueKey, transactionId);

    // Then
    expect(error.payload).toEqual({ uniqueKey, transactionId });
  });

  it("should leave an ordinary key unchanged in the message", () => {
    // Given
    const uniqueKey = "abc-123";
    const transactionId = "tx-789";

    // When
    const error = new UniqueTransactionConflictError(uniqueKey, transactionId);

    // Then
    expect(error.message).toBe("Unique transaction key abc-123 is already saved for transaction tx-789");
  });
});

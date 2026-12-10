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
import { ValidationError } from "class-validator";

// Bounds the per-field messages kept for an error payload, so a value with many invalid
// fields does not produce a proportionally large diagnostic. Messages past the limit are
// counted, not built, and reported as one summary entry.
export const MAX_VALIDATION_ERROR_MESSAGES = 100;

export function getValidationErrorMessages(validationErrors: ValidationError[]): string[] {
  const messages: string[] = [];
  let omitted = 0;
  const pending: ValidationError[] = [...validationErrors].reverse();

  while (pending.length > 0) {
    const e = pending.pop() as ValidationError;
    const constraints = e.constraints ?? {};
    for (const k of Object.keys(constraints).sort()) {
      if (messages.length < MAX_VALIDATION_ERROR_MESSAGES) {
        messages.push(`${k}: ${constraints[k]}`);
      } else {
        omitted++;
      }
    }
    if (e.children) {
      for (let i = e.children.length - 1; i >= 0; i--) {
        pending.push(e.children[i]);
      }
    }
  }

  if (omitted > 0) {
    messages.push(`and ${omitted} more validation errors`);
  }
  return messages;
}

// Keeps a DTO or chain object with many invalid fields from producing a proportionally
// large diagnostic: the per-field messages are already bounded individually, but their
// combined length still grows with the number of errors, so the joined result is capped
// here and marked when truncated.
export const MAX_COMBINED_VALIDATION_MESSAGE_LENGTH = 4096;
const TRUNCATION_MARKER = "... (truncated)";

export function joinValidationErrorMessages(messages: string[]): string {
  const joined = messages.map((s, i) => `(${i + 1}) ${s}`).join(", ");
  if (joined.length <= MAX_COMBINED_VALIDATION_MESSAGE_LENGTH) {
    return joined;
  }
  return (
    joined.slice(0, MAX_COMBINED_VALIDATION_MESSAGE_LENGTH - TRUNCATION_MARKER.length) + TRUNCATION_MARKER
  );
}

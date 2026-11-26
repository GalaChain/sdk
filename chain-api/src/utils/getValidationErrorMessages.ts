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

export function getValidationErrorMessages(validationErrors: ValidationError[]): string[] {
  return validationErrors
    .map((e) => {
      const constraints = e.constraints ?? {};
      const constraintsKeys = Object.keys(constraints).sort();
      const details = constraintsKeys.map((k) => `${k}: ${constraints[k]}`);

      if (e.children) {
        const childDetails = getValidationErrorMessages(e.children);
        details.push(...childDetails);
      }

      return details;
    })
    .flat();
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

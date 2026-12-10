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

// Keeps rejected values out of routine diagnostics: bounds the excerpt length so an
// oversized value can't inflate the error message, and escapes control characters so
// they can't be used to spoof the rendered diagnostic.
export const MAX_REJECTED_VALUE_EXCERPT_LENGTH = 64;
export const MAX_REJECTED_VALUES_LISTED = 5;

// Escapes char-by-char (rather than a control-char regex) to avoid an eslint no-control-regex literal.
function escapeControlCharacters(value: string): string {
  let escaped = "";
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    const isControlCharacter = code < 32 || code === 127;
    escaped += isControlCharacter ? "\\x" + code.toString(16).padStart(2, "0") : value[i];
  }
  return escaped;
}

// Describe non-string values without String(), which would recursively join a nested
// array (or call a custom toString) before the excerpt is cut.
function describeNonString(value: unknown): string {
  if (Array.isArray(value)) {
    return `[array of ${value.length}]`;
  }
  if (value !== null && typeof value === "object") {
    return "[object]";
  }
  if (typeof value === "function") {
    return "[function]";
  }
  return String(value);
}

export function excerptRejectedValue(value: unknown): string {
  const stringified = typeof value === "string" ? value : describeNonString(value);
  const excerpt =
    stringified.length > MAX_REJECTED_VALUE_EXCERPT_LENGTH
      ? stringified.slice(0, MAX_REJECTED_VALUE_EXCERPT_LENGTH) + "..."
      : stringified;
  return escapeControlCharacters(excerpt);
}

// Lists at most a handful of rejected values, noting how many more were omitted.
export function excerptRejectedValues(values: unknown[]): string {
  const shown = values.slice(0, MAX_REJECTED_VALUES_LISTED).map(excerptRejectedValue);
  const omitted = values.length - shown.length;
  return omitted > 0 ? `${shown.join(", ")}, and ${omitted} more` : shown.join(", ");
}

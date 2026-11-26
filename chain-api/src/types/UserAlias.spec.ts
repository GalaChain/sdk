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
import { asValidUserAlias } from "./UserAlias";

it("should bound an oversized value in the error message", () => {
  // Given
  const oversizedValue = "a".repeat(200);

  // When & Then
  expect(() => asValidUserAlias(oversizedValue)).toThrow(`${"a".repeat(64)}...`);
  expect(() => asValidUserAlias(oversizedValue)).not.toThrow(oversizedValue);
});

it("should escape a control character in the error message", () => {
  // Given
  const valueWithControlChar = "client|12" + String.fromCharCode(0) + "34";

  // When & Then
  expect(() => asValidUserAlias(valueWithControlChar)).toThrow("client|12\\x0034");
  expect(() => asValidUserAlias(valueWithControlChar)).not.toThrow(valueWithControlChar);
});

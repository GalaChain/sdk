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
import { RuntimeError } from "@gala-chain/api";

import { parseUseRoleBasedAuth } from "./authorize";

describe("parseUseRoleBasedAuth", () => {
  const original = process.env.USE_RBAC;

  afterEach(() => {
    if (original === undefined) {
      delete process.env.USE_RBAC;
    } else {
      process.env.USE_RBAC = original;
    }
  });

  it("disables role-based access when unset, empty, or false", () => {
    // Given & When & Then
    delete process.env.USE_RBAC;
    expect(parseUseRoleBasedAuth()).toBe(false);
    process.env.USE_RBAC = "";
    expect(parseUseRoleBasedAuth()).toBe(false);
    process.env.USE_RBAC = " ";
    expect(parseUseRoleBasedAuth()).toBe(false);
    process.env.USE_RBAC = "false";
    expect(parseUseRoleBasedAuth()).toBe(false);
  });

  it("enables role-based access when set to true", () => {
    // Given
    process.env.USE_RBAC = "true";

    // When & Then
    expect(parseUseRoleBasedAuth()).toBe(true);
  });

  it("rejects an unrecognized value instead of silently disabling it", () => {
    // Given
    process.env.USE_RBAC = "TRUE";

    // When & Then
    expect(() => parseUseRoleBasedAuth()).toThrow(RuntimeError);
    expect(() => parseUseRoleBasedAuth()).toThrow(
      "Unsupported USE_RBAC value TRUE. Expected true or false, or leave it unset to disable role-based access."
    );
  });
});

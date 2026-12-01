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
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

import { TokenSwapRequestOfferedBy } from "./TokenSwapRequestOfferedBy";
import { TokenSwapRequestOfferedTo } from "./TokenSwapRequestOfferedTo";

it("rejects an offeredTo value that is not a valid user alias", async () => {
  // Given
  const instance = plainToInstance(TokenSwapRequestOfferedTo, {
    offeredTo: "not-a-valid-alias",
    swapRequestId: "test-swap-request-id"
  });

  // When
  const errors = await validate(instance);

  // Then
  expect(errors.map((error) => error.property)).toContain("offeredTo");
});

it("accepts an offeredTo value that is a valid user alias", async () => {
  // Given
  const instance = plainToInstance(TokenSwapRequestOfferedTo, {
    offeredTo: "client|testUser1",
    swapRequestId: "test-swap-request-id"
  });

  // When
  const errors = await validate(instance);

  // Then
  expect(errors.map((error) => error.property)).not.toContain("offeredTo");
});

it("validates offeredBy the same way as offeredTo", async () => {
  // Given
  const invalid = plainToInstance(TokenSwapRequestOfferedBy, {
    offeredBy: "not-a-valid-alias",
    swapRequestId: "test-swap-request-id"
  });

  // When
  const errors = await validate(invalid);

  // Then
  expect(errors.map((error) => error.property)).toContain("offeredBy");
});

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
import { fixture } from "@gala-chain/test";

import TestGalaContract from "../__test__/TestGalaContract";

it("should not throw when timeline metadata cannot be serialized", () => {
  // Given
  const { ctx } = fixture(TestGalaContract);
  // A BigInt cannot be serialized by JSON.stringify and would otherwise escape.
  const metadata = [{ amount: BigInt(1) }];

  // When
  const call = () => ctx.logger.logTimeline("Begin Transaction", "ctx", metadata);

  // Then
  expect(call).not.toThrow();
});

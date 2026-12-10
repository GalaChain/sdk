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

import { VestingToken } from "./VestingToken";

const allocation = (owner: string, name: string, quantity: string) => ({
  owner,
  name,
  quantity,
  cliff: 0,
  vestingDays: 0
});

async function validationErrors(allocations: unknown[]) {
  const vestingToken = plainToInstance(VestingToken, {
    collection: "collection",
    category: "category",
    type: "type",
    additionalKey: "additionalKey",
    vestingName: "vesting-name",
    startDate: 0,
    allocations
  });
  return validate(vestingToken);
}

describe("VestingToken allocations", () => {
  it("accepts allocations with distinct owner/name pairs", async () => {
    // Given
    const allocations = [
      allocation("client|owner1", "team", "1"),
      allocation("client|owner1", "advisor", "1")
    ];

    // When
    const errors = await validationErrors(allocations);

    // Then
    expect(errors).toHaveLength(0);
  });

  it("keeps owner/name pairs distinct when both contain a colon", async () => {
    // Given
    const allocations = [allocation("client|a", "b:c", "1"), allocation("client|a:b", "c", "1")];

    // When
    const errors = await validationErrors(allocations);

    // Then
    expect(errors).toHaveLength(0);
  });

  it("rejects allocations that share the same owner and name, even as distinct objects", async () => {
    // Given
    const allocations = [allocation("client|owner1", "team", "1"), allocation("client|owner1", "team", "2")];

    // When
    const errors = await validationErrors(allocations);

    // Then
    expect(errors.map((error) => error.property)).toContain("allocations");
  });
});

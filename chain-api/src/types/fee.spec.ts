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

import { FeeAccelerationRateType } from "./FeeCodeDefinition";
import { FeeCodeDefinitionDto } from "./fee";

function feeCodeDefinitionDto(feeAccelerationRateType: FeeAccelerationRateType, feeAccelerationRate: string) {
  return plainToInstance(FeeCodeDefinitionDto, {
    uniqueKey: "test-unique-key",
    feeCode: "TestFeeCode",
    feeThresholdUses: "0",
    feeThresholdTimePeriod: 0,
    baseQuantity: "1",
    maxQuantity: "0",
    feeAccelerationRateType,
    feeAccelerationRate
  });
}

it("rejects a Multiplicative feeAccelerationRate of zero", async () => {
  // Given
  const dto = feeCodeDefinitionDto(FeeAccelerationRateType.Multiplicative, "0");

  // When
  const errors = await dto.validate();

  // Then
  expect(errors[0].constraints?.requireIncreasingFeeAccelerationRate).toContain(
    "feeAccelerationRate must be greater than 0 for Multiplicative fee acceleration"
  );
});

it("accepts a positive Multiplicative feeAccelerationRate", async () => {
  // Given
  const dto = feeCodeDefinitionDto(FeeAccelerationRateType.Multiplicative, "1.5");

  // When
  const errors = await dto.validate();

  // Then
  expect(errors).toEqual([]);
});

it("rejects an Exponential feeAccelerationRate below one", async () => {
  // Given
  const dto = feeCodeDefinitionDto(FeeAccelerationRateType.Exponential, "0.5");

  // When
  const errors = await dto.validate();

  // Then
  expect(errors[0].constraints?.requireIncreasingFeeAccelerationRate).toContain(
    "feeAccelerationRate must be at least 1 for Exponential fee acceleration"
  );
});

it("accepts an Exponential feeAccelerationRate of one or greater", async () => {
  // Given
  const dto = feeCodeDefinitionDto(FeeAccelerationRateType.Exponential, "1");

  // When
  const errors = await dto.validate();

  // Then
  expect(errors).toEqual([]);
});

it("accepts a zero feeAccelerationRate for an Additive schedule", async () => {
  // Given
  const dto = feeCodeDefinitionDto(FeeAccelerationRateType.Additive, "0");

  // When
  const errors = await dto.validate();

  // Then
  expect(errors).toEqual([]);
});

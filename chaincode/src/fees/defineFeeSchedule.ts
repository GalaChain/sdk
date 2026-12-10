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
import { FeeCodeDefinition, FeeCodeDefinitionDto } from "@gala-chain/api";
import { plainToInstance } from "class-transformer";

import { GalaChainContext } from "../types";
import { putChainObject } from "../utils";
import { assertFeeTokenPrecision, fetchGalaFeeTokenDecimals } from "./galaFeeProperties";

export async function defineFeeSchedule(
  ctx: GalaChainContext,
  dto: FeeCodeDefinitionDto
): Promise<FeeCodeDefinition> {
  const {
    feeCode,
    feeThresholdUses,
    feeThresholdTimePeriod,
    baseQuantity,
    maxQuantity,
    feeAccelerationRateType,
    feeAccelerationRate,
    isCrossChannel
  } = dto;

  const feeCodeDef = plainToInstance(FeeCodeDefinition, {
    feeCode,
    feeThresholdUses,
    feeThresholdTimePeriod,
    baseQuantity,
    maxQuantity,
    feeAccelerationRateType,
    feeAccelerationRate,
    isCrossChannel
  });

  // Reject fixed fee amounts finer than the configured payment token, when its precision can be
  // read here, so a schedule cannot assess an amount the token cannot represent. A channel that
  // does not hold the fee token leaves the decimals unavailable and keeps the schedule definable.
  // Fee amounts are computed on a fixed grid of FeeCodeDefinition.DECIMAL_PRECISION places, so a
  // finer amount cannot be charged as defined even where the fee token's own precision is unknown.
  assertFeeTokenPrecision(
    `baseQuantity for fee code ${feeCode}`,
    baseQuantity,
    FeeCodeDefinition.DECIMAL_PRECISION
  );
  assertFeeTokenPrecision(
    `maxQuantity for fee code ${feeCode}`,
    maxQuantity,
    FeeCodeDefinition.DECIMAL_PRECISION
  );

  const feeTokenDecimals = await fetchGalaFeeTokenDecimals(ctx);
  if (feeTokenDecimals !== undefined) {
    assertFeeTokenPrecision(`baseQuantity for fee code ${feeCode}`, baseQuantity, feeTokenDecimals);
    assertFeeTokenPrecision(`maxQuantity for fee code ${feeCode}`, maxQuantity, feeTokenDecimals);
  }

  await putChainObject(ctx, feeCodeDef);

  return feeCodeDef;
}

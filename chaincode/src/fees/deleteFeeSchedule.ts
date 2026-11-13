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
import { DeleteFeeScheduleDto, FeeCodeDefinition } from "@gala-chain/api";
import { plainToInstance } from "class-transformer";

import { GalaChainContext } from "../types";
import { deleteChainObject, getObjectByKey } from "../utils";

/**
 * Remove a single tier from a fee schedule, identified by its fee code and
 * threshold uses. The tier stops participating in fee metering; subsequent
 * charges fall back to the next lower tier the user has reached, as if the
 * removed tier had never been defined. Per-user cumulative usage counters are
 * left unchanged.
 *
 * @param ctx
 * @param dto
 * @returns the removed `FeeCodeDefinition`
 */
export async function deleteFeeSchedule(
  ctx: GalaChainContext,
  dto: DeleteFeeScheduleDto
): Promise<FeeCodeDefinition> {
  const { feeCode, feeThresholdUses } = dto;

  const key = plainToInstance(FeeCodeDefinition, { feeCode, feeThresholdUses }).getCompositeKey();

  const feeCodeDef = await getObjectByKey(ctx, FeeCodeDefinition, key);

  await deleteChainObject(ctx, feeCodeDef);

  return feeCodeDef;
}

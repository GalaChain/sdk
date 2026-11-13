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
import {
  DeleteFeeScheduleDto,
  FeeAccelerationRateType,
  FeeCodeDefinition,
  GalaChainResponse,
  UserRole,
  createValidSubmitDTO
} from "@gala-chain/api";
import { fixture, randomUser } from "@gala-chain/test";
import BigNumber from "bignumber.js";
import { plainToInstance } from "class-transformer";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { GalaChainContext } from "../types";
import { ObjectNotFoundError } from "../utils";

function feeCodeDefinition(feeThresholdUses: string): FeeCodeDefinition {
  return plainToInstance(FeeCodeDefinition, {
    feeCode: "TestFeeTier",
    feeThresholdUses: new BigNumber(feeThresholdUses),
    feeThresholdTimePeriod: 1,
    baseQuantity: new BigNumber("1"),
    maxQuantity: new BigNumber("1000"),
    feeAccelerationRateType: FeeAccelerationRateType.CuratorDefined,
    feeAccelerationRate: new BigNumber("1")
  });
}

describe("deleteFeeSchedule", () => {
  it("should remove an existing tier from the fee schedule", async () => {
    // Given
    const feeAuthority = randomUser("client|fee-authority", [UserRole.CURATOR]);
    const tierToKeep = feeCodeDefinition("10");
    const tierToRemove = feeCodeDefinition("20");

    const { ctx, contract, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(
      GalaChainTokenContract
    )
      .registeredUsers(feeAuthority)
      .savedState(tierToKeep, tierToRemove);

    const dto = await createValidSubmitDTO(DeleteFeeScheduleDto, {
      feeCode: "TestFeeTier",
      feeThresholdUses: new BigNumber("20")
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:DeleteFeeSchedule")
      .signed(feeAuthority.privateKey);

    // When
    const response = await contract.DeleteFeeSchedule(ctx, dto);

    // Then
    expect(response).toEqual(GalaChainResponse.Success(tierToRemove));
    expect(getWrites()).toEqual({ [tierToRemove.getCompositeKey()]: "" });
  });

  it("should reject deleting a tier that does not exist", async () => {
    // Given
    const feeAuthority = randomUser("client|fee-authority", [UserRole.CURATOR]);
    const tier = feeCodeDefinition("10");

    const { ctx, contract, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(
      GalaChainTokenContract
    )
      .registeredUsers(feeAuthority)
      .savedState(tier);

    const missingTier = feeCodeDefinition("20");
    const dto = await createValidSubmitDTO(DeleteFeeScheduleDto, {
      feeCode: "TestFeeTier",
      feeThresholdUses: new BigNumber("20")
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:DeleteFeeSchedule")
      .signed(feeAuthority.privateKey);

    // When
    const response = await contract.DeleteFeeSchedule(ctx, dto);

    // Then
    expect(response).toEqual(GalaChainResponse.Error(new ObjectNotFoundError(missingTier.getCompositeKey())));
    expect(getWrites()).toEqual({});
  });
});

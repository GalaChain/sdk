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
  FeeAccelerationRateType,
  FeeCodeDefinition,
  FeeCodeDefinitionDto,
  FeeProperties,
  GalaChainResponse,
  TokenBalance,
  TokenClass,
  TokenInstance,
  UserRole,
  createValidSubmitDTO
} from "@gala-chain/api";
import { fixture, randomUser, transactionErrorMessageContains } from "@gala-chain/test";
import BigNumber from "bignumber.js";
import { plainToInstance } from "class-transformer";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { currency } from "../testdata/index";
import { GalaChainContext } from "../types";
import { galaFeePropertiesIdentifier } from "./galaFeeProperties";

describe("defineFeeSchedule", () => {
  it("should save FeeCodeDefinitions on chain", async () => {
    // Given
    const currencyInstance: TokenInstance = currency.tokenInstance();
    const currencyClass: TokenClass = currency.tokenClass();
    const userBalance: TokenBalance = currency.tokenBalance();

    const feeAuthority = randomUser("client|fee-authority", [UserRole.CURATOR]);

    const { ctx, contract } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .registeredUsers(feeAuthority)
      .savedState(currencyInstance, currencyClass, userBalance)
      .savedRangeState([]);

    const dto = await createValidSubmitDTO(FeeCodeDefinitionDto, {
      feeCode: "TestFeeContractFunction",
      feeThresholdUses: new BigNumber("10"),
      feeThresholdTimePeriod: 1,
      baseQuantity: new BigNumber("1"),
      maxQuantity: new BigNumber("1000"),
      feeAccelerationRateType: FeeAccelerationRateType.CuratorDefined,
      feeAccelerationRate: new BigNumber("1")
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:DefineFeeSchedule")
      .signed(feeAuthority.privateKey);

    // When
    const response = await contract.DefineFeeSchedule(ctx, dto);

    // Then
    const {
      feeCode,
      feeThresholdUses,
      feeThresholdTimePeriod,
      baseQuantity,
      maxQuantity,
      feeAccelerationRate,
      feeAccelerationRateType
    } = dto;

    const resDto = plainToInstance(FeeCodeDefinition, {
      feeCode,
      feeThresholdUses,
      feeThresholdTimePeriod,
      baseQuantity,
      maxQuantity,
      feeAccelerationRate,
      feeAccelerationRateType
    });

    expect(response).toEqual(GalaChainResponse.Success(resDto));
  });

  it("should reject a fixed fee amount finer than the configured payment token", async () => {
    // Given
    const currencyInstance: TokenInstance = currency.tokenInstance();
    const feeToken: TokenClass = currency.tokenClass();
    feeToken.decimals = 2;
    const userBalance: TokenBalance = currency.tokenBalance();

    const feeProperties = plainToInstance(FeeProperties, {
      id: galaFeePropertiesIdentifier,
      ...currency.tokenClassKeyPlain(),
      instance: new BigNumber(0)
    });

    const feeAuthority = randomUser("client|fee-authority", [UserRole.CURATOR]);

    const { ctx, contract } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .registeredUsers(feeAuthority)
      .savedState(currencyInstance, feeToken, userBalance, feeProperties)
      .savedRangeState([]);

    const dto = await createValidSubmitDTO(FeeCodeDefinitionDto, {
      feeCode: "TestFeeContractFunction",
      feeThresholdUses: new BigNumber("10"),
      feeThresholdTimePeriod: 1,
      baseQuantity: new BigNumber("0.004"),
      maxQuantity: new BigNumber("1000"),
      feeAccelerationRateType: FeeAccelerationRateType.CuratorDefined,
      feeAccelerationRate: new BigNumber("1")
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:DefineFeeSchedule")
      .signed(feeAuthority.privateKey);

    // When
    const response = await contract.DefineFeeSchedule(ctx, dto);

    // Then
    expect(response).toEqual(transactionErrorMessageContains("decimal places"));
  });

  it("should reject a fixed fee amount finer than the fee grid when the fee token is not on this channel", async () => {
    // Given
    const feeAuthority = randomUser("client|fee-authority", [UserRole.CURATOR]);

    const { ctx, contract } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .registeredUsers(feeAuthority)
      .savedRangeState([]);

    const dto = await createValidSubmitDTO(FeeCodeDefinitionDto, {
      feeCode: "TestFeeContractFunction",
      feeThresholdUses: new BigNumber("0"),
      feeThresholdTimePeriod: 0,
      baseQuantity: new BigNumber("0"),
      maxQuantity: new BigNumber("0.000000001"),
      feeAccelerationRateType: FeeAccelerationRateType.CuratorDefined,
      feeAccelerationRate: new BigNumber("1")
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:DefineFeeSchedule")
      .signed(feeAuthority.privateKey);

    // When
    const response = await contract.DefineFeeSchedule(ctx, dto);

    // Then
    expect(response).toEqual(
      transactionErrorMessageContains("maxQuantity for fee code TestFeeContractFunction")
    );
  });
});

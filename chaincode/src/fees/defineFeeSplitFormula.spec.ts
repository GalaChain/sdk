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
  FeeCodeSplitFormula,
  FeeCodeSplitFormulaDto,
  asValidUserRef
} from "@gala-chain/api";
import { fixture, users } from "@gala-chain/test";
import BigNumber from "bignumber.js";
import { plainToInstance } from "class-transformer";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { GalaChainContext } from "../types";
import { defineFeeSplitFormula } from "./defineFeeSplitFormula";

function feeCodeDefinition(feeCode: string): FeeCodeDefinition {
  return plainToInstance(FeeCodeDefinition, {
    feeCode,
    feeThresholdUses: new BigNumber("10"),
    feeThresholdTimePeriod: 1,
    baseQuantity: new BigNumber("1"),
    maxQuantity: new BigNumber("1000"),
    feeAccelerationRateType: FeeAccelerationRateType.CuratorDefined,
    feeAccelerationRate: new BigNumber("1")
  });
}

describe("defineFeeSplitFormula", () => {
  it("should store a recipient under its registered alias", async () => {
    // Given
    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(
      GalaChainTokenContract
    ).registeredUsers(users.testUser1);

    const dto = plainToInstance(FeeCodeSplitFormulaDto, {
      feeCode: "testFeeCode",
      burnPercentage: 0,
      transferPercentages: [
        {
          transferToUser: asValidUserRef(`eth|${users.testUser1.ethAddress}`),
          transferPercentage: 1
        }
      ]
    });

    // When
    const result = await defineFeeSplitFormula(ctx, dto);
    await ctx.stub.flushWrites();

    // Then
    expect(result.transferPercentages[0].transferToUser).toEqual(users.testUser1.identityKey);

    const splitFormulaKey = FeeCodeSplitFormula.getCompositeKeyFromParts(FeeCodeSplitFormula.INDEX_KEY, [
      "testFeeCode"
    ]);
    const writes = getWrites();
    expect(JSON.parse(writes[splitFormulaKey]).transferPercentages[0].transferToUser).toEqual(
      users.testUser1.identityKey
    );
  });

  it("should reject a recipient whose identity cannot be resolved", async () => {
    // Given
    const { ctx } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract);

    const dto = plainToInstance(FeeCodeSplitFormulaDto, {
      feeCode: "testFeeCode",
      burnPercentage: 0,
      transferPercentages: [
        {
          transferToUser: asValidUserRef("client|invalidated"),
          transferPercentage: 1
        }
      ]
    });

    // When & Then
    await expect(defineFeeSplitFormula(ctx, dto)).rejects.toThrow(/client\|invalidated/);
  });

  it("should warn when no FeeCodeDefinition exists for feeCode", async () => {
    // Given
    const { ctx } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract).registeredUsers(
      users.testUser1
    );
    const warnSpy = jest.spyOn(ctx.logger, "warn");

    const dto = plainToInstance(FeeCodeSplitFormulaDto, {
      feeCode: "typoFeeCode",
      burnPercentage: 0,
      transferPercentages: [
        {
          transferToUser: asValidUserRef(`eth|${users.testUser1.ethAddress}`),
          transferPercentage: 1
        }
      ]
    });

    // When
    const result = await defineFeeSplitFormula(ctx, dto);

    // Then
    expect(result.warning).toEqual(expect.stringContaining("typoFeeCode"));
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("typoFeeCode"));
  });

  it("should not warn when a matching FeeCodeDefinition exists", async () => {
    // Given
    const { ctx } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .registeredUsers(users.testUser1)
      .savedState(feeCodeDefinition("testFeeCode"));
    const warnSpy = jest.spyOn(ctx.logger, "warn");

    const dto = plainToInstance(FeeCodeSplitFormulaDto, {
      feeCode: "testFeeCode",
      burnPercentage: 0,
      transferPercentages: [
        {
          transferToUser: asValidUserRef(`eth|${users.testUser1.ethAddress}`),
          transferPercentage: 1
        }
      ]
    });

    // When
    const result = await defineFeeSplitFormula(ctx, dto);

    // Then
    expect(result.warning).toBeUndefined();
    expect(warnSpy).not.toHaveBeenCalled();
  });
});

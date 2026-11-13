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
  AllowanceKey,
  AllowanceType,
  GalaChainResponse,
  RefreshAllowanceDto,
  RefreshAllowancesDto,
  TokenAllowance,
  asValidUserAlias,
  createValidChainObject,
  createValidDTO,
  createValidSubmitDTO
} from "@gala-chain/api";
import { fixture, users, writesMap } from "@gala-chain/test";
import BigNumber from "bignumber.js";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { currency } from "../testdata/index";
import { StaleAllowanceRefreshError } from "./AllowanceError";

describe("RefreshAllowances", () => {
  it("resolves embedded eth references to registered aliases", async () => {
    // Given - an allowance stored under the grantor and recipient client aliases
    const currencyClassKey = currency.tokenClassKey();

    const existing = await createValidChainObject(TokenAllowance, {
      ...currencyClassKey,
      allowanceType: AllowanceType.Lock,
      instance: new BigNumber(0),
      grantedBy: users.testUser2.identityKey,
      grantedTo: users.testUser1.identityKey,
      created: 1,
      quantity: new BigNumber("1000"),
      quantitySpent: new BigNumber("0"),
      uses: new BigNumber("1"),
      usesSpent: new BigNumber("0"),
      expires: 0
    });

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.testUser1, users.testUser2)
      .savedState(existing);

    // The refresh references both identities by their equivalent eth| aliases
    const allowanceKey = await createValidDTO(AllowanceKey, {
      ...currencyClassKey,
      allowanceType: AllowanceType.Lock,
      instance: new BigNumber(0),
      grantedBy: asValidUserAlias(`eth|${users.testUser2.ethAddress}`),
      grantedTo: asValidUserAlias(`eth|${users.testUser1.ethAddress}`),
      created: 1
    });

    const refreshAllowance = await createValidDTO(RefreshAllowanceDto, {
      allowanceKey,
      uses: new BigNumber("5"),
      expires: 50
    });

    const dto = await createValidSubmitDTO(RefreshAllowancesDto, {
      allowances: [refreshAllowance]
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:RefreshAllowances")
      .signed(users.testUser2.privateKey);

    // When
    const response = await contract.RefreshAllowances(ctx, dto);

    // Then - the record stored under the client aliases is updated
    const refreshed = await createValidChainObject(TokenAllowance, {
      ...existing,
      uses: new BigNumber("5"),
      expires: 50
    });
    expect(response).toEqual(GalaChainResponse.Success([refreshed]));
    expect(getWrites()).toEqual(writesMap(refreshed));
  });

  it("applies a refresh whose expected uses/expires match the stored allowance", async () => {
    // Given - an allowance still at its originally granted uses/expires
    const currencyClassKey = currency.tokenClassKey();

    const existing = await createValidChainObject(TokenAllowance, {
      ...currencyClassKey,
      allowanceType: AllowanceType.Lock,
      instance: new BigNumber(0),
      grantedBy: users.testUser2.identityKey,
      grantedTo: users.testUser1.identityKey,
      created: 1,
      quantity: new BigNumber("1000"),
      quantitySpent: new BigNumber("0"),
      uses: new BigNumber("1"),
      usesSpent: new BigNumber("0"),
      expires: 0
    });

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.testUser1, users.testUser2)
      .savedState(existing);

    const allowanceKey = await createValidDTO(AllowanceKey, {
      ...currencyClassKey,
      allowanceType: AllowanceType.Lock,
      instance: new BigNumber(0),
      grantedBy: users.testUser2.identityKey,
      grantedTo: users.testUser1.identityKey,
      created: 1
    });

    const refreshAllowance = await createValidDTO(RefreshAllowanceDto, {
      allowanceKey,
      uses: new BigNumber("5"),
      expires: 50,
      expectedUses: new BigNumber("1"),
      expectedExpires: 0
    });

    const dto = await createValidSubmitDTO(RefreshAllowancesDto, {
      allowances: [refreshAllowance]
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:RefreshAllowances")
      .signed(users.testUser2.privateKey);

    // When
    const response = await contract.RefreshAllowances(ctx, dto);

    // Then - the matching expected state allows the refresh to apply
    const refreshed = await createValidChainObject(TokenAllowance, {
      ...existing,
      uses: new BigNumber("5"),
      expires: 50
    });
    expect(response).toEqual(GalaChainResponse.Success([refreshed]));
    expect(getWrites()).toEqual(writesMap(refreshed));
  });

  it("rejects a refresh whose expected uses no longer matches the stored allowance", async () => {
    // Given - an allowance already advanced to uses: 5 by a prior refresh
    const currencyClassKey = currency.tokenClassKey();

    const existing = await createValidChainObject(TokenAllowance, {
      ...currencyClassKey,
      allowanceType: AllowanceType.Lock,
      instance: new BigNumber(0),
      grantedBy: users.testUser2.identityKey,
      grantedTo: users.testUser1.identityKey,
      created: 1,
      quantity: new BigNumber("1000"),
      quantitySpent: new BigNumber("0"),
      uses: new BigNumber("5"),
      usesSpent: new BigNumber("0"),
      expires: 0
    });

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.testUser1, users.testUser2)
      .savedState(existing);

    const allowanceKey = await createValidDTO(AllowanceKey, {
      ...currencyClassKey,
      allowanceType: AllowanceType.Lock,
      instance: new BigNumber(0),
      grantedBy: users.testUser2.identityKey,
      grantedTo: users.testUser1.identityKey,
      created: 1
    });

    // A stale refresh, signed back when uses was still 1, racing in after another refresh
    // already moved it to 5
    const refreshAllowance = await createValidDTO(RefreshAllowanceDto, {
      allowanceKey,
      uses: new BigNumber("10"),
      expires: 0,
      expectedUses: new BigNumber("1"),
      expectedExpires: 0
    });

    const dto = await createValidSubmitDTO(RefreshAllowancesDto, {
      allowances: [refreshAllowance]
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:RefreshAllowances")
      .signed(users.testUser2.privateKey);

    // When
    const response = await contract.RefreshAllowances(ctx, dto);

    // Then - the mismatch between expected and stored uses rejects the refresh
    expect(response).toEqual(
      GalaChainResponse.Error(
        new StaleAllowanceRefreshError(
          existing.getCompositeKey(),
          { uses: "1", expires: 0 },
          { uses: "5", expires: 0 }
        )
      )
    );
    expect(getWrites()).toEqual({});
  });
});

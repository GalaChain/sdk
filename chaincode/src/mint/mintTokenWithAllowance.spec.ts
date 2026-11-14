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
import { GalaChainResponse, MintTokenWithAllowanceDto, createValidSubmitDTO } from "@gala-chain/api";
import { fixture, users } from "@gala-chain/test";
import BigNumber from "bignumber.js";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { currency } from "../testdata/index";
import { MintTokenWithAllowanceInstanceError } from "./MintError";

describe("MintTokenWithAllowance", () => {
  it("mints a fungible token when granted at the fungible instance", async () => {
    // Given
    const currencyClass = currency.tokenClass();
    const currencyInstance = currency.tokenInstance();

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.admin)
      .savedState(currencyClass, currencyInstance)
      .savedRangeState([]);

    const dto = await createValidSubmitDTO(MintTokenWithAllowanceDto, {
      tokenClass: currency.tokenClassKey(),
      owner: users.testUser1.identityKey,
      tokenInstance: new BigNumber("0"),
      quantity: new BigNumber("1000")
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:MintTokenWithAllowance")
      .signed(users.admin.privateKey);

    // When
    const response = await contract.MintTokenWithAllowance(ctx, dto);

    // Then
    expect(response).toEqual(GalaChainResponse.Success([currency.tokenInstanceKey()]));
    expect(getWrites()).not.toEqual({});
  });

  it("rejects a nonzero fungible instance", async () => {
    // Given
    const currencyClass = currency.tokenClass();
    const currencyInstance = currency.tokenInstance();
    const noncanonicalInstance = new BigNumber("1");

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.admin)
      .savedState(currencyClass, currencyInstance)
      .savedRangeState([]);

    const dto = await createValidSubmitDTO(MintTokenWithAllowanceDto, {
      tokenClass: currency.tokenClassKey(),
      owner: users.testUser1.identityKey,
      tokenInstance: noncanonicalInstance,
      quantity: new BigNumber("1000")
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:MintTokenWithAllowance")
      .signed(users.admin.privateKey);

    // When
    const response = await contract.MintTokenWithAllowance(ctx, dto);

    // Then
    expect(response).toEqual(
      GalaChainResponse.Error(new MintTokenWithAllowanceInstanceError(noncanonicalInstance))
    );
    expect(getWrites()).toEqual({});
  });
});

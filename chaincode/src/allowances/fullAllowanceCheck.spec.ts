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
  AllowanceType,
  FullAllowanceCheckDto,
  FullAllowanceCheckResDto,
  GalaChainResponse,
  TokenAllowance,
  TokenInstanceKey,
  createValidDTO
} from "@gala-chain/api";
import { fixture, transactionErrorKey, transactionSuccess, users } from "@gala-chain/test";
import BigNumber from "bignumber.js";
import { plainToInstance } from "class-transformer";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { currency, nft } from "../testdata/index";

describe("FullAllowanceCheck", () => {
  it("should return false with missing allowances when there are no allowances on chain", async () => {
    // Given
    const nftInstance = nft.tokenInstance1();
    const nftClass = nft.tokenClass();
    const tokenBalance = nft.tokenBalance();

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.admin)
      .savedState(nftClass, nftInstance, tokenBalance);

    const dto = await createValidDTO(FullAllowanceCheckDto, {
      collection: nftInstance.collection,
      category: nftInstance.category,
      type: nftInstance.type,
      additionalKey: nftInstance.additionalKey,
      owner: users.testUser1.identityKey,
      grantedTo: users.admin.identityKey,
      allowanceType: 1
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:FullAllowanceCheck")
      .signed(users.admin.privateKey);

    // When
    const response = await contract.FullAllowanceCheck(ctx, dto);

    // Then
    expect(response).toEqual(
      GalaChainResponse.Success(
        await createValidDTO(FullAllowanceCheckResDto, {
          all: false,
          missing: [
            plainToInstance(TokenInstanceKey, {
              additionalKey: "Elixir",
              category: "Item",
              collection: "TEST",
              instance: "1",
              type: "Potion"
            })
          ]
        })
      )
    );
    expect(getWrites()).toEqual({});
  });

  it("should return false with a missing fungible allowance when a fungible balance has no allowance", async () => {
    // Given
    const tokenClass = currency.tokenClass();
    const tokenBalance = currency.tokenBalance();

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.admin)
      .savedState(tokenClass, tokenBalance);

    const dto = await createValidDTO(FullAllowanceCheckDto, {
      collection: tokenClass.collection,
      category: tokenClass.category,
      type: tokenClass.type,
      additionalKey: tokenClass.additionalKey,
      owner: users.testUser1.identityKey,
      grantedTo: users.admin.identityKey,
      allowanceType: 1
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:FullAllowanceCheck")
      .signed(users.admin.privateKey);

    // When
    const response = await contract.FullAllowanceCheck(ctx, dto);

    // Then
    expect(response).toEqual(
      GalaChainResponse.Success(
        await createValidDTO(FullAllowanceCheckResDto, {
          all: false,
          missing: [
            plainToInstance(TokenInstanceKey, {
              additionalKey: tokenClass.additionalKey,
              category: tokenClass.category,
              collection: tokenClass.collection,
              instance: "0",
              type: tokenClass.type
            })
          ]
        })
      )
    );
    expect(getWrites()).toEqual({});
  });

  it("should return true when a fungible balance has a useable allowance", async () => {
    // Given
    const tokenClass = currency.tokenClass();
    const tokenBalance = currency.tokenBalance();
    const tokenAllowance = plainToInstance(TokenAllowance, {
      ...currency.tokenAllowancePlain(1),
      allowanceType: 1,
      grantedBy: users.testUser1.identityKey,
      grantedTo: users.admin.identityKey
    });

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.admin)
      .savedState(tokenClass, tokenBalance, tokenAllowance);

    const dto = await createValidDTO(FullAllowanceCheckDto, {
      collection: tokenClass.collection,
      category: tokenClass.category,
      type: tokenClass.type,
      additionalKey: tokenClass.additionalKey,
      owner: users.testUser1.identityKey,
      grantedTo: users.admin.identityKey,
      allowanceType: 1
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:FullAllowanceCheck")
      .signed(users.admin.privateKey);

    // When
    const response = await contract.FullAllowanceCheck(ctx, dto);

    // Then
    expect(response).toEqual(
      GalaChainResponse.Success(plainToInstance(FullAllowanceCheckResDto, { all: true }))
    );
    expect(getWrites()).toEqual({});
  });

  it.each([
    ["finds a Transfer-only grant", AllowanceType.Transfer, true],
    ["does not find a Use-only grant", AllowanceType.Use, false]
  ])("with the allowance type omitted, %s", async (_case, grantedType, expectedAll) => {
    // Given
    const tokenClass = currency.tokenClass();
    const tokenBalance = currency.tokenBalance();
    const tokenAllowance = plainToInstance(TokenAllowance, {
      ...currency.tokenAllowancePlain(1),
      allowanceType: grantedType,
      grantedBy: users.testUser1.identityKey,
      grantedTo: users.admin.identityKey
    });

    const { ctx, contract } = fixture(GalaChainTokenContract)
      .registeredUsers(users.admin)
      .savedState(tokenClass, tokenBalance, tokenAllowance);

    const dto = await createValidDTO(FullAllowanceCheckDto, {
      collection: tokenClass.collection,
      category: tokenClass.category,
      type: tokenClass.type,
      additionalKey: tokenClass.additionalKey,
      owner: users.testUser1.identityKey,
      grantedTo: users.admin.identityKey
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:FullAllowanceCheck")
      .signed(users.admin.privateKey);

    // When
    const response = await contract.FullAllowanceCheck(ctx, dto);

    // Then
    expect(response).toEqual(transactionSuccess(expect.objectContaining({ all: expectedAll })));
  });

  it("should fail once checked instances exceed the portfolio-wide limit", async () => {
    // Given
    const nftClass = nft.tokenClass();
    const tokenBalance = nft.tokenBalance();
    for (let i = 2; i <= FullAllowanceCheckResDto.MAX_INSTANCES_CHECKED + 1; i++) {
      tokenBalance.addInstance(new BigNumber(i));
    }

    const { ctx, contract } = fixture(GalaChainTokenContract)
      .registeredUsers(users.admin)
      .savedState(nftClass, tokenBalance);

    const dto = await createValidDTO(FullAllowanceCheckDto, {
      collection: nftClass.collection,
      category: nftClass.category,
      type: nftClass.type,
      additionalKey: nftClass.additionalKey,
      owner: users.testUser1.identityKey,
      grantedTo: users.admin.identityKey,
      allowanceType: 1
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:FullAllowanceCheck")
      .signed(users.admin.privateKey);

    // When
    const response = await contract.FullAllowanceCheck(ctx, dto);

    // Then
    expect(response).toEqual(transactionErrorKey("FULL_ALLOWANCE_CHECK_INSTANCE_LIMIT_EXCEEDED"));
  });
});

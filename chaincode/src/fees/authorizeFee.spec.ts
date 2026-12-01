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
  ConflictError,
  FeeAuthorization,
  FeeAuthorizationDto,
  FeeAuthorizationResDto,
  FeeProperties,
  GalaChainResponse,
  GalaChainResponseType,
  TokenBalance,
  TokenClass,
  TokenInstance,
  asValidUserRef,
  createValidDTO
} from "@gala-chain/api";
import { fixture, users } from "@gala-chain/test";
import BigNumber from "bignumber.js";
import { plainToInstance } from "class-transformer";
import { randomUUID } from "crypto";

import { GalaChainFeeContract } from "../__test__/GalaChainFeeContract";
import { currency } from "../testdata/index";
import { txUnixTimeToDateIndexKeys } from "../utils";
import { authorizeFee } from "./authorizeFee";

describe("authorizeFee", () => {
  it("should allow users to authorize fee exenditures in $GALA", async () => {
    // Given
    const currencyInstance: TokenInstance = currency.tokenInstance();
    const currencyClass: TokenClass = currency.tokenClass();
    const userBalance: TokenBalance = currency.tokenBalance();
    const authorizedFeeQuantity = new BigNumber("100");

    const { collection, category, type, additionalKey, instance } = currencyInstance;
    const feeProperties: FeeProperties = plainToInstance(FeeProperties, {
      id: "galachain",
      collection,
      category,
      type,
      additionalKey,
      instance
    });

    const { ctx, contract } = fixture(GalaChainFeeContract)
      .registeredUsers(users.testUser1)
      .savedState(feeProperties, currencyInstance, currencyClass, userBalance);

    const dto = await createValidDTO(FeeAuthorizationDto, {
      authority: users.testUser1.identityKey,
      quantity: authorizedFeeQuantity,
      uniqueKey: randomUUID()
    });

    const signedDto = dto
      .withOperation("asset-channel_basic-asset_GalaChainFee:AuthorizeFee")
      .signed(users.testUser1.privateKey);

    // When
    const response = await contract.AuthorizeFee(ctx, signedDto);

    // Then
    const { year, month, day } = txUnixTimeToDateIndexKeys(ctx.txUnixTime);
    const txId = ctx.stub.getTxID();
    const feeAuthorizationKey = FeeAuthorization.getStringKeyFromParts([
      users.testUser1.identityKey,
      year,
      month,
      day,
      txId
    ]);
    const resDto = plainToInstance(FeeAuthorizationResDto, {
      authority: dto.authority,
      quantity: dto.quantity,
      authorization: dto
        .withOperation("asset-channel_basic-asset_GalaChainFee:AuthorizeFee")
        .signed(users.testUser1.privateKey, false)
        .serialize(),
      feeAuthorizationKey: feeAuthorizationKey,
      created: ctx.txUnixTime,
      txId: txId
    });

    expect(response).toEqual(GalaChainResponse.Success(resDto));
  });

  it("should accept an authority spelled as the calling user's address", async () => {
    // Given
    const currencyInstance: TokenInstance = currency.tokenInstance();
    const currencyClass: TokenClass = currency.tokenClass();
    const userBalance: TokenBalance = currency.tokenBalance();
    const authorizedFeeQuantity = new BigNumber("100");

    const { collection, category, type, additionalKey, instance } = currencyInstance;
    const feeProperties: FeeProperties = plainToInstance(FeeProperties, {
      id: "galachain",
      collection,
      category,
      type,
      additionalKey,
      instance
    });

    const { ctx, contract } = fixture(GalaChainFeeContract)
      .registeredUsers(users.testUser1)
      .savedState(feeProperties, currencyInstance, currencyClass, userBalance);

    const dto = await createValidDTO(FeeAuthorizationDto, {
      authority: asValidUserRef(`eth|${users.testUser1.ethAddress}`),
      quantity: authorizedFeeQuantity,
      uniqueKey: randomUUID()
    });

    const signedDto = dto
      .withOperation("asset-channel_basic-asset_GalaChainFee:AuthorizeFee")
      .signed(users.testUser1.privateKey);

    // When
    const response = await contract.AuthorizeFee(ctx, signedDto);

    // Then
    const { year, month, day } = txUnixTimeToDateIndexKeys(ctx.txUnixTime);
    const txId = ctx.stub.getTxID();
    const feeAuthorizationKey = FeeAuthorization.getStringKeyFromParts([
      users.testUser1.identityKey,
      year,
      month,
      day,
      txId
    ]);
    const resDto = plainToInstance(FeeAuthorizationResDto, {
      authority: users.testUser1.identityKey,
      quantity: dto.quantity,
      authorization: dto
        .withOperation("asset-channel_basic-asset_GalaChainFee:AuthorizeFee")
        .signed(users.testUser1.privateKey, false)
        .serialize(),
      feeAuthorizationKey: feeAuthorizationKey,
      created: ctx.txUnixTime,
      txId: txId
    });

    expect(response).toEqual(GalaChainResponse.Success(resDto));
  });

  it("should record the declared destination channel on the authorization", async () => {
    // Given
    const currencyInstance: TokenInstance = currency.tokenInstance();
    const currencyClass: TokenClass = currency.tokenClass();
    const userBalance: TokenBalance = currency.tokenBalance();
    const authorizedFeeQuantity = new BigNumber("100");

    const { collection, category, type, additionalKey, instance } = currencyInstance;
    const feeProperties: FeeProperties = plainToInstance(FeeProperties, {
      id: "galachain",
      collection,
      category,
      type,
      additionalKey,
      instance
    });

    const { ctx, contract, getWrites } = fixture(GalaChainFeeContract)
      .registeredUsers(users.testUser1)
      .savedState(feeProperties, currencyInstance, currencyClass, userBalance);

    const dto = await createValidDTO(FeeAuthorizationDto, {
      authority: users.testUser1.identityKey,
      quantity: authorizedFeeQuantity,
      destinationChannel: "secondary-channel",
      uniqueKey: randomUUID()
    });

    const signedDto = dto
      .withOperation("asset-channel_basic-asset_GalaChainFee:AuthorizeFee")
      .signed(users.testUser1.privateKey);

    // When
    await contract.AuthorizeFee(ctx, signedDto);

    // Then
    const writes = getWrites();
    const recordKey = Object.keys(writes).find((key) => key.includes(FeeAuthorization.INDEX_KEY));
    const recorded = JSON.parse(writes[recordKey as string]);
    expect(recorded.destinationChannel).toEqual("secondary-channel");
  });

  it("should reject a second authorization for the same authority within one context", async () => {
    // Given
    const currencyInstance: TokenInstance = currency.tokenInstance();
    const currencyClass: TokenClass = currency.tokenClass();
    const userBalance: TokenBalance = currency.tokenBalance();
    const authorizedFeeQuantity = new BigNumber("100");

    const { collection, category, type, additionalKey, instance } = currencyInstance;
    const feeProperties: FeeProperties = plainToInstance(FeeProperties, {
      id: "galachain",
      collection,
      category,
      type,
      additionalKey,
      instance
    });

    const { ctx } = fixture(GalaChainFeeContract)
      .registeredUsers(users.testUser1)
      .callingUser(users.testUser1)
      .savedState(feeProperties, currencyInstance, currencyClass, userBalance);

    const firstDto = await createValidDTO(FeeAuthorizationDto, {
      authority: users.testUser1.identityKey,
      quantity: authorizedFeeQuantity,
      uniqueKey: randomUUID()
    });

    const secondDto = await createValidDTO(FeeAuthorizationDto, {
      authority: users.testUser1.identityKey,
      quantity: authorizedFeeQuantity,
      uniqueKey: randomUUID()
    });

    // When
    await authorizeFee(ctx, firstDto);
    const secondAuthorization = authorizeFee(ctx, secondDto);

    // Then
    await expect(secondAuthorization).rejects.toThrow(ConflictError);
  });

  it("propagates an authorization read failure instead of recording a second authorization", async () => {
    // Given an unparseable value stored under this transaction's authorization key
    const currencyInstance: TokenInstance = currency.tokenInstance();
    const currencyClass: TokenClass = currency.tokenClass();
    const userBalance: TokenBalance = currency.tokenBalance();
    const authorizedFeeQuantity = new BigNumber("100");

    const { collection, category, type, additionalKey, instance } = currencyInstance;
    const feeProperties: FeeProperties = plainToInstance(FeeProperties, {
      id: "galachain",
      collection,
      category,
      type,
      additionalKey,
      instance
    });

    const f = fixture(GalaChainFeeContract)
      .registeredUsers(users.testUser1)
      .savedState(feeProperties, currencyInstance, currencyClass, userBalance);

    const { year, month, day } = txUnixTimeToDateIndexKeys(f.ctx.txUnixTime);
    const txId = f.ctx.stub.getTxID();
    const authorizationCompositeKey = FeeAuthorization.getCompositeKeyFromParts(FeeAuthorization.INDEX_KEY, [
      users.testUser1.identityKey,
      year,
      month,
      day,
      txId
    ]);
    f.savedKVState({ key: authorizationCompositeKey, value: "not-a-valid-chain-object" });

    const dto = await createValidDTO(FeeAuthorizationDto, {
      authority: users.testUser1.identityKey,
      quantity: authorizedFeeQuantity,
      uniqueKey: randomUUID()
    });

    const signedDto = dto
      .withOperation("asset-channel_basic-asset_GalaChainFee:AuthorizeFee")
      .signed(users.testUser1.privateKey);

    // When
    const response = (await f.contract.AuthorizeFee(f.ctx, signedDto)) as {
      Status: GalaChainResponseType;
    };

    // Then
    expect(response.Status).toEqual(GalaChainResponseType.Error);
  });
});

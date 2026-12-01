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
  FeeAuthorizationDto,
  FeeVerificationDto,
  RegisterUserDto,
  UserAlias,
  asValidUserRef,
  createValidSubmitDTO,
  signatures
} from "@gala-chain/api";
import { TestChaincode, transactionErrorMessageContains, transactionSuccess } from "@gala-chain/test";
import BigNumber from "bignumber.js";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { PublicKeyContract } from "../contracts/PublicKeyContract";

const adminKey = process.env.DEV_ADMIN_PRIVATE_KEY as string;

describe("creditFeeBalance when the authority registers between credits", () => {
  it("rejects crediting the same authorization again after the authority registers", async () => {
    // Given
    const chaincode = new TestChaincode([GalaChainTokenContract, PublicKeyContract]);
    const user = signatures.genKeyPair();
    const ethAlias = asValidUserRef(`eth|${signatures.getEthAddress(user.publicKey)}`);
    const quantity = new BigNumber("100");
    const authorization = (
      await createValidSubmitDTO(FeeAuthorizationDto, { authority: ethAlias, quantity })
    ).signed(user.privateKey);

    const credit = async (uniqueKey: string) => {
      const dto = (
        await createValidSubmitDTO(FeeVerificationDto, {
          authorization: authorization.serialize(),
          authority: ethAlias,
          created: 1,
          txId: "burn-tx-1",
          quantity,
          feeAuthorizationKey: "burn-ref-1",
          uniqueKey
        })
      )
        .withOperation("asset-channel_basic-asset_GalaChainToken:CreditFeeBalance")
        .signed(adminKey);
      return chaincode.invoke("GalaChainToken:CreditFeeBalance", dto);
    };

    expect(await credit("credit-1")).toEqual(
      transactionSuccess(expect.objectContaining({ authority: ethAlias }))
    );

    const clientAlias = `client|fee-${Date.now()}` as UserAlias;
    const registration = (
      await createValidSubmitDTO(RegisterUserDto, { user: clientAlias, publicKey: user.publicKey })
    )
      .withOperation("asset-channel_basic-asset_PublicKeyContract:RegisterUser")
      .withPublicKeySignedBy(user.privateKey)
      .signed(adminKey);
    expect(await chaincode.invoke("PublicKeyContract:RegisterUser", registration)).toEqual(
      transactionSuccess()
    );

    // When
    const second = await credit("credit-2");

    // Then
    expect(second).toEqual(transactionErrorMessageContains("fee-authorization-proof"));
  });
});

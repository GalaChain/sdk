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
  FeeCodeSplitFormula,
  UpdatePublicKeyDto,
  UserAlias,
  createValidSubmitDTO,
  signatures
} from "@gala-chain/api";
import { fixture, users } from "@gala-chain/test";
import BigNumber from "bignumber.js";
import { plainToInstance } from "class-transformer";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { PublicKeyService } from "../services";
import { currency } from "../testdata/index";
import { GalaChainContext } from "../types";
import { splitFeeImmediatelyWithBurnAndTransfer } from "./splitFeeBurnAndTransfer";

function callingUserData(user: (typeof users)["testUser1"]) {
  return {
    alias: user.identityKey,
    ethAddress: user.ethAddress,
    roles: user.roles,
    signedBy: [user.identityKey],
    signatureQuorum: 1,
    allowedSigners: [user.identityKey],
    isMultisig: false
  };
}

async function rotateKeyOf(ctx: GalaChainContext, user: (typeof users)["testUser1"]) {
  const newKey = signatures.genKeyPair();
  const dto = (
    await createValidSubmitDTO(UpdatePublicKeyDto, {
      publicKey: newKey.publicKey,
      userAlias: user.identityKey
    })
  ).withPublicKeySignedBy(newKey.privateKey);
  ctx.callingUserData = callingUserData(user);
  await PublicKeyService.updatePublicKey(ctx, dto);
}

function formula(recipient: UserAlias) {
  return plainToInstance(FeeCodeSplitFormula, {
    feeCode: "test-fee",
    burnPercentage: 0,
    transferPercentages: [{ transferToUser: recipient, transferPercentage: 1 }]
  });
}

describe("splitFeeImmediatelyWithBurnAndTransfer with a recipient that rotated its key", () => {
  it("pays the stored alias with a warning when the stored eth| recipient registered and then rotated", async () => {
    // Given
    const { ctx } = fixture(GalaChainTokenContract)
      .registeredUsers(users.testUser1, users.testUser2)
      .savedState(currency.tokenClass(), currency.tokenInstance(), currency.tokenBalance());
    const storedRecipient = `eth|${users.testUser2.ethAddress}` as UserAlias;

    await rotateKeyOf(ctx, users.testUser2);
    ctx.resetCallingUser();
    ctx.callingUserData = callingUserData(users.testUser1);
    const warn = jest.spyOn(ctx.logger, "warn");

    // When
    const pay = splitFeeImmediatelyWithBurnAndTransfer(ctx, {
      feeCode: "test-fee",
      quantity: new BigNumber("100"),
      galaCurrencyKey: currency.tokenInstanceKey(),
      splitFormula: formula(storedRecipient)
    });

    // Then
    await expect(pay).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`Fee split recipient ${storedRecipient}`));
  });

  it("keeps paying when the recipient is stored as its client alias and rotated", async () => {
    // Given
    const { ctx } = fixture(GalaChainTokenContract)
      .registeredUsers(users.testUser1, users.testUser2)
      .savedState(currency.tokenClass(), currency.tokenInstance(), currency.tokenBalance());
    await rotateKeyOf(ctx, users.testUser2);

    ctx.resetCallingUser();
    ctx.callingUserData = callingUserData(users.testUser1);

    // When & Then
    await expect(
      splitFeeImmediatelyWithBurnAndTransfer(ctx, {
        feeCode: "test-fee",
        quantity: new BigNumber("100"),
        galaCurrencyKey: currency.tokenInstanceKey(),
        splitFormula: formula(users.testUser2.identityKey)
      })
    ).resolves.toBeUndefined();
  });

  it("keeps paying when the recipient is an unregistered eth| identity that rotated", async () => {
    // Given
    const { ctx } = fixture(GalaChainTokenContract)
      .registeredUsers(users.testUser1)
      .savedState(currency.tokenClass(), currency.tokenInstance(), currency.tokenBalance());
    const oldKey = signatures.genKeyPair();
    const oldAddress = signatures.getEthAddress(oldKey.publicKey);
    const ethAlias = `eth|${oldAddress}` as UserAlias;
    const newKey = signatures.genKeyPair();
    const dto = (
      await createValidSubmitDTO(UpdatePublicKeyDto, { publicKey: newKey.publicKey, userAlias: ethAlias })
    ).withPublicKeySignedBy(newKey.privateKey);
    ctx.callingUserData = {
      alias: ethAlias,
      ethAddress: oldAddress,
      roles: ["EVALUATE", "SUBMIT"],
      signedBy: [ethAlias],
      signatureQuorum: 1,
      allowedSigners: [ethAlias],
      isMultisig: false
    };
    await PublicKeyService.updatePublicKey(ctx, dto);

    ctx.resetCallingUser();
    ctx.callingUserData = callingUserData(users.testUser1);

    // When & Then
    await expect(
      splitFeeImmediatelyWithBurnAndTransfer(ctx, {
        feeCode: "test-fee",
        quantity: new BigNumber("100"),
        galaCurrencyKey: currency.tokenInstanceKey(),
        splitFormula: formula(ethAlias)
      })
    ).resolves.toBeUndefined();
  });
});

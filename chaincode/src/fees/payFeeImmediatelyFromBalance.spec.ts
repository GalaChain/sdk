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
  FeeProperties,
  TokenBalance,
  TokenBalanceTargets,
  UserAlias
} from "@gala-chain/api";
import { fixture, users } from "@gala-chain/test";
import BigNumber from "bignumber.js";
import { plainToInstance } from "class-transformer";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { currency } from "../testdata/index";
import { galaFeePropertiesIdentifier } from "./galaFeeProperties";
import { payFeeImmediatelyFromBalance } from "./payFeeImmediatelyFromBalance";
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

// A balance that only permits subtracts to the given recipient also blocks the burn target.
function balanceRestrictedTo(recipient: UserAlias): TokenBalance {
  const ownerBalance = currency.tokenBalance();
  ownerBalance.targets = new TokenBalanceTargets();
  ownerBalance.targets.allowed = [recipient];
  return ownerBalance;
}

describe("payFeeImmediatelyFromBalance", () => {
  it("should settle a transfer-only split without a burn when burn is restricted", async () => {
    // Given
    const ownerBalance = balanceRestrictedTo(users.testUser2.identityKey);
    const { ctx, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.testUser1, users.testUser2)
      .savedState(currency.tokenClass(), currency.tokenInstance(), ownerBalance);
    ctx.callingUserData = callingUserData(users.testUser1);

    const splitFormula = plainToInstance(FeeCodeSplitFormula, {
      feeCode: "test-fee",
      burnPercentage: 0,
      transferPercentages: [{ transferToUser: users.testUser2.identityKey, transferPercentage: 1 }]
    });

    // When
    const result = splitFeeImmediatelyWithBurnAndTransfer(ctx, {
      feeCode: "test-fee",
      quantity: new BigNumber("100"),
      galaCurrencyKey: currency.tokenInstanceKey(),
      splitFormula
    });

    // Then
    await expect(result).resolves.toBeUndefined();
    await ctx.stub.flushWrites();
    const writtenOwner = plainToInstance(
      TokenBalance,
      JSON.parse(getWrites()[ownerBalance.getCompositeKey()])
    );
    expect(writtenOwner.getQuantityTotal()).toEqual(new BigNumber("900"));
  });

  it("should pay a recipient stored as eth|<address> under the alias it registered later", async () => {
    // Given a formula whose recipient was stored as eth|<address> before the address registered
    const ownerBalance = currency.tokenBalance();
    const { ctx, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.testUser1, users.testUser2)
      .savedState(currency.tokenClass(), currency.tokenInstance(), ownerBalance);
    ctx.callingUserData = callingUserData(users.testUser1);

    const storedRecipient = `eth|${users.testUser2.ethAddress}` as UserAlias;
    expect(storedRecipient).not.toEqual(users.testUser2.identityKey);
    const splitFormula = plainToInstance(FeeCodeSplitFormula, {
      feeCode: "test-fee",
      burnPercentage: 0,
      transferPercentages: [{ transferToUser: storedRecipient, transferPercentage: 1 }]
    });

    // When
    await splitFeeImmediatelyWithBurnAndTransfer(ctx, {
      feeCode: "test-fee",
      quantity: new BigNumber("100"),
      galaCurrencyKey: currency.tokenInstanceKey(),
      splitFormula
    });

    // Then the share is credited to the registered alias, not to eth|<address>
    await ctx.stub.flushWrites();
    const writes = getWrites();
    const registeredKey = currency.tokenBalance((b) => ({ ...b, owner: users.testUser2.identityKey }));
    const storedKey = currency.tokenBalance((b) => ({ ...b, owner: storedRecipient }));
    expect(writes[storedKey.getCompositeKey()]).toBeUndefined();
    const credited = plainToInstance(TokenBalance, JSON.parse(writes[registeredKey.getCompositeKey()]));
    expect(credited.getQuantityTotal()).toEqual(new BigNumber("100"));
  });

  it("should not burn when the assessed fee quantity is zero and burn is restricted", async () => {
    // Given
    const ownerBalance = balanceRestrictedTo(users.testUser2.identityKey);
    const feeProperties = plainToInstance(FeeProperties, {
      id: galaFeePropertiesIdentifier,
      ...currency.tokenClassKeyPlain(),
      instance: new BigNumber(0)
    });
    const { ctx } = fixture(GalaChainTokenContract)
      .registeredUsers(users.testUser1, users.testUser2)
      .savedState(currency.tokenClass(), currency.tokenInstance(), ownerBalance, feeProperties);
    ctx.callingUserData = callingUserData(users.testUser1);

    // When
    const result = payFeeImmediatelyFromBalance(ctx, {
      feeCode: "zero-fee",
      quantity: new BigNumber("0")
    });

    // Then
    await expect(result).resolves.toBeUndefined();
  });
});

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
import { TokenAllowance, UserAlias } from "@gala-chain/api";
import { fixture, users } from "@gala-chain/test";
import BigNumber from "bignumber.js";
import { plainToInstance } from "class-transformer";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { mintToken } from "../mint/mintToken";
import { currency } from "../testdata/index";
import { transferToken } from "../transfer/transferToken";

describe("on-behalf subject given as an eth| reference to a registered user", () => {
  it("cleans up the user's own expired mint allowance when minting on its behalf", async () => {
    // Given
    const expired = plainToInstance(TokenAllowance, {
      ...currency.tokenAllowancePlain(1),
      expires: 2
    });
    const valid = plainToInstance(TokenAllowance, {
      ...currency.tokenAllowancePlain(3),
      quantity: new BigNumber("10")
    });
    const { ctx } = fixture(GalaChainTokenContract)
      .registeredUsers(users.admin)
      .callingUser(users.admin)
      .savedState(currency.tokenClass(), expired, valid)
      .savedRangeState([]);

    // When
    const minted = mintToken(ctx, {
      tokenClassKey: currency.tokenClassKey(),
      owner: users.admin.identityKey,
      quantity: new BigNumber("1"),
      authorizedOnBehalf: {
        callingOnBehalf: `eth|${users.admin.ethAddress}` as UserAlias,
        callingUser: users.admin.identityKey
      }
    });

    // Then
    await expect(minted).resolves.toHaveLength(1);
  });

  it("treats the owner as acting for itself when transferring", async () => {
    // Given
    const { ctx } = fixture(GalaChainTokenContract)
      .registeredUsers(users.testUser1, users.testUser2)
      .callingUser(users.testUser1)
      .savedState(currency.tokenClass(), currency.tokenInstance(), currency.tokenBalance());

    // When
    const transferred = transferToken(ctx, {
      from: users.testUser1.identityKey,
      to: users.testUser2.identityKey,
      tokenInstanceKey: currency.tokenInstanceKey(),
      quantity: new BigNumber("1"),
      allowancesToUse: [],
      authorizedOnBehalf: {
        callingOnBehalf: `eth|${users.testUser1.ethAddress}` as UserAlias,
        callingUser: users.testUser1.identityKey
      }
    });

    // Then
    await expect(transferred).resolves.toHaveLength(2);
  });
});

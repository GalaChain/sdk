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
import { TokenMintRequest } from "@gala-chain/api";
import { fixture, users } from "@gala-chain/test";
import BigNumber from "bignumber.js";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { currency } from "../testdata";
import { GalaChainContext } from "../types";
import { writeMintRequest } from "./writeMintRequest";

describe("writeMintRequest", () => {
  const tokenClassKey = currency.tokenClassKey();

  it("keeps per-requestor quantities when a later merge in the same transaction has a different requestor", async () => {
    // Given
    const { ctx } = fixture(GalaChainTokenContract)
      .registeredUsers(users.admin, users.testUser2)
      .savedState(currency.tokenClass())
      .savedRangeState([]);

    // When
    const first = await writeMintRequest(ctx as GalaChainContext, {
      tokenClassKey,
      callingUser: users.admin.identityKey,
      owner: users.testUser1.identityKey,
      quantity: new BigNumber("1")
    });
    const second = await writeMintRequest(ctx as GalaChainContext, {
      tokenClassKey,
      callingUser: users.testUser2.identityKey,
      owner: users.testUser1.identityKey,
      quantity: new BigNumber("2")
    });

    // Then
    expect(first.contributions).toBeUndefined();
    expect(second.id).toEqual(first.id);
    expect(second.requestor).toEqual(users.admin.identityKey);
    expect(second.quantity).toEqual(new BigNumber("3"));
    expect(second.contributions).toEqual([
      { requestor: users.admin.identityKey, quantity: new BigNumber("1") },
      { requestor: users.testUser2.identityKey, quantity: new BigNumber("2") }
    ]);
  });

  it("does not record contributions when every merge in the same transaction shares a requestor", async () => {
    // Given
    const { ctx } = fixture(GalaChainTokenContract)
      .registeredUsers(users.admin)
      .savedState(currency.tokenClass())
      .savedRangeState([]);

    // When
    await writeMintRequest(ctx as GalaChainContext, {
      tokenClassKey,
      callingUser: users.admin.identityKey,
      owner: users.testUser1.identityKey,
      quantity: new BigNumber("1")
    });
    const second = await writeMintRequest(ctx as GalaChainContext, {
      tokenClassKey,
      callingUser: users.admin.identityKey,
      owner: users.testUser1.identityKey,
      quantity: new BigNumber("2")
    });

    // Then
    expect(second.quantity).toEqual(new BigNumber("3"));
    expect(second.contributions).toBeUndefined();
  });

  it("coalesces per-requestor contributions instead of appending duplicate entries", async () => {
    // Given
    const { ctx } = fixture(GalaChainTokenContract)
      .registeredUsers(users.admin, users.testUser2)
      .savedState(currency.tokenClass())
      .savedRangeState([]);

    // When — three merges: admin, testUser2, then testUser2 again
    await writeMintRequest(ctx as GalaChainContext, {
      tokenClassKey,
      callingUser: users.admin.identityKey,
      owner: users.testUser1.identityKey,
      quantity: new BigNumber("1")
    });
    await writeMintRequest(ctx as GalaChainContext, {
      tokenClassKey,
      callingUser: users.testUser2.identityKey,
      owner: users.testUser1.identityKey,
      quantity: new BigNumber("2")
    });
    const third = await writeMintRequest(ctx as GalaChainContext, {
      tokenClassKey,
      callingUser: users.testUser2.identityKey,
      owner: users.testUser1.identityKey,
      quantity: new BigNumber("4")
    });

    // Then — testUser2's contributions are summed into one entry, not appended
    expect(third.quantity).toEqual(new BigNumber("7"));
    expect(third.contributions).toEqual([
      { requestor: users.admin.identityKey, quantity: new BigNumber("1") },
      { requestor: users.testUser2.identityKey, quantity: new BigNumber("6") }
    ]);
  });

  it("instance of TokenMintRequest returned from a merge is still a valid TokenMintRequest", async () => {
    // Given
    const { ctx } = fixture(GalaChainTokenContract)
      .registeredUsers(users.admin, users.testUser2)
      .savedState(currency.tokenClass())
      .savedRangeState([]);

    // When
    await writeMintRequest(ctx as GalaChainContext, {
      tokenClassKey,
      callingUser: users.admin.identityKey,
      owner: users.testUser1.identityKey,
      quantity: new BigNumber("1")
    });
    const second = await writeMintRequest(ctx as GalaChainContext, {
      tokenClassKey,
      callingUser: users.testUser2.identityKey,
      owner: users.testUser1.identityKey,
      quantity: new BigNumber("2")
    });

    // Then
    expect(second).toBeInstanceOf(TokenMintRequest);
    await expect(second.validate()).resolves.toEqual([]);
  });
});

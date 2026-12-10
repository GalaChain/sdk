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
  GalaChainResponse,
  RequestTokenSwapDto,
  TerminateTokenSwapDto,
  TokenBalance,
  TokenSwapRequest,
  createValidSubmitDTO
} from "@gala-chain/api";
import { fixture, users, writesMap } from "@gala-chain/test";
import BigNumber from "bignumber.js";
import { plainToInstance } from "class-transformer";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { currency } from "../testdata/index";

describe("TerminateTokenSwap", () => {
  test("releases only the swap's own hold when a same-name hold has a different lock authority", async () => {
    // Given
    const currencyClass = currency.tokenClass();
    const currencyInstance = currency.tokenInstance();
    const currencyInstanceKey = currency.tokenInstanceKey();

    const offeredQuantity = new BigNumber("100");

    // offeredBy is a token class authority, so the termination unlock must not fall back
    // to the authority bypass and release an unrelated same-name hold.
    const swap = plainToInstance(TokenSwapRequest, {
      created: 1,
      txid: "test-terminate-tx-id",
      offered: [{ tokenInstance: currencyInstanceKey, quantity: offeredQuantity }],
      wanted: [{ tokenInstance: currencyInstanceKey, quantity: new BigNumber("1") }],
      offeredBy: users.admin.identityKey,
      offeredTo: users.testUser2.identityKey,
      fillIds: [],
      uses: new BigNumber("1"),
      usesSpent: new BigNumber("0"),
      expires: 0
    });
    swap.swapRequestId = swap.getCompositeKey();

    // A foreign-authority hold carries the same name but expires earlier, so it sorts first.
    const foreignHold = {
      createdBy: users.testUser1.identityKey,
      lockAuthority: users.testUser1.identityKey,
      instanceId: currencyInstance.instance,
      quantity: offeredQuantity,
      name: swap.swapRequestId,
      created: 1,
      expires: 9999999999999
    };

    // The swap's own reservation is held under the offerer's lock authority.
    const swapHold = {
      createdBy: users.admin.identityKey,
      lockAuthority: users.admin.identityKey,
      instanceId: currencyInstance.instance,
      quantity: offeredQuantity,
      name: swap.swapRequestId,
      created: 1,
      expires: 0
    };

    const balance = plainToInstance(TokenBalance, {
      ...currency.tokenBalance(),
      owner: users.admin.identityKey,
      quantity: new BigNumber("200"),
      lockedHolds: [foreignHold, swapHold]
    });

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.admin)
      .savedState(currencyClass, currencyInstance, swap, balance);

    const dto = (
      await createValidSubmitDTO(TerminateTokenSwapDto, {
        swapRequestId: swap.getCompositeKey()
      })
    )
      .withOperation("asset-channel_basic-asset_GalaChainToken:TerminateTokenSwap")
      .signed(users.admin.privateKey);

    // When
    const response = await contract.TerminateTokenSwap(ctx, dto);

    // Then
    const terminatedSwap = plainToInstance(TokenSwapRequest, { ...swap, expires: ctx.txUnixTime });
    const balanceAfter = plainToInstance(TokenBalance, {
      ...balance,
      lockedHolds: [foreignHold]
    });

    expect(response).toEqual(GalaChainResponse.Success(terminatedSwap));
    expect(getWrites()).toEqual(writesMap(balanceAfter, terminatedSwap));
  });

  test("terminates a stored swap with more legs than a new request may carry", async () => {
    // Given
    const currencyClass = currency.tokenClass();
    const currencyInstance = currency.tokenInstance();
    const currencyInstanceKey = currency.tokenInstanceKey();
    const offeredQuantity = new BigNumber("100");

    const wanted = Array.from({ length: RequestTokenSwapDto.MAX_LEGS_PER_SIDE + 1 }, () => ({
      tokenInstance: currencyInstanceKey,
      quantity: new BigNumber("1")
    }));

    const swap = plainToInstance(TokenSwapRequest, {
      created: 1,
      txid: "test-terminate-many-legs",
      offered: [{ tokenInstance: currencyInstanceKey, quantity: offeredQuantity }],
      wanted,
      offeredBy: users.testUser1.identityKey,
      fillIds: [],
      uses: new BigNumber("1"),
      usesSpent: new BigNumber("0"),
      expires: 0
    });
    swap.swapRequestId = swap.getCompositeKey();

    const balance = plainToInstance(TokenBalance, {
      ...currency.tokenBalance(),
      owner: users.testUser1.identityKey,
      quantity: new BigNumber("200"),
      lockedHolds: [
        {
          createdBy: users.testUser1.identityKey,
          lockAuthority: users.testUser1.identityKey,
          instanceId: currencyInstance.instance,
          quantity: offeredQuantity,
          name: swap.swapRequestId,
          created: 1,
          expires: 0
        }
      ]
    });

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.testUser1)
      .savedState(currencyClass, currencyInstance, swap, balance);

    const dto = (await createValidSubmitDTO(TerminateTokenSwapDto, { swapRequestId: swap.swapRequestId }))
      .withOperation("asset-channel_basic-asset_GalaChainToken:TerminateTokenSwap")
      .signed(users.testUser1.privateKey);

    // When
    const response = await contract.TerminateTokenSwap(ctx, dto);

    // Then
    const terminatedSwap = plainToInstance(TokenSwapRequest, { ...swap, expires: ctx.txUnixTime });
    const balanceAfter = plainToInstance(TokenBalance, { ...balance, lockedHolds: [] });

    expect(response).toEqual(GalaChainResponse.Success(terminatedSwap));
    expect(getWrites()).toEqual(writesMap(balanceAfter, terminatedSwap));
  });
});

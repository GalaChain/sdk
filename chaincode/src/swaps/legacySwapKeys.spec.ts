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
import { TokenBalance, TokenInstanceQuantity, TokenSwapRequest } from "@gala-chain/api";
import { fixture, users } from "@gala-chain/test";
import BigNumber from "bignumber.js";
import { plainToInstance } from "class-transformer";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { currency } from "../testdata";
import { ObjectKeyMismatchError, putChainObjectAtKey } from "../utils";
import { ensureTokenSwapIndexing } from "./ensureTokenSwapIndexing";
import { fillTokenSwap } from "./fillTokenSwap";
import { terminateTokenSwap } from "./terminateTokenSwap";

function leg(quantity: string): TokenInstanceQuantity {
  return plainToInstance(TokenInstanceQuantity, {
    tokenInstance: currency.tokenInstanceKey(),
    quantity: new BigNumber(quantity)
  });
}

// A swap stored under a key that differs from the key its fields produce today,
// as a record written before the key derivation changed would be.
function legacySwap(opts: { withId: boolean; uses?: string }) {
  const swap = plainToInstance(TokenSwapRequest, {
    created: 1,
    txid: "legacy-tx-id",
    offered: [leg("1")],
    wanted: [leg("1")],
    offeredBy: users.testUser1.identityKey,
    offeredTo: users.testUser2.identityKey,
    fillIds: [],
    uses: new BigNumber(opts.uses ?? "2"),
    usesSpent: new BigNumber("0"),
    expires: 0
  });
  const storedKey = TokenSwapRequest.getCompositeKeyFromParts(TokenSwapRequest.INDEX_KEY, [
    `${swap.created}`,
    swap.txid,
    "legacy-ordinal"
  ]);
  if (opts.withId) {
    swap.swapRequestId = storedKey;
  }
  return { swap, storedKey, recomputedKey: swap.getCompositeKey() };
}

function offererBalance(holdName: string, quantity: string) {
  return plainToInstance(TokenBalance, {
    ...currency.tokenBalance(),
    lockedHolds: [
      {
        createdBy: users.testUser1.identityKey,
        lockAuthority: users.testUser1.identityKey,
        instanceId: currency.tokenInstanceKey().instance,
        quantity: new BigNumber(quantity),
        name: holdName,
        created: 1,
        expires: 0
      }
    ]
  });
}

describe("swaps stored under a legacy key", () => {
  it("persists a backfilled request id at the key the swap is stored under", async () => {
    // Given
    const { swap, storedKey, recomputedKey } = legacySwap({ withId: false });
    expect(storedKey).not.toEqual(recomputedKey);
    const { ctx, getWrites } = fixture(GalaChainTokenContract).savedKVState({
      key: storedKey,
      value: swap.serialize()
    });

    // When
    await ensureTokenSwapIndexing(ctx, { swapRequestIds: [storedKey] });
    await ctx.stub.flushWrites();

    // Then
    const writes = getWrites();
    expect(writes[recomputedKey]).toBeUndefined();
    const saved = TokenSwapRequest.deserialize(TokenSwapRequest, writes[storedKey]);
    expect(saved.swapRequestId).toEqual(storedKey);
  });

  it("terminates by releasing the hold named with the stored key and saving at that key", async () => {
    // Given
    const { swap, storedKey, recomputedKey } = legacySwap({ withId: false, uses: "1" });
    const balance = offererBalance(storedKey, "1");
    const { ctx, getWrites } = fixture(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(currency.tokenClass(), currency.tokenInstance(), balance)
      .savedKVState({ key: storedKey, value: swap.serialize() });

    // When
    const terminated = await terminateTokenSwap(ctx, storedKey);
    await ctx.stub.flushWrites();

    // Then
    const writes = getWrites();
    expect(writes[recomputedKey]).toBeUndefined();
    const saved = TokenSwapRequest.deserialize(TokenSwapRequest, writes[storedKey]);
    expect(saved.expires).toEqual(ctx.txUnixTime);
    expect(saved.swapRequestId).toEqual(storedKey);
    expect(terminated.swapRequestId).toEqual(storedKey);
    const balanceAfter = TokenBalance.deserialize(TokenBalance, writes[balance.getCompositeKey()]);
    expect(balanceAfter.getUnexpiredLockedHolds(ctx.txUnixTime)).toEqual([]);
  });

  it("fills and saves the updated swap at the key it is stored under", async () => {
    // Given
    const { swap, storedKey, recomputedKey } = legacySwap({ withId: true });
    const offeredBalance = offererBalance(storedKey, "2");
    const wantedBalance = plainToInstance(TokenBalance, {
      ...currency.tokenBalance(),
      owner: users.testUser2.identityKey,
      quantity: new BigNumber("2"),
      lockedHolds: []
    });
    const { ctx, getWrites } = fixture(GalaChainTokenContract)
      .callingUser(users.testUser2)
      .savedState(currency.tokenClass(), currency.tokenInstance(), offeredBalance, wantedBalance)
      .savedKVState({ key: storedKey, value: swap.serialize() });

    // When
    await fillTokenSwap(ctx, {
      swapRequestId: storedKey,
      filledBy: users.testUser2.identityKey,
      uses: new BigNumber("1")
    });
    await ctx.stub.flushWrites();

    // Then
    const writes = getWrites();
    expect(writes[recomputedKey]).toBeUndefined();
    const saved = TokenSwapRequest.deserialize(TokenSwapRequest, writes[storedKey]);
    expect(saved.usesSpent).toEqual(new BigNumber("1"));
  });

  it("refuses to write a record at a key outside its own namespace", async () => {
    // Given
    const { swap } = legacySwap({ withId: true });
    const otherTypeKey = currency.tokenBalance().getCompositeKey();
    const { ctx } = fixture(GalaChainTokenContract);

    // When
    const result = putChainObjectAtKey(ctx, otherTypeKey, swap);

    // Then
    await expect(result).rejects.toThrow(ObjectKeyMismatchError);
  });
});

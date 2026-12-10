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
  ChainObject,
  TokenInstanceQuantity,
  TokenSwapRequest,
  TokenSwapRequestInstanceOffered,
  TokenSwapRequestInstanceWanted,
  TokenSwapRequestOfferedBy
} from "@gala-chain/api";
import { fixture, users } from "@gala-chain/test";
import BigNumber from "bignumber.js";
import { plainToInstance } from "class-transformer";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { currency, nft } from "../testdata";
import { cleanTokenSwaps } from "./cleanExpiredSwaps";

function swapWithUses(uses: string, usesSpent: string): TokenSwapRequest {
  const offered = plainToInstance(TokenInstanceQuantity, {
    tokenInstance: nft.tokenInstance1Key(),
    quantity: new BigNumber("1")
  });
  const wanted = plainToInstance(TokenInstanceQuantity, {
    tokenInstance: currency.tokenInstanceKey(),
    quantity: new BigNumber("1")
  });
  const swap = plainToInstance(TokenSwapRequest, {
    created: 1,
    txid: `tx-${uses}-${usesSpent}`,
    offered: [offered],
    wanted: [wanted],
    offeredBy: users.testUser1.identityKey,
    fillIds: [],
    uses: new BigNumber(uses),
    usesSpent: new BigNumber(usesSpent),
    expires: 0
  });
  swap.swapRequestId = swap.getCompositeKey();
  return swap;
}

function indexesFor(swap: TokenSwapRequest) {
  const offeredInstance = swap.offered[0].tokenInstance;
  const wantedInstance = swap.wanted[0].tokenInstance;
  return [
    plainToInstance(TokenSwapRequestOfferedBy, {
      offeredBy: swap.offeredBy,
      swapRequestId: swap.swapRequestId
    }),
    plainToInstance(TokenSwapRequestInstanceOffered, {
      ...offeredInstance,
      swapRequestId: swap.swapRequestId
    }),
    plainToInstance(TokenSwapRequestInstanceWanted, {
      ...wantedInstance,
      swapRequestId: swap.swapRequestId
    })
  ];
}

describe("cleanTokenSwaps use comparison", () => {
  it.each([
    ["10", "2"],
    ["100", "20"]
  ])("keeps an active swap when uses=%s and usesSpent=%s", async (uses, usesSpent) => {
    const swap = swapWithUses(uses, usesSpent);
    const { ctx, getWrites } = fixture(GalaChainTokenContract).savedState(swap);

    const response = await cleanTokenSwaps(ctx, {});

    expect(response.deletes).toEqual([]);
    expect(getWrites()).toEqual({});
  });

  it("deletes a swap whose uses are numerically spent", async () => {
    const swap = swapWithUses("9", "10");
    const indexes = indexesFor(swap);
    const { ctx } = fixture(GalaChainTokenContract).savedState(swap, ...indexes);

    const response = await cleanTokenSwaps(ctx, {});

    expect(response.deletes.map((deleted) => deleted.swapRequestId)).toEqual([swap.swapRequestId]);
  });

  it("deletes a legacy swap that has no stored request id", async () => {
    // Given
    const swap = swapWithUses("1", "1");
    const indexes = indexesFor(swap); // indexed under the swap's own key
    swap.swapRequestId = ""; // legacy record stored without an id
    const { ctx, getWrites } = fixture(GalaChainTokenContract).savedState(swap, ...indexes);

    // When
    const response = await cleanTokenSwaps(ctx, {});

    // Then
    expect(response.deletes).toHaveLength(1);
    await ctx.stub.flushWrites();
    const deletedKeys = [swap, ...indexes].map((o) => o.getCompositeKey());
    expect(Object.keys(getWrites()).sort()).toEqual(deletedKeys.sort());
  });

  it("deletes the instance index of a leg whose instance id is too large for plain toString", async () => {
    // Given
    const swap = swapWithUses("1", "1");
    swap.offered[0].tokenInstance.instance = new BigNumber("1e21");
    const indexes = indexesFor(swap);
    const { ctx, getWrites } = fixture(GalaChainTokenContract).savedState(swap, ...indexes);

    // When
    await cleanTokenSwaps(ctx, {});
    await ctx.stub.flushWrites();

    // Then
    const deletedKeys = [swap, ...indexes].map((o) => o.getCompositeKey());
    expect(Object.keys(getWrites()).sort()).toEqual(deletedKeys.sort());
  });

  it("deletes a legacy swap at the key it is stored under, not the key its fields produce", async () => {
    // Given
    const legacy = swapWithUses("1", "1");
    legacy.swapRequestId = "";
    const legacyKey = ChainObject.getCompositeKeyFromParts(TokenSwapRequest.INDEX_KEY, [
      `${legacy.created}`,
      "legacy-key-format",
      legacy.txid
    ]);
    // A live swap that occupies the key the legacy record's fields produce today
    const sibling = swapWithUses("5", "0");
    sibling.txid = legacy.txid;
    sibling.swapRequestId = sibling.getCompositeKey();
    expect(sibling.getCompositeKey()).toEqual(legacy.getCompositeKey());

    const { ctx, getWrites } = fixture(GalaChainTokenContract)
      .savedKVState({ key: legacyKey, value: legacy.serialize() })
      .savedState(sibling);

    // When
    await cleanTokenSwaps(ctx, { swapRequestIds: [legacyKey] });
    await ctx.stub.flushWrites();

    // Then
    expect(Object.keys(getWrites())).toContain(legacyKey);
    expect(Object.keys(getWrites())).not.toContain(sibling.getCompositeKey());
  });

  it("keeps cleaning other swaps when one record cannot be deindexed and reports it as skipped", async () => {
    // Given
    const good = swapWithUses("1", "1");
    const malformed = swapWithUses("2", "2");
    malformed.txid = ""; // no usable key: deindexing this record fails
    malformed.swapRequestId = "";
    const { ctx } = fixture(GalaChainTokenContract).savedState(good, ...indexesFor(good), malformed);

    // When
    const response = await cleanTokenSwaps(ctx, {});

    // Then
    expect(response.deletes.map((deleted) => deleted.swapRequestId)).toEqual([good.swapRequestId]);
    expect(response.skipped.map((s) => s.getCompositeKey())).toEqual([malformed.getCompositeKey()]);
  });

  it("rethrows a deindex failure that is not a malformed legacy record", async () => {
    // Given
    const swap = swapWithUses("1", "1");
    const { ctx } = fixture(GalaChainTokenContract).savedState(swap, ...indexesFor(swap));
    const boom = new Error("world state unavailable");
    jest.spyOn(ctx.stub, "getCachedState").mockRejectedValueOnce(boom);

    // When & Then
    await expect(cleanTokenSwaps(ctx, {})).rejects.toThrow(boom);
  });

  it("deletes an expired swap that lists the same token twice", async () => {
    // Given
    const swap = swapWithUses("1", "1");
    swap.offered = [swap.offered[0], swap.offered[0]];
    const other = swapWithUses("2", "2");
    const { ctx, getWrites } = fixture(GalaChainTokenContract).savedState(
      swap,
      ...indexesFor(swap),
      other,
      ...indexesFor(other)
    );

    // When
    const response = await cleanTokenSwaps(ctx, {});

    // Then
    expect(response.deletes.map((deleted) => deleted.swapRequestId).sort()).toEqual(
      [swap.swapRequestId, other.swapRequestId].sort()
    );
    const deletedKeys = [swap, ...indexesFor(swap), other, ...indexesFor(other)].map((o) =>
      o.getCompositeKey()
    );
    await ctx.stub.flushWrites();
    expect(Object.keys(getWrites()).sort()).toEqual(deletedKeys.sort());
  });
});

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
  TokenSwapRequestOfferedBy
} from "@gala-chain/api";
import { fixture, users } from "@gala-chain/test";
import BigNumber from "bignumber.js";
import { plainToInstance } from "class-transformer";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { currency, nft } from "../testdata";
import { fetchTokenSwapsByInstanceOffered } from "./fetchTokenSwapsByInstance";
import { fetchTokenSwapsOfferedByUser } from "./fetchTokenSwapsByOfferedUser";

function leg(tokenInstance: object, quantity: string): TokenInstanceQuantity {
  return plainToInstance(TokenInstanceQuantity, {
    tokenInstance,
    quantity: new BigNumber(quantity)
  });
}

function swapOfferingCurrency(created: number): TokenSwapRequest {
  const swap = plainToInstance(TokenSwapRequest, {
    created,
    txid: `tx-${created}`,
    offered: [leg(currency.tokenInstanceKey(), "1")],
    wanted: [leg(nft.tokenInstance1Key(), "1")],
    offeredBy: users.testUser1.identityKey,
    fillIds: [],
    uses: new BigNumber("1"),
    usesSpent: new BigNumber("0"),
    expires: 0
  });
  swap.swapRequestId = swap.getCompositeKey();
  return swap;
}

// Emulates a Fabric paginated query that still has records on a following page,
// so the returned bookmark is a non-empty continuation cursor.
function pagedResponse(records: ChainObject[], bookmark: string) {
  const kvs = records.map((record) => ({ key: "k", value: Buffer.from(record.serialize()) }));
  return {
    async *[Symbol.asyncIterator]() {
      for (const kv of kvs) {
        yield kv;
      }
    },
    then(resolve: (value: { metadata: { bookmark: string; fetchedRecordsCount: number } }) => void) {
      resolve({ metadata: { bookmark, fetchedRecordsCount: kvs.length } });
    }
  };
}

describe("swap pagination cursor property", () => {
  it("returns the continuation cursor on the declared nextPageBookmark property for offered instances", async () => {
    // Given - an offered-instance query reports that more results remain
    const swap = swapOfferingCurrency(1_000);
    const index = plainToInstance(TokenSwapRequestInstanceOffered, {
      ...currency.tokenInstanceKey(),
      swapRequestId: swap.swapRequestId
    });
    const { ctx } = fixture(GalaChainTokenContract).savedState(currency.tokenClass(), nft.tokenClass(), swap);
    jest
      .spyOn(ctx.stub, "getStateByPartialCompositeKeyWithPagination")
      .mockReturnValue(pagedResponse([index], "page-2-cursor") as never);

    // When
    const instanceKey = currency.tokenInstanceKey();
    const response = await fetchTokenSwapsByInstanceOffered(ctx, {
      collection: instanceKey.collection,
      category: instanceKey.category,
      type: instanceKey.type,
      additionalKey: instanceKey.additionalKey,
      instance: instanceKey.instance.toString(),
      limit: 1
    });

    // Then - a DTO-following client finds the cursor under the declared property only
    expect(response.results).toHaveLength(1);
    expect(response.nextPageBookmark).toEqual("page-2-cursor");
    expect(response).not.toHaveProperty("nextPageBookMark");
  });

  it("returns the cursor on the declared property when no offered instances match", async () => {
    // Given - the offered-instance query yields no index records but a cursor remains
    const { ctx } = fixture(GalaChainTokenContract);
    jest
      .spyOn(ctx.stub, "getStateByPartialCompositeKeyWithPagination")
      .mockReturnValue(pagedResponse([], "page-2-cursor") as never);

    // When
    const response = await fetchTokenSwapsByInstanceOffered(ctx, {
      collection: "Missing",
      limit: 1
    });

    // Then
    expect(response.results).toHaveLength(0);
    expect(response.nextPageBookmark).toEqual("page-2-cursor");
    expect(response).not.toHaveProperty("nextPageBookMark");
  });

  it("deduplicates swapRequestId within a single page of offered-instance rows", async () => {
    // Given - one swap offers two legs of the same class, producing two index rows on one page
    const swap = swapOfferingCurrency(1_000);
    const instanceKey = currency.tokenInstanceKey();
    const leg1 = plainToInstance(TokenSwapRequestInstanceOffered, {
      ...instanceKey,
      instance: "0",
      swapRequestId: swap.swapRequestId
    });
    const leg2 = plainToInstance(TokenSwapRequestInstanceOffered, {
      ...instanceKey,
      instance: "1",
      swapRequestId: swap.swapRequestId
    });
    const { ctx } = fixture(GalaChainTokenContract).savedState(currency.tokenClass(), nft.tokenClass(), swap);
    jest
      .spyOn(ctx.stub, "getStateByPartialCompositeKeyWithPagination")
      .mockReturnValue(pagedResponse([leg1, leg2], "") as never);

    // When
    const response = await fetchTokenSwapsByInstanceOffered(ctx, {
      collection: instanceKey.collection,
      category: instanceKey.category,
      type: instanceKey.type,
      additionalKey: instanceKey.additionalKey,
      limit: 10
    });

    // Then - the two rows collapse to a single swap result
    expect(response.results).toHaveLength(1);
    expect(response.results[0].swapRequestId).toEqual(swap.swapRequestId);
  });

  it("returns the same swap on consecutive pages when its legs straddle a page boundary", async () => {
    // Given - the same swap is indexed under separate pages, so each page carries one of its legs
    const swap = swapOfferingCurrency(1_000);
    const instanceKey = currency.tokenInstanceKey();
    const makeLeg = (instance: string) =>
      plainToInstance(TokenSwapRequestInstanceOffered, {
        ...instanceKey,
        instance,
        swapRequestId: swap.swapRequestId
      });
    const { ctx } = fixture(GalaChainTokenContract).savedState(currency.tokenClass(), nft.tokenClass(), swap);
    const spy = jest.spyOn(ctx.stub, "getStateByPartialCompositeKeyWithPagination");

    const query = {
      collection: instanceKey.collection,
      category: instanceKey.category,
      type: instanceKey.type,
      additionalKey: instanceKey.additionalKey,
      limit: 1
    };

    // When - two pages are read in sequence
    spy.mockReturnValueOnce(pagedResponse([makeLeg("0")], "page-2-cursor") as never);
    const page1 = await fetchTokenSwapsByInstanceOffered(ctx, query);
    spy.mockReturnValueOnce(pagedResponse([makeLeg("1")], "") as never);
    const page2 = await fetchTokenSwapsByInstanceOffered(ctx, { ...query, bookmark: page1.nextPageBookmark });

    // Then - the swap appears on both pages, so callers must deduplicate across pages by swapRequestId
    expect(page1.results.map((r) => r.swapRequestId)).toEqual([swap.swapRequestId]);
    expect(page2.results.map((r) => r.swapRequestId)).toEqual([swap.swapRequestId]);
  });

  it("returns the continuation cursor on the declared property for swaps offered by a user", async () => {
    // Given - an offered-by-user query reports that more results remain
    const swap = swapOfferingCurrency(1_000);
    const index = plainToInstance(TokenSwapRequestOfferedBy, {
      offeredBy: users.testUser1.identityKey,
      swapRequestId: swap.swapRequestId
    });
    const { ctx } = fixture(GalaChainTokenContract).savedState(currency.tokenClass(), nft.tokenClass(), swap);
    jest
      .spyOn(ctx.stub, "getStateByPartialCompositeKeyWithPagination")
      .mockReturnValue(pagedResponse([index], "page-2-cursor") as never);

    // When
    const response = await fetchTokenSwapsOfferedByUser(ctx, {
      user: users.testUser1.identityKey,
      limit: 1
    });

    // Then
    expect(response.results).toHaveLength(1);
    expect(response.nextPageBookmark).toEqual("page-2-cursor");
    expect(response).not.toHaveProperty("nextPageBookMark");
  });
});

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
import { TokenSwapRequest } from "@gala-chain/api";
import { fixture } from "@gala-chain/test";
import { plainToInstance } from "class-transformer";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { GalaChainContext } from "../types";
import { reserveDistinctOrdinal } from "./reserveDistinctOrdinal";

function makeSwapRequest(created: number, txid: string): TokenSwapRequest {
  return plainToInstance(TokenSwapRequest, { created, txid });
}

describe("reserveDistinctOrdinal", () => {
  it("assigns distinct ordinals to two records sharing the same base key within one context", async () => {
    // Given
    const { ctx } = fixture(GalaChainTokenContract);
    const first = makeSwapRequest(1000, "tx-1");
    const second = makeSwapRequest(1000, "tx-1");

    // When
    await reserveDistinctOrdinal(ctx as GalaChainContext, first, "requestOrdinal");
    await reserveDistinctOrdinal(ctx as GalaChainContext, second, "requestOrdinal");

    // Then — first gets ordinal 0 (unset), second gets ordinal 1
    expect(first.requestOrdinal).toBeUndefined();
    expect(second.requestOrdinal).toEqual("1");
    expect(first.getCompositeKey()).not.toEqual(second.getCompositeKey());
  });

  it("does not collide with keys already in the write-set", async () => {
    // Given
    const { ctx } = fixture(GalaChainTokenContract);
    const existing = makeSwapRequest(2000, "tx-2");
    const compositeKey = existing.getCompositeKey();

    // Simulate a prior write for the base key
    jest.spyOn(ctx.stub, "getWrites").mockReturnValue({ [compositeKey]: Buffer.from("{}") });

    const record = makeSwapRequest(2000, "tx-2");

    // When
    await reserveDistinctOrdinal(ctx as GalaChainContext, record, "requestOrdinal");

    // Then — skips ordinal 0 (occupied in write-set), takes ordinal 1
    expect(record.requestOrdinal).toEqual("1");
  });

  it("three concurrent reservations each get a unique ordinal", async () => {
    // Given
    const { ctx } = fixture(GalaChainTokenContract);
    const records = [
      makeSwapRequest(3000, "tx-3"),
      makeSwapRequest(3000, "tx-3"),
      makeSwapRequest(3000, "tx-3")
    ];

    // When
    for (const r of records) {
      await reserveDistinctOrdinal(ctx as GalaChainContext, r, "requestOrdinal");
    }

    // Then
    expect(records[0].requestOrdinal).toBeUndefined();
    expect(records[1].requestOrdinal).toEqual("1");
    expect(records[2].requestOrdinal).toEqual("2");
    const keys = records.map((r) => r.getCompositeKey());
    expect(new Set(keys).size).toEqual(3);
  });
});

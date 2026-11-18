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
import { FetchMintRequestsDto, TokenMintRequest, TokenMintStatus, UserAlias } from "@gala-chain/api";
import { fixture, users } from "@gala-chain/test";
import BigNumber from "bignumber.js";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { currency } from "../testdata";
import { GalaChainContext } from "../types";
import { generateInverseTimeKey } from "../utils";
import { mintRequestsByTimeRange } from "./fetchMintRequests";

describe("mintRequestsByTimeRange", () => {
  const tokenClassKey = currency.tokenClassKey();

  const mintRequest = (created: number, owner: UserAlias): TokenMintRequest => {
    const request = new TokenMintRequest();
    request.collection = tokenClassKey.collection;
    request.category = tokenClassKey.category;
    request.type = tokenClassKey.type;
    request.additionalKey = tokenClassKey.additionalKey;
    request.timeKey = generateInverseTimeKey(created);
    request.totalKnownMintsCount = new BigNumber(0);
    request.requestor = owner;
    request.owner = owner;
    request.created = created;
    request.quantity = new BigNumber(1);
    request.state = TokenMintStatus.Unknown;
    request.id = `request-${created}`;
    request.epoch = "0";
    return request;
  };

  it("returns every request when the range holds at most the supplied limit", async () => {
    // Given
    const requests = [1000, 2000, 3000].map((created) => mintRequest(created, users.testUser1.identityKey));
    const { ctx } = fixture(GalaChainTokenContract).savedRangeState(requests);

    // When
    const results = await mintRequestsByTimeRange(ctx as GalaChainContext, tokenClassKey, 0, 6000, 3);

    // Then
    expect(results.map((r) => r.created)).toEqual([1000, 2000, 3000]);
  });

  it("returns every request when no limit is supplied and the default is not exceeded", async () => {
    // Given
    const requests = [1000, 2000, 3000].map((created) => mintRequest(created, users.testUser1.identityKey));
    const { ctx } = fixture(GalaChainTokenContract).savedRangeState(requests);

    // When
    const results = await mintRequestsByTimeRange(ctx as GalaChainContext, tokenClassKey, 0, 6000);

    // Then
    expect(results.map((r) => r.created)).toEqual([1000, 2000, 3000]);
  });

  it("fails when the time range holds more requests than the limit", async () => {
    // Given
    const requests = [1000, 2000, 3000, 4000, 5000].map((created) =>
      mintRequest(created, users.testUser1.identityKey)
    );
    const { ctx } = fixture(GalaChainTokenContract).savedRangeState(requests);

    // When & Then
    await expect(mintRequestsByTimeRange(ctx as GalaChainContext, tokenClassKey, 0, 6000, 2)).rejects.toThrow(
      "The requested time range holds more than 2 mint requests"
    );
  });

  it("rejects a limit above the permitted maximum", async () => {
    // Given
    const { ctx } = fixture(GalaChainTokenContract).savedRangeState([]);

    // When & Then
    await expect(
      mintRequestsByTimeRange(
        ctx as GalaChainContext,
        tokenClassKey,
        0,
        6000,
        FetchMintRequestsDto.MAX_LIMIT + 1
      )
    ).rejects.toThrow(`${FetchMintRequestsDto.MAX_LIMIT} is the maximum number of results`);
  });
});

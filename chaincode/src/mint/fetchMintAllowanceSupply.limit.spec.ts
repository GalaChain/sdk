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
  ForbiddenError,
  TokenClass,
  TokenMintAllowanceRequest,
  TokenMintStatus,
  UserAlias,
  createValidRangedChainObject
} from "@gala-chain/api";
import { fixture, users } from "@gala-chain/test";
import BigNumber from "bignumber.js";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { currency } from "../testdata/index";
import { GalaChainContext } from "../types";
import { inverseEpoch, inverseTime } from "../utils";
import { fetchMintAllowanceSupplyAtTxTime } from "./fetchMintAllowanceSupply";

// A small peer row limit, so a test can fill it with a handful of rows.
jest.mock("../utils/state", () => ({
  ...jest.requireActual("../utils/state"),
  TOTAL_RESULTS_LIMIT: 3
}));

async function grantAtTxTime(
  ctx: GalaChainContext,
  tokenClass: TokenClass,
  grantedTo: UserAlias
): Promise<TokenMintAllowanceRequest> {
  const grant = await createValidRangedChainObject(TokenMintAllowanceRequest, {
    id: "-",
    collection: tokenClass.collection,
    category: tokenClass.category,
    type: tokenClass.type,
    additionalKey: tokenClass.additionalKey,
    timeKey: inverseTime(ctx, 0),
    totalKnownMintAllowancesCount: new BigNumber("0"),
    grantedBy: users.admin.identityKey,
    grantedTo,
    created: ctx.txUnixTime,
    quantity: new BigNumber("1"),
    state: TokenMintStatus.Unknown,
    epoch: inverseEpoch(ctx, 0),
    expires: 0,
    uses: new BigNumber("1")
  });
  grant.id = grant.requestId();
  return grant;
}

describe("fetchMintAllowanceSupplyAtTxTime at the peer row limit", () => {
  it("sums the grants at this time while the read stays below the limit", async () => {
    // Given
    const tokenClass = currency.tokenClass();
    const testFixture = fixture(GalaChainTokenContract).callingUser(users.admin).savedState(tokenClass);
    const { ctx } = testFixture;
    testFixture.savedRangeState([
      await grantAtTxTime(ctx, tokenClass, users.testUser1.identityKey),
      await grantAtTxTime(ctx, tokenClass, users.testUser2.identityKey)
    ]);

    // When
    const total = await fetchMintAllowanceSupplyAtTxTime(ctx, tokenClass);

    // Then
    expect(total).toEqual(new BigNumber("2"));
  });

  it("fails instead of returning a partial sum when the read reaches the limit", async () => {
    // Given
    const tokenClass = currency.tokenClass();
    const testFixture = fixture(GalaChainTokenContract).callingUser(users.admin).savedState(tokenClass);
    const { ctx } = testFixture;
    testFixture.savedRangeState([
      await grantAtTxTime(ctx, tokenClass, users.testUser1.identityKey),
      await grantAtTxTime(ctx, tokenClass, users.testUser2.identityKey),
      await grantAtTxTime(ctx, tokenClass, users.testUser3.identityKey)
    ]);

    // When
    const total = fetchMintAllowanceSupplyAtTxTime(ctx, tokenClass);

    // Then
    await expect(total).rejects.toThrow(ForbiddenError);
  });
});

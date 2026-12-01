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
import { ChainObject, OraclePriceAssertion, TokenInstanceKey } from "@gala-chain/api";
import { fixture, users } from "@gala-chain/test";
import BigNumber from "bignumber.js";
import { plainToInstance } from "class-transformer";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { deleteOraclePriceAssertions } from "./deleteOraclePriceAssertions";

function priceAssertion() {
  return plainToInstance(OraclePriceAssertion, {
    oracle: "price",
    identity: users.testUser1.identityKey,
    txid: "tx-1",
    baseToken: plainToInstance(TokenInstanceKey, {
      collection: "GALA",
      category: "Unit",
      type: "none",
      additionalKey: "none",
      instance: new BigNumber(0)
    }),
    quoteToken: plainToInstance(TokenInstanceKey, {
      collection: "USDC",
      category: "Unit",
      type: "none",
      additionalKey: "none",
      instance: new BigNumber(0)
    }),
    exchangeRate: new BigNumber(1),
    timestamp: 1700000000000
  });
}

function curatorContext() {
  return fixture(GalaChainTokenContract)
    .caClientIdentity("client|curator", "CuratorOrg")
    .registeredUsers(users.testUser1)
    .callingUser(users.testUser1);
}

describe("deleteOraclePriceAssertions", () => {
  it("deletes an assertion requested by its own key", async () => {
    // Given
    const assertion = priceAssertion();
    const key = assertion.getCompositeKey();
    const { ctx } = curatorContext().savedState(assertion);

    // When
    const deleted = await deleteOraclePriceAssertions(ctx, { chainKeys: [key] });

    // Then
    expect(deleted).toEqual([assertion]);
    expect(ctx.stub.getDeletes()).toEqual({ [key]: true });
  });

  it("rejects a key that recomputes to a different record", async () => {
    // Given
    const assertion = priceAssertion();
    // A foreign record carrying compatible fields, stored under a different
    // namespace than OraclePriceAssertion.
    const foreignKey = ChainObject.getCompositeKeyFromParts("GCXRATE", [
      assertion.oracle,
      assertion.identity,
      assertion.txid
    ]);
    const { ctx } = curatorContext().savedKVState({
      key: foreignKey,
      value: assertion.serialize()
    });

    // When & Then
    await expect(deleteOraclePriceAssertions(ctx, { chainKeys: [foreignKey] })).rejects.toThrow(
      /does not match the expected record type/
    );
    expect(ctx.stub.getDeletes()).toEqual({});
  });
});

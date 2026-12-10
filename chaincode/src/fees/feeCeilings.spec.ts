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
import { BatchDto, ChainCallDTO, FeeProperties } from "@gala-chain/api";
import {
  TestChaincode,
  fixture,
  transactionErrorMessageContains,
  transactionSuccess,
  users
} from "@gala-chain/test";
import BigNumber from "bignumber.js";
import { plainToInstance } from "class-transformer";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { GalaContract } from "../contracts/GalaContract";
import { GalaTransaction, SUBMIT } from "../contracts/GalaTransaction";
import { currency } from "../testdata/index";
import { GalaChainContext } from "../types";
import { simpleFeeGate } from "./feeGateImplementations";
import { galaFeePropertiesIdentifier } from "./galaFeeProperties";
import { payFeeImmediatelyFromBalance } from "./payFeeImmediatelyFromBalance";

class FeeChargingContract extends GalaContract {
  constructor() {
    super("FeeChargingContract", "0.0.1");
  }

  @GalaTransaction({
    type: SUBMIT,
    in: ChainCallDTO,
    enforceUniqueKey: true,
    allowedOrgs: ["CuratorOrg"],
    before: async (ctx: GalaChainContext) => {
      ctx.feeCharged = ctx.feeCharged.plus(1);
    }
  })
  public async Charged(ctx: GalaChainContext, dto: ChainCallDTO): Promise<void> {
    // charged by the before hook
  }
}

describe("fee ceilings", () => {
  function batch(maxAcceptableFee: string | undefined) {
    return plainToInstance(BatchDto, {
      uniqueKey: `batch-${maxAcceptableFee}`,
      ...(maxAcceptableFee === undefined ? {} : { maxAcceptableFee: new BigNumber(maxAcceptableFee) }),
      operations: [
        { method: "Charged", dto: { uniqueKey: `op-1-${maxAcceptableFee}` } },
        { method: "Charged", dto: { uniqueKey: `op-2-${maxAcceptableFee}` } }
      ]
    });
  }

  it("rejects a batch whose combined fees exceed the ceiling signed on the batch", async () => {
    // Given
    const chaincode = new TestChaincode([FeeChargingContract]);

    // When
    const response = await chaincode.invoke("FeeChargingContract:BatchSubmit", batch("1.5").serialize());

    // Then
    expect(response).toEqual(transactionErrorMessageContains("exceed the maximum acceptable fee of 1.5"));
  });

  it.each([["2"], [undefined]])("accepts a batch within its ceiling (%s)", async (ceiling) => {
    // Given
    const chaincode = new TestChaincode([FeeChargingContract]);

    // When
    const response = await chaincode.invoke("FeeChargingContract:BatchSubmit", batch(ceiling).serialize());

    // Then
    expect(response).toEqual(transactionSuccess([transactionSuccess(), transactionSuccess()]));
  });

  it("records an immediate fee payment as charged on the context", async () => {
    // Given
    const feeProperties = plainToInstance(FeeProperties, {
      id: galaFeePropertiesIdentifier,
      ...currency.tokenClassKeyPlain(),
      instance: new BigNumber(0)
    });
    const { ctx } = fixture(GalaChainTokenContract)
      .registeredUsers(users.testUser1)
      .callingUser(users.testUser1)
      .savedState(currency.tokenClass(), currency.tokenInstance(), currency.tokenBalance(), feeProperties);

    // When
    await payFeeImmediatelyFromBalance(ctx, { feeCode: "test-fee", quantity: new BigNumber("3") });

    // Then
    expect(ctx.feeCharged).toEqual(new BigNumber("3"));
  });

  it("rejects the simple fee gate's fixed fee above the caller's ceiling", async () => {
    // Given
    const { ctx } = fixture(GalaChainTokenContract).callingUser(users.testUser1);
    const dto = plainToInstance(ChainCallDTO, { maxAcceptableFee: new BigNumber("0.5") });

    // When
    const gate = simpleFeeGate(ctx, dto);

    // Then
    await expect(gate).rejects.toThrow("exceeds the maximum acceptable fee of 0.5");
  });
});

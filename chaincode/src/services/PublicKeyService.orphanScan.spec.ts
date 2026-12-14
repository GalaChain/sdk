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
  RegisterUserDto,
  TokenBalance,
  UserAlias,
  asValidUserAlias,
  createValidSubmitDTO,
  signatures
} from "@gala-chain/api";
import { TestChaincode, transactionErrorKey, transactionSuccess } from "@gala-chain/test";
import BigNumber from "bignumber.js";

import { PublicKeyContract } from "../contracts";

// A small peer row limit, so a test can fill it with a handful of rows.
jest.mock("../utils/state", () => ({
  ...jest.requireActual("../utils/state"),
  TOTAL_RESULTS_LIMIT: 3
}));

async function registerDto(user: UserAlias, keyPair: { publicKey: string; privateKey: string }) {
  const dto = await createValidSubmitDTO(RegisterUserDto, { user, publicKey: keyPair.publicKey });
  return dto
    .withOperation("asset-channel_basic-asset_PublicKeyContract:RegisterUser")
    .withPublicKeySignedBy(keyPair.privateKey)
    .signed(process.env.DEV_ADMIN_PRIVATE_KEY as string);
}

function balanceOf(owner: UserAlias, type: string, quantity = 0): TokenBalance {
  const balance = new TokenBalance({
    owner,
    collection: "TEST",
    category: "Unit",
    type,
    additionalKey: "none"
  });
  if (quantity > 0) {
    balance.addQuantity(new BigNumber(quantity));
  }
  return balance;
}

function stateOf(...balances: TokenBalance[]): Record<string, string> {
  return Object.fromEntries(balances.map((b) => [b.getCompositeKey(), b.serialize()]));
}

describe("RegisterUser when the eth address has many balances", () => {
  it("should reject registration when the balance scan reaches the row limit without a funded balance", async () => {
    // Given
    const keyPair = signatures.genKeyPair();
    const ethAlias = asValidUserAlias(`eth|${signatures.getEthAddress(keyPair.publicKey)}`);
    const chaincode = new TestChaincode(
      [PublicKeyContract],
      stateOf(balanceOf(ethAlias, "A"), balanceOf(ethAlias, "B"), balanceOf(ethAlias, "C"))
    );
    const signedDto = await registerDto("client|user1" as UserAlias, keyPair);

    // When
    const response = await chaincode.invoke("PublicKeyContract:RegisterUser", signedDto);

    // Then
    expect(response).toEqual(transactionErrorKey("ORPHANED_STATE_SCAN_INCOMPLETE"));
  });

  it("should allow registration when the empty balances stay below the row limit", async () => {
    // Given
    const keyPair = signatures.genKeyPair();
    const ethAlias = asValidUserAlias(`eth|${signatures.getEthAddress(keyPair.publicKey)}`);
    const chaincode = new TestChaincode(
      [PublicKeyContract],
      stateOf(balanceOf(ethAlias, "A"), balanceOf(ethAlias, "B"))
    );
    const signedDto = await registerDto("client|user1" as UserAlias, keyPair);

    // When
    const response = await chaincode.invoke("PublicKeyContract:RegisterUser", signedDto);

    // Then
    expect(response).toEqual(transactionSuccess());
  });

  it("should report held state when a funded balance is found before the row limit", async () => {
    // Given
    const keyPair = signatures.genKeyPair();
    const ethAlias = asValidUserAlias(`eth|${signatures.getEthAddress(keyPair.publicKey)}`);
    const chaincode = new TestChaincode(
      [PublicKeyContract],
      stateOf(balanceOf(ethAlias, "A"), balanceOf(ethAlias, "B", 5), balanceOf(ethAlias, "C"))
    );
    const signedDto = await registerDto("client|user1" as UserAlias, keyPair);

    // When
    const response = await chaincode.invoke("PublicKeyContract:RegisterUser", signedDto);

    // Then
    expect(response).toEqual(transactionErrorKey("ORPHANED_STATE"));
  });
});

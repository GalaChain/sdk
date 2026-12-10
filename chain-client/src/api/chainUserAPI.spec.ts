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
import { GetMyProfileDto, UpdatePublicKeyDto, signatures } from "@gala-chain/api";

import {
  ChainClient,
  ChainClientBuilder,
  ChainUser,
  ClassType,
  ContractConfig,
  Inferred,
  Serializable
} from "../generic";
import { GalaChainResponse } from "../wire";
import { buildChainUserAPI } from "./chainUserAPI";

class FakeClient extends ChainClient {
  constructor(config: ContractConfig) {
    super(Promise.resolve(undefined as unknown as ChainClientBuilder), "user", config, "CuratorOrg");
  }

  public submitTransaction<T>(
    _method: string,
    _dtoOrResp?: Serializable | ClassType<Inferred<T>>,
    _resp?: ClassType<Inferred<T>>
  ): Promise<GalaChainResponse<T>> {
    return Promise.reject(new Error("unused"));
  }

  public evaluateTransaction<T>(
    _method: string,
    _dtoOrResp?: Serializable | ClassType<Inferred<T>>,
    _resp?: ClassType<Inferred<T>>
  ): Promise<GalaChainResponse<T>> {
    return Promise.reject(new Error("unused"));
  }

  public disconnect(): Promise<void> {
    return Promise.resolve();
  }
}

describe("signFor", () => {
  it("signs the operation for the client's contract", () => {
    const user = ChainUser.withRandomKeys("signer");
    const client = new FakeClient({
      channel: "product-channel",
      chaincode: "basic-product",
      contract: "PublicKeyContract"
    }).extendAPI(buildChainUserAPI(user));

    const signed = client.signFor("GetMyProfile", new GetMyProfileDto());

    expect(signed.dtoOperation).toBe("product-channel_basic-product_PublicKeyContract:GetMyProfile");
    expect(signed.signature?.length).toBeGreaterThan(0);
  });

  it("keeps an operation that matches the derived one", () => {
    const user = ChainUser.withRandomKeys("signer");
    const client = new FakeClient({
      channel: "product-channel",
      chaincode: "basic-product",
      contract: "PublicKeyContract"
    }).extendAPI(buildChainUserAPI(user));

    const op = "product-channel_basic-product_PublicKeyContract:GetMyProfile";
    const signed = client.signFor("GetMyProfile", new GetMyProfileDto().withOperation(op));

    expect(signed.dtoOperation).toBe(op);
    expect(signed.signature?.length).toBeGreaterThan(0);
  });

  it("rejects a prefilled operation that conflicts with the derived one", () => {
    const user = ChainUser.withRandomKeys("signer");
    const client = new FakeClient({
      channel: "product-channel",
      chaincode: "basic-product",
      contract: "PublicKeyContract"
    }).extendAPI(buildChainUserAPI(user));

    expect(() =>
      client.signFor("GetMyProfile", new GetMyProfileDto().withOperation("wrong-channel_wrong:Wrong"))
    ).toThrow("does not match the requested method's operation");
  });

  it("does not stamp an operation onto an already approved dto", () => {
    // Given
    const user = ChainUser.withRandomKeys("signer");
    const client = new FakeClient({
      channel: "product-channel",
      chaincode: "basic-product",
      contract: "PublicKeyContract"
    }).extendAPI(buildChainUserAPI(user));
    const approved = new GetMyProfileDto();
    approved.multisig = ["existing-approval"];
    approved.signerAddress = user.identityKey;
    approved.dtoExpiresAt = Date.now() + 60_000;

    // When & Then
    // The operation is not stamped onto the approved payload, so appending a signature
    // is rejected locally rather than covering a changed message.
    expect(() => client.signFor("GetMyProfile", approved)).toThrow("dtoOperation is required");
  });

  it("refuses to sign a new-key proof payload without its operation", () => {
    // Given
    const user = ChainUser.withRandomKeys("signer");
    const newUser = ChainUser.withRandomKeys("signer");
    const client = new FakeClient({
      channel: "product-channel",
      chaincode: "basic-product",
      contract: "PublicKeyContract"
    }).extendAPI(buildChainUserAPI(user));
    const dto = new UpdatePublicKeyDto();
    dto.publicKey = newUser.publicKey;
    dto.userAlias = user.identityKey;
    dto.uniqueKey = "rotation-1";
    const proved = newUser.signPublicKey(dto);

    // When & Then
    expect(() => client.signFor("UpdatePublicKey", proved)).toThrow(
      "The new-key proof does not cover dtoOperation. Set dtoOperation to " +
        "product-channel_basic-product_PublicKeyContract:UpdatePublicKey before creating the new-key proof."
    );
  });

  it("signs a new-key proof payload whose operation was set before the proof", () => {
    // Given
    const user = ChainUser.withRandomKeys("signer");
    const newUser = ChainUser.withRandomKeys("signer");
    const client = new FakeClient({
      channel: "product-channel",
      chaincode: "basic-product",
      contract: "PublicKeyContract"
    }).extendAPI(buildChainUserAPI(user));
    const dto = new UpdatePublicKeyDto();
    dto.publicKey = newUser.publicKey;
    dto.userAlias = user.identityKey;
    dto.uniqueKey = "rotation-1";
    const proved = newUser.signPublicKey(
      dto.withOperation("product-channel_basic-product_PublicKeyContract:UpdatePublicKey")
    );

    // When
    const signed = client.signFor("UpdatePublicKey", proved);

    // Then
    expect(signed.publicKeySignature).toBe(proved.publicKeySignature);
    expect(signatures.isValidSignature(signed.signature as string, signed, user.publicKey)).toBe(true);
  });
});

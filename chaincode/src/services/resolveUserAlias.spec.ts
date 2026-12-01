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
import { asValidUserAlias, signatures } from "@gala-chain/api";
import { fixture, users } from "@gala-chain/test";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { PublicKeyService } from "./PublicKeyService";
import { resolveUserAlias } from "./resolveUserAlias";

describe("resolveUserAlias", () => {
  it("rejects the shared invalidated alias", async () => {
    const { ctx } = fixture(GalaChainTokenContract);

    await expect(resolveUserAlias(ctx, "client|invalidated")).rejects.toThrow(/client\|invalidated/);
  });

  it("rejects an ethereum address whose profile was invalidated", async () => {
    const { ctx } = fixture(GalaChainTokenContract);
    const ethAddress = users.testUser1.ethAddress;

    await PublicKeyService.invalidateUserProfile(ctx, ethAddress);

    await expect(resolveUserAlias(ctx, ethAddress)).rejects.toThrow(/client\|invalidated/);
  });

  it("keeps the preserved alias resolvable after a rotated eth identity", async () => {
    // Given
    const { ctx } = fixture(GalaChainTokenContract);
    const oldAddress = signatures.normalizeEthAddress(users.testUser1.ethAddress);
    const stableAlias = asValidUserAlias(`eth|${oldAddress}`);

    const newKeyPair = signatures.genKeyPair();
    const newAddress = PublicKeyService.getUserAddress(newKeyPair.publicKey);

    // simulate rotation of an unregistered eth| identity: the old address profile is
    // invalidated, the public key and profile move under the new address, and
    // eth|<oldAddress> is preserved as the account alias
    await PublicKeyService.invalidateUserProfile(ctx, oldAddress);
    await PublicKeyService.putPublicKey(ctx, newKeyPair.publicKey, stableAlias);
    await PublicKeyService.putUserProfile(
      ctx,
      stableAlias,
      undefined,
      { ethAddress: newAddress },
      undefined,
      1
    );

    // When
    const fromPreservedAlias = await resolveUserAlias(ctx, stableAlias);
    const fromNewAddress = await resolveUserAlias(ctx, `eth|${newAddress}`);

    // Then
    expect(fromPreservedAlias).toEqual(stableAlias);
    expect(fromNewAddress).toEqual(stableAlias);
  });

  it("rejects the bare old address of a rotated eth identity", async () => {
    // Given
    const { ctx } = fixture(GalaChainTokenContract);
    const oldAddress = signatures.normalizeEthAddress(users.testUser1.ethAddress);
    const stableAlias = asValidUserAlias(`eth|${oldAddress}`);
    const newKeyPair = signatures.genKeyPair();

    await PublicKeyService.invalidateUserProfile(ctx, oldAddress);
    await PublicKeyService.putPublicKey(ctx, newKeyPair.publicKey, stableAlias);

    // When & Then
    await expect(resolveUserAlias(ctx, oldAddress)).rejects.toThrow(/client\|invalidated/);
    await expect(resolveUserAlias(ctx, stableAlias)).resolves.toEqual(stableAlias);
  });
});

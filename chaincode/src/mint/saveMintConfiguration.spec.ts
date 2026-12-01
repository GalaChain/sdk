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
  BurnToMintConfiguration,
  PostMintLockConfiguration,
  TokenMintConfiguration,
  ValidationFailedError
} from "@gala-chain/api";
import { fixture } from "@gala-chain/test";
import { plainToInstance } from "class-transformer";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { currency, nft } from "../testdata/index";
import { GalaChainContext } from "../types";
import { saveTokenMintConfiguration } from "./saveMintConfiguration";

describe("saveTokenMintConfiguration", () => {
  it("rejects post-mint lock configuration for a non-fungible token class", async () => {
    // Given
    const nftClass = nft.tokenClass();
    const { ctx } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .caClientIdentity("curator", "CuratorOrg")
      .savedState(nftClass);

    // When
    const result = saveTokenMintConfiguration(ctx, {
      ...nft.tokenClassKey(),
      postMintLock: plainToInstance(PostMintLockConfiguration, {
        lockName: "testLock",
        lockAuthority: "client|admin",
        expirationModifier: 1000,
        lockPercentage: 1
      })
    });

    // Then
    await expect(result).rejects.toThrow(ValidationFailedError);
  });

  it("rejects pre- and post-mint burn configuration for a non-fungible token class", async () => {
    // Given
    const nftClass = nft.tokenClass();
    const { ctx } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .caClientIdentity("curator", "CuratorOrg")
      .savedState(nftClass);

    // When
    const result = saveTokenMintConfiguration(ctx, {
      ...nft.tokenClassKey(),
      preMintBurn: plainToInstance(BurnToMintConfiguration, { burnPercentage: 0.25 }),
      postMintBurn: plainToInstance(BurnToMintConfiguration, { burnPercentage: 0.25 })
    });

    // Then
    await expect(result).rejects.toThrow(ValidationFailedError);
  });

  it("accepts post-mint burn configuration for a fungible token class", async () => {
    // Given
    const currencyClass = currency.tokenClass();
    const { ctx } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .caClientIdentity("curator", "CuratorOrg")
      .savedState(currencyClass);

    // When
    const result = await saveTokenMintConfiguration(ctx, {
      ...currency.tokenClassKey(),
      postMintBurn: plainToInstance(BurnToMintConfiguration, { burnPercentage: 0.25 })
    });

    // Then
    expect(result).toBeInstanceOf(TokenMintConfiguration);
    expect(result.postMintBurn?.burnPercentage).toBe(0.25);
  });

  it("reads the existing configuration key before replacing it", async () => {
    // Given
    const currencyClass = currency.tokenClass();
    const { collection, category, type, additionalKey } = currency.tokenClassKey();
    const configurationKey = TokenMintConfiguration.getCompositeKeyFromParts(
      TokenMintConfiguration.INDEX_KEY,
      [collection, category, type, additionalKey]
    );
    const existingConfiguration = plainToInstance(TokenMintConfiguration, {
      collection,
      category,
      type,
      additionalKey,
      postMintBurn: plainToInstance(BurnToMintConfiguration, { burnPercentage: 0.1 })
    });
    const { ctx } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .caClientIdentity("curator", "CuratorOrg")
      .savedState(currencyClass, existingConfiguration);

    // When
    await saveTokenMintConfiguration(ctx, {
      collection,
      category,
      type,
      additionalKey,
      postMintBurn: plainToInstance(BurnToMintConfiguration, { burnPercentage: 0.25 })
    });

    // Then
    expect(Object.keys(ctx.stub.getReads())).toContain(configurationKey);
  });
});

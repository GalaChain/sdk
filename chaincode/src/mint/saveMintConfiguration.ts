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
  MintFeeConfiguration,
  PostMintLockConfiguration,
  TokenClass,
  TokenMintConfiguration,
  UnauthorizedError,
  ValidationFailedError
} from "@gala-chain/api";
import { plainToInstance } from "class-transformer";

import { GalaChainContext } from "../types";
import { ObjectNotFoundError, getObjectByKey, putChainObject } from "../utils";

export interface IMintConfiguration {
  collection: string;
  category: string;
  type: string;
  additionalKey: string;
  preMintBurn?: BurnToMintConfiguration;
  postMintBurn?: BurnToMintConfiguration;
  postMintLock?: PostMintLockConfiguration;
  additionalFee?: MintFeeConfiguration;
}

const curatorOrgMsp = process.env.CURATOR_ORG_MSP ?? "CuratorOrg";

export async function saveTokenMintConfiguration(
  ctx: GalaChainContext,
  data: IMintConfiguration
): Promise<TokenMintConfiguration> {
  const {
    collection,
    category,
    type,
    additionalKey,
    preMintBurn,
    postMintBurn,
    postMintLock,
    additionalFee
  } = data;

  const existingTokenClass = await getObjectByKey(
    ctx,
    TokenClass,
    TokenClass.getCompositeKeyFromParts(TokenClass.INDEX_KEY, [collection, category, type, additionalKey])
  );

  if (ctx.clientIdentity.getMSPID() !== curatorOrgMsp) {
    if (!existingTokenClass || !existingTokenClass.authorities.includes(ctx.callingUser)) {
      throw new UnauthorizedError(
        `CallingUser ${ctx.callingUser} is not authorized to create or update ` +
          `TokenMintConfiguration for ${[collection, category, type, additionalKey].join("|")} ` +
          `${existingTokenClass ? "Authorities: " + existingTokenClass.authorities.join(", ") : ""}`
      );
    }
  }

  // Burn-on-mint and lock-on-mint post-processing is only applied to fungible
  // tokens. Reject these settings for a non-fungible token class instead of
  // accepting a configuration whose effects would be silently skipped at mint.
  if (
    existingTokenClass?.isNonFungible &&
    (preMintBurn !== undefined || postMintBurn !== undefined || postMintLock !== undefined)
  ) {
    throw new ValidationFailedError(
      `TokenMintConfiguration for ${[collection, category, type, additionalKey].join("|")} ` +
        `cannot define preMintBurn, postMintBurn, or postMintLock for a non-fungible token class. ` +
        `These post-processing effects are not supported for non-fungible tokens.`
    );
  }

  // This save replaces the whole configuration record for the token class.
  // Read the existing configuration first so its key joins the transaction
  // read set. That lets the ledger reject a concurrent authorized save against
  // the same prior state instead of letting the later write silently overwrite
  // the earlier change (lost update).
  const configurationKey = TokenMintConfiguration.getCompositeKeyFromParts(TokenMintConfiguration.INDEX_KEY, [
    collection,
    category,
    type,
    additionalKey
  ]);

  try {
    await getObjectByKey(ctx, TokenMintConfiguration, configurationKey);
  } catch (e) {
    if (!(e instanceof ObjectNotFoundError)) {
      throw e;
    }
  }

  const newConfiguration = plainToInstance(TokenMintConfiguration, {
    collection,
    category,
    type,
    additionalKey,
    preMintBurn,
    postMintBurn
  });

  if (postMintLock !== undefined) {
    await postMintLock.validateOrReject();

    newConfiguration.postMintLock = postMintLock;
  }

  newConfiguration.validatePostProcessingTotals();

  if (additionalFee !== undefined) {
    await additionalFee.validateOrReject();

    newConfiguration.additionalFee = additionalFee;
  }

  await putChainObject(ctx, newConfiguration);

  return newConfiguration;
}

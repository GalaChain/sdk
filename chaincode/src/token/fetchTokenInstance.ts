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
  ChainObject,
  TokenBurn,
  TokenInstance,
  TokenInstanceKey,
  TokenInstanceKeyProperties
} from "@gala-chain/api";

import { GalaChainContext } from "../types";
import { readInChunks } from "../utils";
import { ObjectNotFoundError, getObjectByKey, getObjectsByPartialCompositeKey } from "../utils/state";

export async function fetchTokenInstance(
  ctx: GalaChainContext,
  tokenKeyObj: TokenInstanceKeyProperties
): Promise<TokenInstance> {
  const compositeKeyParts = TokenInstance.buildInstanceKeyList(tokenKeyObj);

  const chainKey = ChainObject.getCompositeKeyFromParts(TokenInstance.INDEX_KEY, compositeKeyParts);

  const fetchedInstance = await getObjectByKey(ctx, TokenInstance, chainKey);

  // Before this version, burning a non-fungible token kept its TokenInstance record in
  // place, still showing the pre-burn owner, so readers here must also check for a burn
  // record and treat a burned instance as missing. A TokenBurn is keyed by burnedBy,
  // the class key parts, instance and created; burnTokens sets burnedBy to the owner at
  // burn time, which is the owner the stale instance record still shows. Query by the
  // partial composite key leaving only created open.
  if (fetchedInstance.isNonFungible) {
    const burnKeyParts = [
      fetchedInstance.owner as string,
      fetchedInstance.collection,
      fetchedInstance.category,
      fetchedInstance.type,
      fetchedInstance.additionalKey,
      fetchedInstance.instance.toFixed()
    ];

    const burns = await getObjectsByPartialCompositeKey(ctx, TokenBurn.INDEX_KEY, burnKeyParts, TokenBurn);

    if (burns.length > 0) {
      throw new ObjectNotFoundError(chainKey);
    }
  }

  return fetchedInstance;
}

export async function fetchTokenInstances(
  ctx: GalaChainContext,
  tokenInstances: TokenInstanceKey[]
): Promise<TokenInstance[]> {
  return readInChunks(tokenInstances, (i) => fetchTokenInstance(ctx, i));
}

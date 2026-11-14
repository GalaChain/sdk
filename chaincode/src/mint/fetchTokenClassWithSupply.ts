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
import { TokenClass, TokenClassKey } from "@gala-chain/api";

import { fetchKnownBurnCount } from "../burns/fetchBurns";
import { TokenClassNotFoundError } from "../token/TokenError";
import { GalaChainContext } from "../types";
import { getObjectByKey } from "../utils";
import { fetchMintAllowanceSupply } from "./fetchMintAllowanceSupply";
import { readMintSupply } from "./fetchMintSupply";

export async function fetchTokenClassesWithSupply(
  ctx: GalaChainContext,
  tokenClasses: TokenClassKey[]
): Promise<TokenClass[]> {
  const fetchOps = tokenClasses.map((c) => fetchTokenClassWithKnownSupply(ctx, c));

  return await Promise.all(fetchOps);
}

export async function fetchTokenClassWithKnownSupply(
  ctx: GalaChainContext,
  tokenClassKey: TokenClassKey
): Promise<TokenClass> {
  const tokenClass = await getObjectByKey(
    ctx,
    TokenClass,
    TokenClass.buildTokenClassCompositeKey(tokenClassKey)
  ).catch(() => {
    throw new TokenClassNotFoundError(tokenClassKey.toStringKey());
  });

  // The reconstruction only counts grants recorded since the first request row, so add it to
  // the class's own baseline rather than replacing it, keeping any historical mint allowance
  // total the class was created with.
  const knownMintAllowanceSupply = await fetchMintAllowanceSupply(ctx, tokenClass, 0);

  tokenClass.knownMintAllowanceSupply = tokenClass.totalMintAllowance.plus(knownMintAllowanceSupply);

  const knownMintSupply = await readMintSupply(ctx, tokenClass);

  tokenClass.knownMintSupply = knownMintSupply;

  // The counter-based reconstruction only counts burns recorded since the first
  // `TokenBurnCounter` was written, so add it to the class's own baseline rather than
  // replacing it, keeping any historical total the class was created with.
  const knownBurnsSinceBaseline = await fetchKnownBurnCount(ctx, tokenClass);

  tokenClass.totalBurned = tokenClass.totalBurned.plus(knownBurnsSinceBaseline);

  return tokenClass;
}

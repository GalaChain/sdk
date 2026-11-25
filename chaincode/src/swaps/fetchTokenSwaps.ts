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
import { FetchTokenSwapsByInstanceDto, TokenSwapRequest } from "@gala-chain/api";

import { GalaChainContext } from "../types";
import { getObjectsByPartialCompositeKey } from "../utils";

/**
 * @deprecated Use the indexed, paginated fetchTokenSwapsByInstanceOffered, fetchTokenSwapsByInstanceWanted,
 * fetchTokenSwapsOfferedByUser, or fetchTokenSwapsOfferedToUser helpers instead. This legacy fetch is
 * bounded to FetchTokenSwapsByInstanceDto.MAX_LIMIT matching rows and fails instead of truncating
 * silently when more rows match.
 */
export async function fetchTokenSwaps(
  ctx: GalaChainContext,
  created: number | undefined
): Promise<TokenSwapRequest[]> {
  const results = await getObjectsByPartialCompositeKey(
    ctx,
    TokenSwapRequest.INDEX_KEY,
    [],
    TokenSwapRequest,
    FetchTokenSwapsByInstanceDto.MAX_LIMIT
  );

  if (created === undefined || !isFinite(created)) {
    return results;
  }

  return results.filter((swap) => swap.created >= created);
}

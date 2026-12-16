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
  ChainError,
  ChainObject,
  EnsureTokenSwapIndexingResponse,
  ErrorCode,
  TokenSwapRequest,
  TokenSwapRequestInstanceOffered,
  TokenSwapRequestInstanceWanted,
  TokenSwapRequestOfferedBy,
  TokenSwapRequestOfferedTo
} from "@gala-chain/api";
import { plainToInstance } from "class-transformer";

import { getObjectByKey, getObjectsByKeys, putChainObject, putChainObjectAtKey } from "../utils";

export interface EnsureTokenSwapIndexing {
  swapRequestIds: string[];
}

function acceptNotFoundError(e: Error) {
  const chainError = ChainError.from(e);
  if (chainError.matches(ErrorCode.NOT_FOUND)) {
    return null;
  } else {
    throw chainError;
  }
}

export async function ensureTokenSwapIndexing(
  ctx,
  params: EnsureTokenSwapIndexing
): Promise<EnsureTokenSwapIndexingResponse> {
  const results: TokenSwapRequest[] = await getObjectsByKeys(ctx, TokenSwapRequest, params.swapRequestIds);

  let noOp = true;
  const writes: ChainObject[] = [];

  // getObjectsByKeys preserves the order of swapRequestIds, so each result lines
  // up with the key it was read from.
  for (let i = 0; i < results.length; i += 1) {
    const swap = results[i];

    // The key the record was fetched under is its stable identifier: the primary
    // record lives there, and any original reservation hold was named with it.
    const storedKey = params.swapRequestIds[i];

    let swapRequestId = swap.swapRequestId;

    if (!swapRequestId) {
      // Backfill from the stored key rather than a recomputed composite key.
      // For a legacy record whose current key derivation differs from the stored
      // key, recomputing would point indexes and hold names at an identifier that
      // no longer matches the primary record or its reservation.
      swapRequestId = storedKey;
      swap.swapRequestId = storedKey;

      // Persist the backfilled id in place, at the key the record was read from,
      // so it does not remain only in memory. Writing at the recomputed key instead
      // would leave a duplicate primary record when the two keys differ.
      await putChainObjectAtKey(ctx, storedKey, swap);

      noOp = false;
      writes.push(swap);
    }

    for (const offered of swap.offered) {
      const expectedSwapInstance = plainToInstance(TokenSwapRequestInstanceOffered, {
        ...offered.tokenInstance,
        swapRequestId: swapRequestId
      });

      const existingSwapInstance = await getObjectByKey(
        ctx,
        TokenSwapRequestInstanceOffered,
        expectedSwapInstance.getCompositeKey()
      ).catch(acceptNotFoundError);

      if (!existingSwapInstance) {
        await expectedSwapInstance.validateOrReject();
        await putChainObject(ctx, expectedSwapInstance);

        noOp = false;
        writes.push(expectedSwapInstance);
      }
    }

    for (const wanted of swap.wanted) {
      const expectedWantedInstance = plainToInstance(TokenSwapRequestInstanceWanted, {
        ...wanted.tokenInstance,
        swapRequestId: swapRequestId
      });

      const existingWantedInstance = await getObjectByKey(
        ctx,
        TokenSwapRequestInstanceWanted,
        expectedWantedInstance.getCompositeKey()
      ).catch(acceptNotFoundError);

      if (!existingWantedInstance) {
        await expectedWantedInstance.validateOrReject();
        await putChainObject(ctx, expectedWantedInstance);

        noOp = false;
        writes.push(expectedWantedInstance);
      }
    }

    const expectedSwapOfferedBy: TokenSwapRequestOfferedBy = plainToInstance(TokenSwapRequestOfferedBy, {
      offeredBy: swap.offeredBy,
      swapRequestId: swapRequestId
    });

    const existingSwapOfferedBy = await getObjectByKey(
      ctx,
      TokenSwapRequestOfferedBy,
      expectedSwapOfferedBy.getCompositeKey()
    ).catch(acceptNotFoundError);

    if (!existingSwapOfferedBy) {
      await expectedSwapOfferedBy.validateOrReject();
      await putChainObject(ctx, expectedSwapOfferedBy);

      noOp = false;
      writes.push(expectedSwapOfferedBy);
    }

    // offering to a specfic user is not required
    if (swap.offeredTo) {
      const expectedSwapOfferedTo: TokenSwapRequestOfferedTo = plainToInstance(TokenSwapRequestOfferedTo, {
        offeredTo: swap.offeredTo,
        swapRequestId: swapRequestId
      });

      const existingSwapOfferedTo = await getObjectByKey(
        ctx,
        TokenSwapRequestOfferedTo,
        expectedSwapOfferedTo.getCompositeKey()
      ).catch(acceptNotFoundError);

      if (!existingSwapOfferedTo) {
        await expectedSwapOfferedTo.validateOrReject();
        await putChainObject(ctx, expectedSwapOfferedTo);

        noOp = false;
        writes.push(expectedSwapOfferedTo);
      }
    }
  }

  const response = plainToInstance(EnsureTokenSwapIndexingResponse, {
    noOp: noOp,
    writes: writes
  });

  return response;
}

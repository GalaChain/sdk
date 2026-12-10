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
  AuthorizedOnBehalf,
  BatchMintTokenDto,
  TokenClass,
  TokenClassKey,
  TokenInstanceKey,
  UserAlias
} from "@gala-chain/api";
import BigNumber from "bignumber.js";

import { GalaChainContext } from "../types";
import { getObjectByKey } from "../utils";
import { BatchMintError, BatchMintWriteLimitExceededError } from "./MintError";
import { readMintSupply } from "./fetchMintSupply";
import { mintToken } from "./mintToken";
import { tokenClassGroupKey } from "./tokenClassGroupKey";

export interface MintOperationParams {
  tokenClassKey: TokenClassKey;
  owner: UserAlias;
  quantity: BigNumber;
  authorizedOnBehalf: AuthorizedOnBehalf | undefined;
  knownTotalSupply?: BigNumber | undefined;
}

// Puts and deletes both count toward the batch budget.
function mutationsCount(ctx: GalaChainContext): number {
  return ctx.stub.getWritesCount() + Object.keys(ctx.stub.getDeletes()).length;
}

export async function batchMintToken(
  ctx: GalaChainContext,
  ops: MintOperationParams[]
): Promise<TokenInstanceKey[]> {
  const minted: Array<TokenInstanceKey> = [];
  const errors: Array<string> = [];

  const opsByTokenClass: Record<string, indexedMintOperationsByTokenClass> = indexMintOperations(ctx, ops);

  tokenClassLoop: for (const indexKey in opsByTokenClass) {
    const opsByToken = opsByTokenClass[indexKey];
    const tokenClassKey = opsByToken.tokenClassKey;

    // Start from the reconciled supply (the larger of the class total and the request history) so the
    // baseline recorded on each request matches what single mint records for a migrated class whose
    // stored total leads its request history.
    const tokenClass = await getObjectByKey(
      ctx,
      TokenClass,
      TokenClass.getCompositeKeyFromParts(TokenClass.INDEX_KEY, TokenClass.buildClassKeyList(tokenClassKey))
    );

    let knownTotalSupply = await readMintSupply(ctx, tokenClass);

    for (const indexKeyByCaller in opsByToken.mintOperationsIndex) {
      const tokenOpsByCaller = opsByToken.mintOperationsIndex[indexKeyByCaller];

      const mintOpsBatch = tokenOpsByCaller.mintOperations;

      // mints sequentially; fails all mints if at least one operation fails
      for (let i = 0; i < mintOpsBatch.length; i += 1) {
        // the write budget is shared across every item in the batch, so an oversized
        // batch is rejected instead of being allowed to keep writing NFT instances
        if (mutationsCount(ctx) >= BatchMintTokenDto.MAX_AGGREGATE_WRITES) {
          errors.push(`index: ${i}, message: ${new BatchMintWriteLimitExceededError().message}`);
          break tokenClassLoop;
        }

        const mintOp = mintOpsBatch[i];

        mintOp.knownTotalSupply = new BigNumber(knownTotalSupply);

        try {
          const mintResponse = await mintToken(ctx, mintOp);
          minted.push(...mintResponse);

          // ensure we're incrementing known supply as we go, only after a mint succeeds
          knownTotalSupply = knownTotalSupply.plus(mintOp.quantity);

          // check after every item too, so the last item cannot leave the batch over budget
          if (mutationsCount(ctx) > BatchMintTokenDto.MAX_AGGREGATE_WRITES) {
            errors.push(`index: ${i}, message: ${new BatchMintWriteLimitExceededError().message}`);
            break tokenClassLoop;
          }
        } catch (e) {
          // a single failure makes the whole batch uncommittable, so stop here
          // instead of performing further work that would only be discarded
          errors.push(`index: ${i}, message: ${e.message ?? ""}`);
          break tokenClassLoop;
        }
      }
    }
  }

  if (errors.length > 0) {
    throw new BatchMintError(errors);
  } else {
    return minted;
  }
}

export interface indexedMintOperations {
  callingOnBehalf: AuthorizedOnBehalf | string;
  mintOperations: MintOperationParams[];
}

export interface indexedMintOperationsByTokenClass {
  tokenClassKey: TokenClassKey;
  mintOperationsIndex: Record<string, indexedMintOperations>;
}

export function indexMintOperations(
  ctx: GalaChainContext,
  ops: MintOperationParams[]
): Record<string, indexedMintOperationsByTokenClass> {
  const mintIndex: Record<string, indexedMintOperationsByTokenClass> = {};

  for (let i = 0; i < ops.length; i++) {
    const callingOnBehalf = ops[i].authorizedOnBehalf ?? ctx.callingUser;
    const { collection, category, type, additionalKey } = ops[i].tokenClassKey;

    const tokenKey = tokenClassGroupKey(collection, category, type, additionalKey);

    if (mintIndex[tokenKey] === undefined) {
      const emptyIndexedTokenClass: indexedMintOperationsByTokenClass = {
        tokenClassKey: ops[i].tokenClassKey,
        mintOperationsIndex: {}
      };

      mintIndex[tokenKey] = emptyIndexedTokenClass;
    }

    const key = tokenClassGroupKey(`${callingOnBehalf}`, collection, category, type, additionalKey);

    if (mintIndex[tokenKey].mintOperationsIndex[key] === undefined) {
      const emptyIndexedMintOp: indexedMintOperations = {
        callingOnBehalf: ops[i].authorizedOnBehalf ?? ctx.callingUser,
        mintOperations: []
      };

      mintIndex[tokenKey].mintOperationsIndex[key] = emptyIndexedMintOp;
    }

    mintIndex[tokenKey].mintOperationsIndex[key].mintOperations.push(ops[i]);
  }

  return mintIndex;
}

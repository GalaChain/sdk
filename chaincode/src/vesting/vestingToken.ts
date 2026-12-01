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
  Allocation,
  ChainObject,
  FetchVestingTokenDto,
  TokenBalance,
  TokenClass,
  TokenClassKey,
  TokenInstance,
  TokenInstanceKey,
  UserAlias,
  ValidationFailedError,
  VestingToken,
  VestingTokenInfo
} from "@gala-chain/api";
import BigNumber from "bignumber.js";
import { plainToInstance } from "class-transformer";

import { fetchBalances } from "../balances";
import { lockToken } from "../locks";
import { MintTokenWithAllowanceParams, mintTokenWithAllowance } from "../mint";
import { resolveUserAlias } from "../services";
import { CreateTokenClassParams, createTokenClass } from "../token";
import { GalaChainContext } from "../types";
import { getObjectByKey, putChainObject } from "../utils";
import { VestingAllocationError, VestingNonFungibleError } from "./VestingError";

export interface CreateVestingTokenParams {
  network: string;
  tokenClass: TokenClassKey;
  isNonFungible: boolean;
  decimals: number;
  name: string;
  symbol: string;
  description: string;
  rarity?: string;
  image: string;
  contractAddress?: string;
  metadataAddress?: string;
  maxSupply: BigNumber;
  maxCapacity: BigNumber;
  totalMintAllowance: BigNumber;
  totalSupply: BigNumber;
  totalBurned: BigNumber;
  authorities: UserAlias[];
  startDate: number;
  vestingName: string;
  allocations: Allocation[];
  quantityLimit?: BigNumber;
}

export interface FetchVestingTokenParams {
  tokenClass: TokenClassKey;
  bookmark?: string | undefined;
  limit?: number | undefined;
}

export async function fetchVestingToken(
  ctx: GalaChainContext,
  params: FetchVestingTokenParams
): Promise<VestingTokenInfo> {
  if (params.limit !== undefined && params.limit > FetchVestingTokenDto.MAX_LIMIT) {
    throw new ValidationFailedError(
      `${FetchVestingTokenDto.MAX_LIMIT} is the maximum number of allocation balances ` +
        `per page permitted by this contract method, received request for ${params.limit} results.`
    );
  }
  const pageLimit = params.limit ?? FetchVestingTokenDto.DEFAULT_LIMIT;

  // Get the VestingToken object
  const vestingTokenKey = ChainObject.getCompositeKeyFromParts(VestingToken.INDEX_KEY, [
    params.tokenClass.collection,
    params.tokenClass.category,
    params.tokenClass.type,
    params.tokenClass.additionalKey
  ]);
  const vestingToken = await getObjectByKey(ctx, VestingToken, vestingTokenKey);

  const vestingTokenInfo = new VestingTokenInfo();
  vestingTokenInfo.vestingToken = vestingToken;
  vestingTokenInfo.allocationBalances = new Array<TokenBalance>();

  // A bookmark carries the index of the next allocation to read, so each call
  // only fetches a bounded page of balances instead of the whole set.
  const allocationCount = vestingToken.allocations.length;
  const startIndex = parseBookmark(params.bookmark, allocationCount);
  const endIndex = Math.min(startIndex + pageLimit, allocationCount);

  for (let i = startIndex; i < endIndex; i++) {
    const allocation = vestingToken.allocations[i];

    const balanceKey = new TokenBalance({
      collection: vestingToken.collection,
      category: vestingToken.category,
      type: vestingToken.type,
      additionalKey: vestingToken.additionalKey,
      owner: allocation.owner
    });

    const allocationBalance = await getObjectByKey(ctx, TokenBalance, balanceKey.getCompositeKey());

    vestingTokenInfo.allocationBalances.push(allocationBalance);
  }

  // An empty bookmark signals that the final page has been returned.
  vestingTokenInfo.bookmark = endIndex < allocationCount ? endIndex.toString() : "";

  return vestingTokenInfo;
}

function parseBookmark(bookmark: string | undefined, allocationCount: number): number {
  if (bookmark === undefined || bookmark === "") {
    return 0;
  }

  const index = Number(bookmark);
  if (!Number.isInteger(index) || index < 0 || index >= allocationCount) {
    throw new ValidationFailedError(`Invalid bookmark: ${bookmark}`);
  }

  return index;
}

export async function createVestingToken(
  ctx: GalaChainContext,
  params: CreateVestingTokenParams
): Promise<VestingToken> {
  // TODO validations

  // vesting locks tokens at the fungible instance, so a non-fungible class is not supported
  if (params.isNonFungible) {
    throw new VestingNonFungibleError();
  }

  // allocations add up to whatever of max supply remains unminted after the
  // supplied initial supply, since each allocation is minted on top of it
  const mintableSupply = params.maxSupply.minus(params.totalSupply);
  const allocationTotal = params.allocations.reduce(
    (sum, allocation) => sum.plus(allocation.quantity),
    new BigNumber(0)
  );
  if (!allocationTotal.isEqualTo(mintableSupply)) {
    throw new VestingAllocationError(params.maxSupply, params.totalSupply, allocationTotal);
  }

  const tokenClassParams: CreateTokenClassParams = {
    ...params
  };
  const tokenClassResponse = await createTokenClass(ctx, tokenClassParams);

  const tokenInstanceKey = plainToInstance(TokenInstanceKey, {
    ...params.tokenClass,
    instance: TokenInstance.FUNGIBLE_TOKEN_INSTANCE
  });

  // Resolve each allocation beneficiary to its canonical alias so minting,
  // locking and the persisted record all use the same key as later
  // beneficiary operations.
  const resolvedAllocations: Allocation[] = [];
  const allocationCount = params.allocations.length;
  for (let i = 0; i < allocationCount; i++) {
    const allocation: Allocation = params.allocations[i];
    const owner = await resolveUserAlias(ctx, allocation.owner);

    // Mint entire quantity to owner
    const mintParams: MintTokenWithAllowanceParams = {
      tokenClassKey: params.tokenClass,
      tokenInstance: new BigNumber(0),
      owner,
      quantity: allocation.quantity
    };
    const mintResponse = await mintTokenWithAllowance(ctx, mintParams);

    const vestingPeriodStart = params.startDate + daysToMilliseconds(allocation.cliff);
    let expires = vestingPeriodStart + daysToMilliseconds(allocation.vestingDays);

    // if after calculating expiration it turns out that it expires before now, set to now
    expires = Math.max(expires, ctx.txUnixTime);

    const verifyAuthorizedOnBehalf = async () => {
      return {
        callingOnBehalf: owner,
        callingUser: ctx.callingUser
      };
    };

    const lockResponse = await lockToken(ctx, {
      owner,
      lockAuthority: ctx.callingUser,
      tokenInstanceKey,
      quantity: allocation.quantity,
      name: `${params.vestingName}-${allocation.name}`,
      expires,
      verifyAuthorizedOnBehalf,
      vestingPeriodStart
    });

    resolvedAllocations.push(Object.assign(new Allocation(), allocation, { owner }));
  }

  // construct and save VestingToken object
  const vestingToken = new VestingToken();
  vestingToken.collection = params.tokenClass.collection;
  vestingToken.category = params.tokenClass.category;
  vestingToken.type = params.tokenClass.type;
  vestingToken.additionalKey = params.tokenClass.additionalKey;
  vestingToken.vestingName = params.vestingName;
  vestingToken.startDate = params.startDate;
  vestingToken.allocations = resolvedAllocations;

  await putChainObject(ctx, vestingToken);

  return vestingToken;
}

function daysToMilliseconds(days: number): number {
  return days * 1000 * 24 * 60 * 60;
}

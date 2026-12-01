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
  ErrorCode,
  FeeThresholdUses,
  FeeThresholdUsesKeyValueResult,
  FetchFeeThresholdUsesResDto,
  FetchFeeThresholdUsesWithPaginationDto,
  FetchFeeThresholdUsesWithPaginationResponse
} from "@gala-chain/api";
import BigNumber from "bignumber.js";
import { plainToInstance } from "class-transformer";

import { resolveUserAlias } from "../services";
import { GalaChainContext } from "../types";
import { getObjectByKey, getObjectsByPartialCompositeKeyWithPagination, takeUntilUndefined } from "../utils";

export interface FetchFeeThresholdUsesParams {
  feeCode: string;
  user: string;
}

/**
 * Query the chain world state for `FeeThresholdUses` entries. These entries
 * represent the (current) usage for a single on-chain identity within a
 * channel-operator defined time period. The on-chain entries are used to track
 * individual usage, which can trigger increasing fees as users hit usage thresholds
 * defined in the channel's Fee Schedule.
 *
 * @param ctx
 * @param data
 * @returns
 */
export async function fetchFeeThresholdUses(
  ctx: GalaChainContext,
  data: FetchFeeThresholdUsesParams
): Promise<FetchFeeThresholdUsesResDto> {
  const user = await resolveUserAlias(ctx, data.user);

  const useThresholdChainKey = ChainObject.getCompositeKeyFromParts(FeeThresholdUses.INDEX_KEY, [
    data.feeCode,
    user
  ]);

  // Only a missing record is a legitimate absence of usage. A read or parse failure is not
  // proof of absence, so propagate it instead of reporting a fresh zero record.
  const existingUseThreshold: FeeThresholdUses | ChainError = await getObjectByKey(
    ctx,
    FeeThresholdUses,
    useThresholdChainKey
  ).catch((e) => ChainError.from(e));

  if (existingUseThreshold instanceof ChainError && existingUseThreshold.code !== ErrorCode.NOT_FOUND) {
    throw existingUseThreshold;
  }

  const userFeeThresholdUses =
    (existingUseThreshold instanceof FeeThresholdUses ? existingUseThreshold : undefined) ??
    plainToInstance(FeeThresholdUses, {
      feeCode: data.feeCode,
      user,
      cumulativeUses: new BigNumber("0"),
      cumulativeFeeQuantity: new BigNumber("0")
    });

  const response = new FetchFeeThresholdUsesResDto();
  response.feeCode = userFeeThresholdUses.feeCode;
  response.user = userFeeThresholdUses.user;
  response.cumulativeUses = userFeeThresholdUses.cumulativeUses;
  response.cumulativeFeeQuantity = userFeeThresholdUses.cumulativeFeeQuantity;

  return response;
}

export interface FetchFeeThresholdUsesWithPaginationParams {
  feeCode?: string | undefined;
  bookmark?: string | undefined;
  limit?: number | undefined;
}

export async function fetchFeeThresholdUsesWithPagination(
  ctx: GalaChainContext,
  data: FetchFeeThresholdUsesWithPaginationParams
): Promise<FetchFeeThresholdUsesWithPaginationResponse> {
  const queryParams: string[] = takeUntilUndefined(data.feeCode);

  const getObjectsResponse = await getObjectsByPartialCompositeKeyWithPagination(
    ctx,
    FeeThresholdUses.INDEX_KEY,
    queryParams,
    FeeThresholdUses,
    data.bookmark,
    data.limit ?? FetchFeeThresholdUsesWithPaginationDto.DEFAULT_LIMIT
  );

  const response = new FetchFeeThresholdUsesWithPaginationResponse();
  response.nextPageBookmark = getObjectsResponse.metadata.bookmark;
  response.results = getObjectsResponse.results.map((result: FeeThresholdUses) => {
    return plainToInstance(FeeThresholdUsesKeyValueResult, {
      key: result.getCompositeKey(),
      value: result
    });
  });

  return response;
}

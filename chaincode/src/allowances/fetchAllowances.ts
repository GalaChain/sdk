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
import { AllowanceType, FetchAllowancesResponse, TokenAllowance } from "@gala-chain/api";

import { resolveUserAlias } from "../services";
import { GalaChainContext } from "../types";
import { getObjectsByPartialCompositeKey, getObjectsByPartialCompositeKeyWithPagination } from "../utils";
import { takeUntilUndefined } from "../utils";

export interface FetchAllowancesParams {
  collection?: string;
  category?: string;
  type?: string;
  additionalKey?: string;
  instance?: string;
  allowanceType?: AllowanceType;
  grantedTo: string;
  grantedBy?: string;
  created?: number;
}

const GRANTED_BY_KEY_POSITION = 7;
const CREATED_KEY_POSITION = 8;

/**
 * @description
 *
 * Query allowances from on-chain World State using the provided parameters.
 * The results will be sorted by creation date ascending (oldest first)
 *
 * If `grantedBy` is provided, but the remaining parameters that constitute
 * ChainKeys 0 through 7 on the `TokenAllowance` class definition are not all
 * provided, this function will scan a larger range of World State than is
 * returned. `grantedBy` (and `created`, see below) are checked against each
 * row's key while scanning that range, so a row that does not match is
 * skipped without being deserialized, but still counts toward the results
 * limit.
 *
 * `created` is ChainKey 8, the last one. It is only included in the indexed
 * lookup when `grantedBy` (ChainKey 7) was also included, otherwise it is
 * dropped to avoid skipping a ChainKey position, and checked the same way.
 *
 * The `@ChainKeys` that make up the World State index key are ordered,
 * and cannot be skipped when making partial composite key queries.
 * Be advised that broad queries can lead
 * to performance issues for large result sets.
 *
 * Non-paginated version, use `fetchAllowancesWithPagination()` if use case
 * expects large result sets.
 *
 * @param ctx
 * @param data
 * @returns Promise<TokenAllowance[]>
 */
export async function fetchAllowances(
  ctx: GalaChainContext,
  data: FetchAllowancesParams
): Promise<TokenAllowance[]> {
  // Resolve the queried user references to their canonical aliases before
  // building the index prefix, so a non-canonical reference (for example an
  // `eth|` address for a registered user) matches records stored by the
  // write paths under the canonical alias.
  const resolvedData = await resolveQueriedUsers(ctx, data);

  const grantedByParam = resolvedData.allowanceType === undefined ? undefined : resolvedData.grantedBy;

  const queryParams: string[] = takeUntilUndefined(
    resolvedData.grantedTo,
    resolvedData.collection,
    resolvedData.category,
    resolvedData.type,
    resolvedData.additionalKey,
    resolvedData.instance,
    resolvedData.allowanceType?.toString(),
    grantedByParam,
    grantedByParam === undefined ? undefined : resolvedData.created?.toString()
  );

  // ChainKeys 7 (`grantedBy`) and/or 8 (`created`) may not fit the indexed
  // prefix; apply them against each row's key parts while iterating instead,
  // so a non-matching row is skipped before deserialization but still counts
  // toward the results limit.
  const keyFilter = buildAllowanceKeyFilter(resolvedData, queryParams.length);

  const getObjectsResponse: TokenAllowance[] = await getObjectsByPartialCompositeKey(
    ctx,
    TokenAllowance.INDEX_KEY,
    queryParams,
    TokenAllowance,
    undefined,
    keyFilter
  );

  sort(getObjectsResponse);

  return getObjectsResponse;
}

/**
 * @description
 *
 * Query allowances from on-chain World State using the provided parameters.
 * The results will be sorted by creation date ascending (oldest first)
 *
 * Paginated version, replaces fetchAllowances() for use cases that
 * expect large result sets. Tuning the limit parameter to a reasonable
 * page size will optimize performance.
 *
 * @param ctx
 * @param data
 * @returns <Promise<FetchAllowancesResponse>
 */
export async function fetchAllowancesWithPagination(
  ctx: GalaChainContext,
  data: FetchAllowancesParams & { bookmark?: string; limit: number }
): Promise<FetchAllowancesResponse> {
  // Resolve the queried user references to their canonical aliases before
  // building the index prefix, so a non-canonical reference (for example an
  // `eth|` address for a registered user) matches records stored by the
  // write paths under the canonical alias.
  const resolvedData = await resolveQueriedUsers(ctx, data);

  const queryParams: string[] = takeUntilUndefined(
    resolvedData.grantedTo,
    resolvedData.collection,
    resolvedData.category,
    resolvedData.type,
    resolvedData.additionalKey,
    resolvedData.instance,
    resolvedData.allowanceType?.toString()
  );

  // `grantedBy` (ChainKey 7) is never part of this prefix; apply it against
  // each row's key parts while iterating instead of after the page is collected.
  const keyFilter: ((keyParts: string[]) => boolean) | undefined =
    resolvedData.grantedBy === undefined
      ? undefined
      : (keyParts) => keyParts[GRANTED_BY_KEY_POSITION] === resolvedData.grantedBy;

  const getObjectsResponse = await getObjectsByPartialCompositeKeyWithPagination(
    ctx,
    TokenAllowance.INDEX_KEY,
    queryParams,
    TokenAllowance,
    data.bookmark,
    data.limit,
    keyFilter
  );

  const response = new FetchAllowancesResponse();
  response.nextPageBookmark = getObjectsResponse.metadata.bookmark;
  response.results = getObjectsResponse.results;
  sort(response.results);

  return response;
}

// Resolves the `grantedTo` and `grantedBy` user references to their canonical
// aliases, matching how the write paths store them, and returns a copy of the
// params with the resolved values.
async function resolveQueriedUsers(
  ctx: GalaChainContext,
  data: FetchAllowancesParams
): Promise<FetchAllowancesParams> {
  return {
    ...data,
    grantedTo: await resolveUserAlias(ctx, data.grantedTo),
    grantedBy: data.grantedBy === undefined ? undefined : await resolveUserAlias(ctx, data.grantedBy)
  };
}

// Builds a predicate over split composite key parts for the `grantedBy`
// and/or `created` ChainKeys that could not be included in `queryParams`,
// so `getObjectsByPartialCompositeKey` can apply them while iterating and
// skip deserializing rows that do not match.
function buildAllowanceKeyFilter(
  data: FetchAllowancesParams,
  queryParamsLength: number
): ((keyParts: string[]) => boolean) | undefined {
  const grantedByIncluded = queryParamsLength > GRANTED_BY_KEY_POSITION;
  const needsGrantedByFilter = !grantedByIncluded && data.grantedBy !== undefined;
  const needsCreatedFilter = !grantedByIncluded && data.created !== undefined;

  if (!needsGrantedByFilter && !needsCreatedFilter) {
    return undefined;
  }

  return (keyParts: string[]): boolean => {
    if (needsGrantedByFilter && keyParts[GRANTED_BY_KEY_POSITION] !== data.grantedBy) {
      return false;
    }
    if (needsCreatedFilter && keyParts[CREATED_KEY_POSITION] !== data.created?.toString()) {
      return false;
    }
    return true;
  };
}

// Sort the items ascending by date
function sort(results: TokenAllowance[]): void {
  results.sort((a: TokenAllowance, b: TokenAllowance): number => (a.created < b.created ? -1 : 1));
}

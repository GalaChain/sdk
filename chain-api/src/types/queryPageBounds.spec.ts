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
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

import { signatures } from "../utils";
import { TokenInstanceQueryKey } from "./TokenInstance";
import { FetchTokenInstanceMetadataWithPaginationDto } from "./TokenInstanceMetadata";
import { FetchAllowancesDto } from "./allowance";
import { FetchBurnCountersWithPaginationDto, FetchBurnsDto } from "./burn";
import { ChainCallDTO, GetObjectHistoryDto } from "./dtos";
import {
  FetchFeeAuthorizationsDto,
  FetchFeeChannelPaymentsDto,
  FetchFeeCreditReceiptsDto,
  FetchFeePendingBalancesDto,
  FetchFeeThresholdUsesWithPaginationDto
} from "./fee";
import { FetchMintRequestsDto, FetchTokenMintConfigurationsDto } from "./mint";
import { FetchNftCollectionAuthorizationsWithPaginationDto } from "./nftCollection";
import { FetchOracleAssertionsDto, FetchOracleDefinitionsDto } from "./oracle";
import { FetchTokenSwapsByInstanceDto, FetchTokenSwapsByUserDto } from "./swap";
import { FetchBalancesWithPaginationDto, FetchTokenClassesWithPaginationDto } from "./token";

it("should reject a token query key that skips a component", async () => {
  const gapped = plainToInstance(TokenInstanceQueryKey, { collection: "TEST", type: "Potion" });
  const errors = await validate(gapped);

  expect(errors.map((error) => error.property)).toContain("category");
  expect(() => gapped.toQueryParams()).toThrow(/omitted component/);

  const prefix = plainToInstance(TokenInstanceQueryKey, { collection: "TEST", category: "Item" });
  expect(await validate(prefix)).toEqual([]);
  expect(prefix.toQueryParams()).toEqual(["TEST", "Item"]);
});

it("should reject a burn query that skips a component or uses a non-string instance", async () => {
  const gapped = await validate(
    plainToInstance(FetchBurnsDto, { burnedBy: "client|testUser1", type: "Potion" })
  );
  const instance = await validate(
    plainToInstance(FetchBurnsDto, {
      burnedBy: "client|testUser1",
      collection: "TEST",
      category: "Item",
      type: "Potion",
      additionalKey: "Elixir",
      instance: 12
    })
  );
  const prefix = await validate(
    plainToInstance(FetchBurnsDto, { burnedBy: "client|testUser1", collection: "TEST" })
  );

  expect(gapped.map((error) => error.property)).toEqual(expect.arrayContaining(["collection", "category"]));
  expect(instance.map((error) => error.property)).toContain("instance");
  expect(prefix).toEqual([]);
});

it("should reject a page size outside 1 to 10000", async () => {
  const dtoClasses = [
    FetchFeeAuthorizationsDto,
    FetchNftCollectionAuthorizationsWithPaginationDto,
    FetchOracleDefinitionsDto
  ];

  for (const dtoClass of dtoClasses) {
    const zero = await validate(plainToInstance(dtoClass, { limit: 0 }));
    const fraction = await validate(plainToInstance(dtoClass, { limit: 1.5 }));
    const tooLarge = await validate(plainToInstance(dtoClass, { limit: 10001 }));
    const allowed = await validate(plainToInstance(dtoClass, { limit: 100 }));

    expect(zero.map((error) => error.property)).toContain("limit");
    expect(fraction.map((error) => error.property)).toContain("limit");
    expect(tooLarge.map((error) => error.property)).toContain("limit");
    expect(allowed.map((error) => error.property)).not.toContain("limit");
  }
});

it("should reject an object history limit outside 1 to 10000", async () => {
  const zero = await validate(plainToInstance(GetObjectHistoryDto, { objectId: "key1", limit: 0 }));
  const fraction = await validate(plainToInstance(GetObjectHistoryDto, { objectId: "key1", limit: 1.5 }));
  const tooLarge = await validate(plainToInstance(GetObjectHistoryDto, { objectId: "key1", limit: 10001 }));
  const allowed = await validate(plainToInstance(GetObjectHistoryDto, { objectId: "key1", limit: 100 }));
  const omitted = await validate(plainToInstance(GetObjectHistoryDto, { objectId: "key1" }));

  expect(zero.map((error) => error.property)).toContain("limit");
  expect(fraction.map((error) => error.property)).toContain("limit");
  expect(tooLarge.map((error) => error.property)).toContain("limit");
  expect(allowed).toEqual([]);
  expect(omitted).toEqual([]);
});

it("should reject an empty object history bookmark and accept a non-empty one", async () => {
  const empty = await validate(plainToInstance(GetObjectHistoryDto, { objectId: "key1", bookmark: "" }));
  const provided = await validate(plainToInstance(GetObjectHistoryDto, { objectId: "key1", bookmark: "3" }));

  expect(empty.map((error) => error.property)).toContain("bookmark");
  expect(provided).toEqual([]);
});

it("should leave an omitted limit unset while keeping its own default within bounds", async () => {
  const dtoClasses = [
    FetchFeeAuthorizationsDto,
    FetchNftCollectionAuthorizationsWithPaginationDto,
    FetchOracleAssertionsDto,
    FetchFeeChannelPaymentsDto,
    FetchFeeCreditReceiptsDto,
    FetchFeePendingBalancesDto,
    FetchFeeThresholdUsesWithPaginationDto,
    FetchTokenInstanceMetadataWithPaginationDto,
    FetchBurnCountersWithPaginationDto,
    FetchTokenClassesWithPaginationDto,
    FetchBalancesWithPaginationDto,
    FetchTokenSwapsByInstanceDto,
    FetchTokenSwapsByUserDto
  ];

  for (const dtoClass of dtoClasses) {
    const omitted = plainToInstance(dtoClass, {});

    // The default is applied where the limit is used, not stored on the parsed DTO,
    // so an omitted limit must stay undefined and the default must fit the bound.
    expect(omitted.limit).toBeUndefined();
    expect(dtoClass.DEFAULT_LIMIT).toBeLessThanOrEqual(dtoClass.MAX_LIMIT);
    expect(await validate(omitted)).toEqual([]);
  }
});

it("should leave an omitted limit unset given required properties", async () => {
  const allowances = plainToInstance(FetchAllowancesDto, { grantedTo: "client|testUser1" });
  expect(allowances.limit).toBeUndefined();
  expect(await validate(allowances)).toEqual([]);

  const burns = plainToInstance(FetchBurnsDto, { burnedBy: "client|testUser1" });
  expect(burns.limit).toBeUndefined();
  expect(await validate(burns)).toEqual([]);

  const mintRequests = plainToInstance(FetchMintRequestsDto, {
    collection: "TEST",
    category: "Item",
    type: "Potion",
    additionalKey: "none",
    startTimestamp: 0,
    endTimestamp: 1
  });
  expect(mintRequests.limit).toBeUndefined();
  expect(await validate(mintRequests)).toEqual([]);

  const mintConfigurations = plainToInstance(FetchTokenMintConfigurationsDto, { bookmark: "" });
  expect(mintConfigurations.limit).toBeUndefined();
  expect(await validate(mintConfigurations)).toEqual([]);

  const objectHistory = plainToInstance(GetObjectHistoryDto, { objectId: "key1" });
  expect(objectHistory.limit).toBeUndefined();
  expect(await validate(objectHistory)).toEqual([]);
});

it("should verify a signature over a payload that omits the limit", () => {
  const dtoClasses = [
    FetchAllowancesDto,
    GetObjectHistoryDto,
    FetchMintRequestsDto,
    FetchFeeChannelPaymentsDto,
    FetchFeeAuthorizationsDto,
    FetchNftCollectionAuthorizationsWithPaginationDto,
    FetchOracleAssertionsDto,
    FetchTokenClassesWithPaginationDto,
    FetchBalancesWithPaginationDto
  ];

  for (const dtoClass of dtoClasses) {
    // Given a client that signs a payload without a limit
    const { privateKey, publicKey } = signatures.genKeyPair();
    const dto = new dtoClass();
    delete (dto as { limit?: number }).limit;
    dto.sign(privateKey);

    // When the chain parses the signed payload back into the DTO class
    const parsed = ChainCallDTO.deserialize<InstanceType<typeof dtoClass>>(dtoClass, dto.serialize());

    // Then no default limit is injected and the signature still verifies
    expect(parsed.limit).toBeUndefined();
    expect(parsed.isSignatureValid(publicKey)).toBe(true);
  }
});

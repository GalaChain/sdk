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
import { BatchDto, GalaChainResponse, GalaChainResponseType, randomUniqueKey } from "@gala-chain/api";
import {
  AdminChainClients,
  ChainClient,
  ChainUser,
  CommonContractAPI,
  TestClients,
  commonContractAPI
} from "@gala-chain/client";
import { transactionErrorKey, transactionSuccess } from "@gala-chain/test";
import { plainToInstance } from "class-transformer";

import {
  AppleTree,
  AppleTreeDto,
  FetchTreesDto,
  PagedTreesDto,
  PickAppleDto,
  PlantAppleTreesDto,
  Variety
} from "../src/apples";
import { PlantAppleTreeDto } from "../src/apples/dtos";
import { mockedOperation } from "./mockedOperation";

jest.setTimeout(30000);

describe("Apple trees", () => {
  const appleContractConfig = {
    apples: {
      channel: "product-channel",
      chaincode: "basic-product",
      contract: "AppleContract",
      api: appleContractAPI
    }
  };
  let client: AdminChainClients<typeof appleContractConfig>;
  let user: ChainUser;
  let user2: ChainUser;

  beforeAll(async () => {
    client = await TestClients.createForAdmin(appleContractConfig);
    user = ChainUser.withRandomKeys();
    user2 = ChainUser.withRandomKeys();
  });

  afterAll(async () => {
    await client.disconnect();
  });

  test("Plant a bunch of trees", async () => {
    // Given
    const dto = user.sign(
      new PlantAppleTreesDto(
        [
          new AppleTreeDto(Variety.GALA, 1),
          new AppleTreeDto(Variety.GOLDEN_DELICIOUS, 2),
          new AppleTreeDto(Variety.GALA, 3)
        ],
        randomUniqueKey()
      ).withOperation(mockedOperation("AppleContract:PlantTrees"))
    );

    // When
    const response = await client.apples.PlantTrees(dto);

    // Then
    expect(response).toEqual(transactionSuccess());
  });

  test("Fetch GALA trees planted by a user", async () => {
    // Given
    const dto = user.sign(
      new FetchTreesDto(user.identityKey, Variety.GALA).withOperation(
        mockedOperation("AppleContract:FetchTrees")
      )
    );

    // When
    const response = await client.apples.FetchTrees(dto);

    // Then
    expect(response).toEqual(
      transactionSuccess({
        trees: [
          expect.objectContaining({ plantedBy: user.identityKey, variety: Variety.GALA, index: 1 }),
          expect.objectContaining({ plantedBy: user.identityKey, variety: Variety.GALA, index: 3 })
        ],
        bookmark: ""
      })
    );
  });

  test("Fail to pick a GOLDEN_DELICIOUS apple because tree is too young", async () => {
    // Given
    const dto = user.sign(
      new PickAppleDto(user.identityKey, Variety.GOLDEN_DELICIOUS, 2, randomUniqueKey()).withOperation(
        mockedOperation("AppleContract:PickApple")
      )
    );

    // When
    const response = await client.apples.PickApple(dto);

    // Then
    expect(response).toEqual(transactionErrorKey("NO_APPLES_LEFT"));
  });

  test("Support Dry Run operations", async () => {
    // Given
    const dto = new PlantAppleTreeDto(Variety.HONEYCRISP, 10, randomUniqueKey());
    const saved = new AppleTree(user.identityKey, Variety.HONEYCRISP, 10, new Date().getTime());

    // When
    const response = await client.apples.DryRun("PlantTree", user.publicKey, dto);

    // Then
    expect(response).toEqual(
      transactionSuccess({
        response: { Status: GalaChainResponseType.Success },
        reads: {
          [`\u0000GCUP\u0000${user.ethAddress}\u0000`]: expect.any(String),
          [`\u0000UNTX\u0000${dto.uniqueKey}\u0000`]: "",
          // A key read before it is written stays in the read set rather than being evicted.
          [saved.getCompositeKey()]: "",
          [`\u0000UNTX\u0000${user.identityKey}\u0000${dto.uniqueKey}\u0000`]: ""
        },
        writes: {
          [saved.getCompositeKey()]: expect.any(String),
          [`\u0000UNTX\u0000${user.identityKey}\u0000${dto.uniqueKey}\u0000`]: expect.any(String)
        },
        deletes: {}
      })
    );
  });

  test("Support Batch operations", async () => {
    // Given
    const plant = new PlantAppleTreeDto(Variety.HONEYCRISP, 10, randomUniqueKey());
    const pick1 = new PickAppleDto(user.identityKey, plant.variety, plant.index, randomUniqueKey());
    const pick2 = new PickAppleDto(user.identityKey, plant.variety, plant.index, randomUniqueKey());

    const batch = plainToInstance(BatchDto, {
      uniqueKey: randomUniqueKey(),
      operations: [
        {
          method: "PickApple",
          dto: user.sign(pick1.withOperation(mockedOperation("AppleContract:PickApple")))
        },
        {
          method: "PlantTree",
          dto: user.sign(plant.withOperation(mockedOperation("AppleContract:PlantTree")))
        },
        {
          method: "PickApple",
          dto: user2.sign(pick2.withOperation(mockedOperation("AppleContract:PickApple")))
        }
      ]
    });

    // When
    const response = await client.apples.BatchSubmit(batch);

    // Then
    expect(response).toEqual(
      transactionSuccess([
        transactionErrorKey("OBJECT_NOT_FOUND"),
        transactionSuccess(),
        transactionErrorKey("NO_APPLES_LEFT")
      ])
    );
  });
});

interface AppleContractAPI {
  PlantTree(dto: AppleTreeDto): Promise<GalaChainResponse<void>>;
  PlantTrees(dto: PlantAppleTreesDto): Promise<GalaChainResponse<void>>;
  FetchTrees(dto: FetchTreesDto): Promise<GalaChainResponse<PagedTreesDto>>;
  PickApple(dto: PickAppleDto): Promise<GalaChainResponse<void>>;
}

function appleContractAPI(client: ChainClient): AppleContractAPI & CommonContractAPI {
  return {
    ...commonContractAPI(client),

    PlantTree(dto: PlantAppleTreeDto) {
      return client.submitTransaction("PlantTree", dto) as Promise<GalaChainResponse<void>>;
    },

    PlantTrees(dto: PlantAppleTreesDto) {
      return client.submitTransaction("PlantTrees", dto) as Promise<GalaChainResponse<void>>;
    },

    FetchTrees(dto: FetchTreesDto) {
      return client.evaluateTransaction("FetchTrees", dto) as Promise<GalaChainResponse<PagedTreesDto>>;
    },

    PickApple(dto: PickAppleDto) {
      return client.submitTransaction("PickApple", dto) as Promise<GalaChainResponse<void>>;
    }
  };
}

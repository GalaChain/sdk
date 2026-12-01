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
  CreateTokenClassDto,
  CreateVestingTokenDto,
  FetchVestingTokenDto,
  TokenBalance,
  TokenClass,
  TokenClassKey,
  TokenHold,
  VestingToken,
  asValidUserAlias,
  createValidDTO,
  createValidSubmitDTO
} from "@gala-chain/api";
import { fixture, randomize, transactionError, transactionSuccess, users, writesMap } from "@gala-chain/test";
import BigNumber from "bignumber.js";
import { plainToInstance } from "class-transformer";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { currency } from "../testdata/index";
import { GalaChainContext } from "../types";
import { fetchVestingToken } from "./vestingToken";

describe("VestingToken", () => {
  const tokenClassKey = new TokenClassKey();
  tokenClassKey.collection = randomize("TEST");
  tokenClassKey.category = "Unit";
  tokenClassKey.type = "none";
  tokenClassKey.additionalKey = "none";

  test("Create Vesting Token", async () => {
    // Given
    const createTokenClassDto = new CreateTokenClassDto();
    const tokenClassKey = new TokenClassKey();
    tokenClassKey.collection = randomize("TEST");
    tokenClassKey.category = "Unit";
    tokenClassKey.type = "none";
    tokenClassKey.additionalKey = "none";

    // Gross - probably a lot of defaults/optionals I could leave off
    createTokenClassDto.network = currency.tokenClass().network;
    createTokenClassDto.decimals = currency.tokenClass().decimals;
    createTokenClassDto.maxCapacity = new BigNumber(1000);
    createTokenClassDto.maxSupply = new BigNumber(1000);
    createTokenClassDto.tokenClass = tokenClassKey;
    createTokenClassDto.name = currency.tokenClass().name;
    createTokenClassDto.symbol = currency.tokenClass().symbol;
    createTokenClassDto.description = currency.tokenClass().description;
    createTokenClassDto.totalMintAllowance = currency.tokenClass().totalMintAllowance;
    createTokenClassDto.totalBurned = currency.tokenClass().totalBurned;
    createTokenClassDto.contractAddress = currency.tokenClass().contractAddress;
    createTokenClassDto.metadataAddress = currency.tokenClass().metadataAddress;
    createTokenClassDto.rarity = currency.tokenClass().rarity;
    createTokenClassDto.image = currency.tokenClass().image;
    createTokenClassDto.isNonFungible = currency.tokenClass().isNonFungible;
    createTokenClassDto.authorities = currency.tokenClass().authorities;

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .caClientIdentity("client|admin", "CuratorOrg")
      .registeredUsers(users.admin);

    const vestingTokenDto: CreateVestingTokenDto = await createValidSubmitDTO(CreateVestingTokenDto, {
      tokenClass: createTokenClassDto,
      startDate: ctx.txUnixTime + 1000 * 60,
      vestingName: "SuperTokenTGE",
      allocations: [
        {
          name: "allocation1",
          owner: users.testUser1.identityKey,
          quantity: new BigNumber(100),
          cliff: 90,
          vestingDays: 1
        },
        {
          name: "allocation2",
          owner: users.testUser2.identityKey,
          quantity: new BigNumber(50),
          cliff: 1,
          vestingDays: 2
        },
        {
          name: "allocation3",
          owner: users.admin.identityKey,
          quantity: new BigNumber(850),
          cliff: 0,
          vestingDays: 10
        }
      ]
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:CreateVestingToken")
      .signed(users.admin.privateKey);

    // When
    const response = await contract.CreateVestingToken(ctx, vestingTokenDto);

    // Then
    // VestingToken (basic vesting token info)
    expect(response).toEqual(transactionSuccess());

    // Should have:
    // New Token class with supply=max
    // A balance for each allocation with locks
    // VestingToken object
    const allocation1 = vestingTokenDto.allocations[0];
    const allocation2 = vestingTokenDto.allocations[1];
    const allocation3 = vestingTokenDto.allocations[2];

    expect(getWrites()).toMatchObject(
      writesMap(
        plainToInstance(TokenBalance, {
          ...currency.tokenBalance(),
          ...tokenClassKey,
          owner: users.testUser1.identityKey,
          quantity: allocation1.quantity,
          lockedHolds: [
            plainToInstance(TokenHold, {
              created: ctx.txUnixTime,
              createdBy: users.testUser1.identityKey,
              expires:
                vestingTokenDto.startDate +
                1000 * 24 * 60 * 60 * (allocation1.cliff + allocation1.vestingDays),
              instanceId: new BigNumber(0),
              lockAuthority: users.admin.identityKey,
              name: "SuperTokenTGE-allocation1",
              quantity: allocation1.quantity,
              vestingPeriodStart: vestingTokenDto.startDate + 1000 * 24 * 60 * 60 * allocation1.cliff
            })
          ]
        }),
        plainToInstance(TokenBalance, {
          ...currency.tokenBalance(),
          ...tokenClassKey,
          owner: users.testUser2.identityKey,
          quantity: allocation2.quantity,
          lockedHolds: [
            plainToInstance(TokenHold, {
              created: ctx.txUnixTime,
              createdBy: users.testUser2.identityKey,
              expires:
                vestingTokenDto.startDate +
                1000 * 24 * 60 * 60 * (allocation2.cliff + allocation2.vestingDays),
              instanceId: new BigNumber(0),
              lockAuthority: users.admin.identityKey,
              name: "SuperTokenTGE-allocation2",
              quantity: allocation2.quantity,
              vestingPeriodStart: vestingTokenDto.startDate + 1000 * 24 * 60 * 60 * allocation2.cliff
            })
          ]
        }),
        plainToInstance(TokenBalance, {
          ...currency.tokenBalance(),
          ...tokenClassKey,
          owner: users.admin.identityKey,
          quantity: allocation3.quantity,
          lockedHolds: [
            plainToInstance(TokenHold, {
              created: ctx.txUnixTime,
              createdBy: users.admin.identityKey,
              expires:
                vestingTokenDto.startDate +
                1000 * 24 * 60 * 60 * (allocation3.cliff + allocation3.vestingDays),
              instanceId: new BigNumber(0),
              lockAuthority: users.admin.identityKey,
              name: "SuperTokenTGE-allocation3",
              quantity: allocation3.quantity,
              vestingPeriodStart: vestingTokenDto.startDate
            })
          ]
        }),
        plainToInstance(TokenClass, {
          ...currency.tokenClass(),
          collection: tokenClassKey.collection,
          category: tokenClassKey.category,
          type: tokenClassKey.type,
          totalSupply: new BigNumber(1000),
          maxCapacity: new BigNumber(1000),
          maxSupply: new BigNumber(1000)
        }),
        plainToInstance(VestingToken, {
          ...tokenClassKey,
          vestingName: vestingTokenDto.vestingName,
          startDate: vestingTokenDto.startDate,
          allocations: vestingTokenDto.allocations
        })
      )
    );
  });

  test("Create Vesting Token resolves allocation beneficiaries to their aliases", async () => {
    // Given
    const createTokenClassDto = new CreateTokenClassDto();
    const tokenClassKey = new TokenClassKey();
    tokenClassKey.collection = randomize("TEST");
    tokenClassKey.category = "Unit";
    tokenClassKey.type = "none";
    tokenClassKey.additionalKey = "none";

    createTokenClassDto.network = currency.tokenClass().network;
    createTokenClassDto.decimals = currency.tokenClass().decimals;
    createTokenClassDto.maxCapacity = new BigNumber(1000);
    createTokenClassDto.maxSupply = new BigNumber(1000);
    createTokenClassDto.tokenClass = tokenClassKey;
    createTokenClassDto.name = currency.tokenClass().name;
    createTokenClassDto.symbol = currency.tokenClass().symbol;
    createTokenClassDto.description = currency.tokenClass().description;
    createTokenClassDto.totalMintAllowance = currency.tokenClass().totalMintAllowance;
    createTokenClassDto.totalBurned = currency.tokenClass().totalBurned;
    createTokenClassDto.contractAddress = currency.tokenClass().contractAddress;
    createTokenClassDto.metadataAddress = currency.tokenClass().metadataAddress;
    createTokenClassDto.rarity = currency.tokenClass().rarity;
    createTokenClassDto.image = currency.tokenClass().image;
    createTokenClassDto.isNonFungible = currency.tokenClass().isNonFungible;
    createTokenClassDto.authorities = currency.tokenClass().authorities;

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .caClientIdentity("client|admin", "CuratorOrg")
      .registeredUsers(users.admin, users.testUser1);

    // The beneficiary is supplied by an equivalent eth| reference, while the
    // user is registered under a client| alias.
    const vestingTokenDto: CreateVestingTokenDto = await createValidSubmitDTO(CreateVestingTokenDto, {
      tokenClass: createTokenClassDto,
      startDate: ctx.txUnixTime + 1000 * 60,
      vestingName: "SuperTokenTGE",
      allocations: [
        {
          name: "allocation1",
          owner: asValidUserAlias(`eth|${users.testUser1.ethAddress}`),
          quantity: new BigNumber(1000),
          cliff: 0,
          vestingDays: 10
        }
      ]
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:CreateVestingToken")
      .signed(users.admin.privateKey);

    // When
    const response = await contract.CreateVestingToken(ctx, vestingTokenDto);

    // Then
    expect(response).toEqual(transactionSuccess());

    // The balance, hold and persisted allocation use the resolved client alias.
    expect(getWrites()).toMatchObject(
      writesMap(
        plainToInstance(TokenBalance, {
          ...currency.tokenBalance(),
          ...tokenClassKey,
          owner: users.testUser1.identityKey,
          quantity: new BigNumber(1000),
          lockedHolds: [
            plainToInstance(TokenHold, {
              created: ctx.txUnixTime,
              createdBy: users.testUser1.identityKey,
              expires: vestingTokenDto.startDate + 1000 * 24 * 60 * 60 * 10,
              instanceId: new BigNumber(0),
              lockAuthority: users.admin.identityKey,
              name: "SuperTokenTGE-allocation1",
              quantity: new BigNumber(1000),
              vestingPeriodStart: vestingTokenDto.startDate
            })
          ]
        }),
        plainToInstance(VestingToken, {
          ...tokenClassKey,
          vestingName: vestingTokenDto.vestingName,
          startDate: vestingTokenDto.startDate,
          allocations: [
            {
              name: "allocation1",
              owner: users.testUser1.identityKey,
              quantity: new BigNumber(1000),
              cliff: 0,
              vestingDays: 10
            }
          ]
        })
      )
    );
  });

  test("Fetch Vesting Token Info", async () => {
    // Given
    const vestingTokenClassKey = new TokenClassKey();
    vestingTokenClassKey.collection = randomize("TEST");
    vestingTokenClassKey.category = "Unit";
    vestingTokenClassKey.type = "none";
    vestingTokenClassKey.additionalKey = "none";

    const vestingToken = new VestingToken();
    vestingToken.collection = vestingTokenClassKey.collection;
    vestingToken.category = "Unit";
    vestingToken.type = "none";
    vestingToken.additionalKey = "none";
    vestingToken.allocations = [];
    vestingToken.startDate = 123;
    vestingToken.vestingName = "SuperTokenTGE";

    const fetchVestingTokenDto: FetchVestingTokenDto = await createValidDTO(FetchVestingTokenDto, {
      tokenClasses: vestingTokenClassKey
    });

    const { ctx, contract } = fixture(GalaChainTokenContract).savedState(vestingToken);

    // When
    const response = await contract.FetchVestingTokens(ctx, fetchVestingTokenDto);

    // Then
    expect(response).toEqual(transactionSuccess());
  });

  test("Fetch Vesting Token Info returns allocation balances one bounded page at a time", async () => {
    // Given
    const vestingTokenClassKey = new TokenClassKey();
    vestingTokenClassKey.collection = randomize("TEST");
    vestingTokenClassKey.category = "Unit";
    vestingTokenClassKey.type = "none";
    vestingTokenClassKey.additionalKey = "none";

    const owners = [users.testUser1, users.testUser2, users.admin].map((u) => u.identityKey);

    const vestingToken = new VestingToken();
    vestingToken.collection = vestingTokenClassKey.collection;
    vestingToken.category = "Unit";
    vestingToken.type = "none";
    vestingToken.additionalKey = "none";
    vestingToken.startDate = 123;
    vestingToken.vestingName = "SuperTokenTGE";
    vestingToken.allocations = owners.map((owner, i) =>
      plainToInstance(Allocation, {
        name: `allocation${i + 1}`,
        owner,
        quantity: new BigNumber(100),
        cliff: 0,
        vestingDays: 1
      })
    );

    const balances = owners.map(
      (owner) =>
        new TokenBalance({
          collection: vestingTokenClassKey.collection,
          category: "Unit",
          type: "none",
          additionalKey: "none",
          owner
        })
    );

    const { ctx } = fixture(GalaChainTokenContract).savedState(vestingToken, ...balances);

    // When
    const firstPage = await fetchVestingToken(ctx as GalaChainContext, {
      tokenClass: vestingTokenClassKey,
      limit: 2
    });
    const secondPage = await fetchVestingToken(ctx as GalaChainContext, {
      tokenClass: vestingTokenClassKey,
      limit: 2,
      bookmark: firstPage.bookmark
    });

    // Then
    expect(firstPage.allocationBalances.map((b) => b.owner)).toEqual([owners[0], owners[1]]);
    expect(firstPage.bookmark).toEqual("2");
    expect(secondPage.allocationBalances.map((b) => b.owner)).toEqual([owners[2]]);
    expect(secondPage.bookmark).toEqual("");
  });

  test("Fetch Vesting Token Info rejects a limit above the permitted maximum", async () => {
    // Given
    const vestingTokenClassKey = new TokenClassKey();
    vestingTokenClassKey.collection = randomize("TEST");
    vestingTokenClassKey.category = "Unit";
    vestingTokenClassKey.type = "none";
    vestingTokenClassKey.additionalKey = "none";

    const { ctx } = fixture(GalaChainTokenContract);

    // When & Then
    await expect(
      fetchVestingToken(ctx as GalaChainContext, {
        tokenClass: vestingTokenClassKey,
        limit: FetchVestingTokenDto.MAX_LIMIT + 1
      })
    ).rejects.toThrow(`${FetchVestingTokenDto.MAX_LIMIT} is the maximum number of allocation balances`);
  });
});

describe("Token Hold Helpers", () => {
  const newLockedHold = (vestingPeriodStart: number | undefined, expires: number | undefined = undefined) =>
    new TokenHold({
      createdBy: asValidUserAlias("client|me"),
      instanceId: new BigNumber(0),
      quantity: new BigNumber(1000),
      created: 10,
      expires: expires ?? 100,
      name: "test hold",
      lockAuthority: asValidUserAlias("client|me"),
      vestingPeriodStart: vestingPeriodStart
    });

  test("isVestingHold returns true when vestingStartPeriod not undefined", () => {
    const vestedLockedHold = newLockedHold(25);

    expect(vestedLockedHold.isVestingHold()).toEqual(true);

    const unVestedLockedHold = newLockedHold(undefined);
    expect(unVestedLockedHold.isVestingHold()).toEqual(false);
  });

  test("isVestingStarted returns true when vestingStartPeriod defined and current time > vestingStartPeriod", () => {
    const currentTime = 30;

    const unVestedLockedHold = newLockedHold(undefined);
    expect(unVestedLockedHold.isVestingStarted(currentTime)).toEqual(false);

    const vestedLockedHold = newLockedHold(25);
    expect(vestedLockedHold.isVestingStarted(currentTime)).toEqual(true);
    expect(vestedLockedHold.isVestingStarted(currentTime + 100)).toEqual(true);
  });

  test("timeSinceStart returns correct value when vestingStartPeriod defined and current time > vestingStartPeriod", () => {
    const currentTime = 30;

    const unVestedLockedHold = newLockedHold(undefined);
    expect(unVestedLockedHold.timeSinceStart(currentTime)).toEqual(0);

    const vestedLockedHold = newLockedHold(25);
    expect(vestedLockedHold.timeSinceStart(currentTime)).toEqual(5);
    expect(vestedLockedHold.timeSinceStart(currentTime + 100)).toEqual(105);
  });

  test("totalTimeOfVestingPeriod returns true when vestingStartPeriod defined and current time > vestingStartPeriod", () => {
    const unVestedLockedHold = newLockedHold(undefined);
    expect(unVestedLockedHold.totalTimeOfVestingPeriod()).toEqual(0);

    const vestedLockedHold = newLockedHold(25);
    expect(vestedLockedHold.totalTimeOfVestingPeriod()).toEqual(75);
  });

  test("getLockedVestingQuantity", () => {
    let currentTime = 80;

    const unVestedLockedHold = newLockedHold(undefined);
    expect(unVestedLockedHold.getLockedVestingQuantity(currentTime)).toEqual(new BigNumber(0));

    // 1000 / 50 = 20 per period (day)
    // 100 - 80 = 20 periods (day)
    // 20 * 20 = 400
    let vestedLockedHold = newLockedHold(50);
    expect(vestedLockedHold.getLockedVestingQuantity(currentTime)).toEqual(new BigNumber(400));

    // 1000 / 4 = 250 per period (day)
    // (CT + 3 days) - CT = 3 periods (day)
    // 3 * 250 = 750
    const oneDay = 1000 * 60 * 60 * 24;
    currentTime = 1738939680;
    // starts one day before current time, expires three days after
    vestedLockedHold = newLockedHold(currentTime - oneDay, currentTime + 3 * oneDay);
    expect(vestedLockedHold.getLockedVestingQuantity(currentTime)).toEqual(new BigNumber(750));
  });

  test("stores a vesting start of zero", () => {
    const hold = newLockedHold(0);

    expect(hold.vestingPeriodStart).toEqual(0);
    expect(hold.isVestingHold()).toEqual(true);
  });

  test("returns a defined locked quantity when the vesting period has no duration", () => {
    const hold = newLockedHold(50, 50);

    expect(hold.getLockedVestingQuantity(50).isNaN()).toEqual(false);
    expect(hold.getLockedVestingQuantity(50)).toEqual(new BigNumber(0));
  });

  test("getLockedVestingQuantity preserves precision with large time values", () => {
    // This test verifies the fix for rounding errors with large millisecond values
    // Using realistic vesting scenario: 100 tokens over 365 days (in milliseconds)
    const oneDay = 1000 * 60 * 60 * 24;
    const oneYear = oneDay * 365;
    const startTime = 1700000000000; // realistic timestamp in ms
    const quantity = new BigNumber(100);

    const vestingHold = new TokenHold({
      createdBy: asValidUserAlias("client|me"),
      instanceId: new BigNumber(0),
      quantity: quantity,
      created: startTime,
      expires: startTime + oneYear,
      name: "yearly vesting",
      lockAuthority: asValidUserAlias("client|me"),
      vestingPeriodStart: startTime
    });

    // At halfway point (6 months), 50% should be vested, 50% locked
    const halfwayTime = startTime + oneYear / 2;
    const lockedAtHalfway = vestingHold.getLockedVestingQuantity(halfwayTime);
    expect(lockedAtHalfway.toNumber()).toEqual(50);

    // At 25% through, 75% should still be locked
    const quarterTime = startTime + oneYear / 4;
    const lockedAtQuarter = vestingHold.getLockedVestingQuantity(quarterTime);
    expect(lockedAtQuarter.toNumber()).toEqual(75);

    // At 75% through, 25% should still be locked
    const threeQuarterTime = startTime + (oneYear * 3) / 4;
    const lockedAtThreeQuarter = vestingHold.getLockedVestingQuantity(threeQuarterTime);
    expect(lockedAtThreeQuarter.toNumber()).toEqual(25);

    // Before vesting starts, full quantity is locked
    const beforeStart = startTime - 1000;
    const lockedBeforeStart = vestingHold.getLockedVestingQuantity(beforeStart);
    expect(lockedBeforeStart).toEqual(quantity);

    // After vesting ends, nothing is locked
    const afterEnd = startTime + oneYear + 1000;
    const lockedAfterEnd = vestingHold.getLockedVestingQuantity(afterEnd);
    expect(lockedAfterEnd.toNumber()).toEqual(0);
  });

  test("getLockedVestingQuantity handles small quantities with large time periods", () => {
    // Edge case: small token quantity with large time periods
    // This was previously affected by division rounding to zero
    const oneDay = 1000 * 60 * 60 * 24;
    const oneYear = oneDay * 365;
    const startTime = 1700000000000;
    const smallQuantity = new BigNumber(1);

    const vestingHold = new TokenHold({
      createdBy: asValidUserAlias("client|me"),
      instanceId: new BigNumber(0),
      quantity: smallQuantity,
      created: startTime,
      expires: startTime + oneYear,
      name: "small quantity vesting",
      lockAuthority: asValidUserAlias("client|me"),
      vestingPeriodStart: startTime
    });

    // At halfway, should still have 0.5 locked (not 0 due to rounding)
    const halfwayTime = startTime + oneYear / 2;
    const lockedAtHalfway = vestingHold.getLockedVestingQuantity(halfwayTime);
    expect(lockedAtHalfway.toNumber()).toEqual(0.5);
  });
  test("Create Vesting Token Allocation Error", async () => {
    // Given
    const createTokenClassDto = new CreateTokenClassDto();
    const tokenClassKey = new TokenClassKey();
    tokenClassKey.collection = randomize("TEST");
    tokenClassKey.category = "Unit";
    tokenClassKey.type = "none";
    tokenClassKey.additionalKey = "none";

    // Gross - probably a lot of defaults/optionals I could leave off
    createTokenClassDto.network = currency.tokenClass().network;
    createTokenClassDto.decimals = currency.tokenClass().decimals;
    createTokenClassDto.maxCapacity = new BigNumber(1000);
    createTokenClassDto.maxSupply = new BigNumber(1000);
    createTokenClassDto.tokenClass = tokenClassKey;
    createTokenClassDto.name = currency.tokenClass().name;
    createTokenClassDto.symbol = currency.tokenClass().symbol;
    createTokenClassDto.description = currency.tokenClass().description;
    createTokenClassDto.totalMintAllowance = currency.tokenClass().totalMintAllowance;
    createTokenClassDto.totalBurned = currency.tokenClass().totalBurned;
    createTokenClassDto.contractAddress = currency.tokenClass().contractAddress;
    createTokenClassDto.metadataAddress = currency.tokenClass().metadataAddress;
    createTokenClassDto.rarity = currency.tokenClass().rarity;
    createTokenClassDto.image = currency.tokenClass().image;
    createTokenClassDto.isNonFungible = currency.tokenClass().isNonFungible;
    createTokenClassDto.authorities = currency.tokenClass().authorities;

    const { ctx, contract } = fixture(GalaChainTokenContract)
      .caClientIdentity("client|admin", "CuratorOrg")
      .registeredUsers(users.admin);

    const vestingTokenDto: CreateVestingTokenDto = await createValidSubmitDTO(CreateVestingTokenDto, {
      tokenClass: createTokenClassDto,
      startDate: ctx.txUnixTime + 1000 * 60,
      vestingName: "SuperTokenTGE",
      allocations: [
        {
          name: "allocation1",
          owner: users.testUser1.identityKey,
          quantity: new BigNumber(101),
          cliff: 90,
          vestingDays: 1
        },
        {
          name: "allocation2",
          owner: users.testUser2.identityKey,
          quantity: new BigNumber(50),
          cliff: 1,
          vestingDays: 2
        },
        {
          name: "allocation3",
          owner: users.admin.identityKey,
          quantity: new BigNumber(850),
          cliff: 0,
          vestingDays: 0
        }
      ]
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:CreateVestingToken")
      .signed(users.admin.privateKey);

    // When
    const response = await contract.CreateVestingToken(ctx, vestingTokenDto);

    // Then
    // Allocation total error
    expect(response).toEqual(
      transactionError(
        "Vesting Allocation total is not equal to the mintable supply remaining after the " +
          "requested initial totalSupply (maxSupply - totalSupply)"
      )
    );
  });

  test("Create Vesting Token rejects an allocation total that ignores a positive initial supply", async () => {
    // Given
    const createTokenClassDto = new CreateTokenClassDto();
    const tokenClassKey = new TokenClassKey();
    tokenClassKey.collection = randomize("TEST");
    tokenClassKey.category = "Unit";
    tokenClassKey.type = "none";
    tokenClassKey.additionalKey = "none";

    createTokenClassDto.network = currency.tokenClass().network;
    createTokenClassDto.decimals = currency.tokenClass().decimals;
    createTokenClassDto.maxCapacity = new BigNumber(1000);
    createTokenClassDto.maxSupply = new BigNumber(1000);
    createTokenClassDto.totalSupply = new BigNumber(100);
    createTokenClassDto.tokenClass = tokenClassKey;
    createTokenClassDto.name = currency.tokenClass().name;
    createTokenClassDto.symbol = currency.tokenClass().symbol;
    createTokenClassDto.description = currency.tokenClass().description;
    createTokenClassDto.totalMintAllowance = currency.tokenClass().totalMintAllowance;
    createTokenClassDto.totalBurned = currency.tokenClass().totalBurned;
    createTokenClassDto.contractAddress = currency.tokenClass().contractAddress;
    createTokenClassDto.metadataAddress = currency.tokenClass().metadataAddress;
    createTokenClassDto.rarity = currency.tokenClass().rarity;
    createTokenClassDto.image = currency.tokenClass().image;
    createTokenClassDto.isNonFungible = currency.tokenClass().isNonFungible;
    createTokenClassDto.authorities = currency.tokenClass().authorities;

    const { ctx, contract } = fixture(GalaChainTokenContract)
      .caClientIdentity("client|admin", "CuratorOrg")
      .registeredUsers(users.admin);

    // Allocations sum to the full maxSupply, on top of a positive initial totalSupply.
    const vestingTokenDto: CreateVestingTokenDto = await createValidSubmitDTO(CreateVestingTokenDto, {
      tokenClass: createTokenClassDto,
      startDate: ctx.txUnixTime + 1000 * 60,
      vestingName: "SuperTokenTGE",
      allocations: [
        {
          name: "allocation1",
          owner: users.admin.identityKey,
          quantity: new BigNumber(1000),
          cliff: 0,
          vestingDays: 1
        }
      ]
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:CreateVestingToken")
      .signed(users.admin.privateKey);

    // When
    const response = await contract.CreateVestingToken(ctx, vestingTokenDto);

    // Then
    expect(response).toEqual(
      transactionError(
        "Vesting Allocation total is not equal to the mintable supply remaining after the " +
          "requested initial totalSupply (maxSupply - totalSupply)"
      )
    );
  });

  test("Create Vesting Token accepts an allocation total equal to the remaining mintable supply", async () => {
    // Given
    const createTokenClassDto = new CreateTokenClassDto();
    const tokenClassKey = new TokenClassKey();
    tokenClassKey.collection = randomize("TEST");
    tokenClassKey.category = "Unit";
    tokenClassKey.type = "none";
    tokenClassKey.additionalKey = "none";

    createTokenClassDto.network = currency.tokenClass().network;
    createTokenClassDto.decimals = currency.tokenClass().decimals;
    createTokenClassDto.maxCapacity = new BigNumber(1000);
    createTokenClassDto.maxSupply = new BigNumber(1000);
    createTokenClassDto.totalSupply = new BigNumber(100);
    createTokenClassDto.tokenClass = tokenClassKey;
    createTokenClassDto.name = currency.tokenClass().name;
    createTokenClassDto.symbol = currency.tokenClass().symbol;
    createTokenClassDto.description = currency.tokenClass().description;
    createTokenClassDto.totalMintAllowance = currency.tokenClass().totalMintAllowance;
    createTokenClassDto.totalBurned = currency.tokenClass().totalBurned;
    createTokenClassDto.contractAddress = currency.tokenClass().contractAddress;
    createTokenClassDto.metadataAddress = currency.tokenClass().metadataAddress;
    createTokenClassDto.rarity = currency.tokenClass().rarity;
    createTokenClassDto.image = currency.tokenClass().image;
    createTokenClassDto.isNonFungible = currency.tokenClass().isNonFungible;
    createTokenClassDto.authorities = currency.tokenClass().authorities;

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .caClientIdentity("client|admin", "CuratorOrg")
      .registeredUsers(users.admin);

    // Allocations sum to maxSupply minus the positive initial totalSupply.
    const vestingTokenDto: CreateVestingTokenDto = await createValidSubmitDTO(CreateVestingTokenDto, {
      tokenClass: createTokenClassDto,
      startDate: ctx.txUnixTime + 1000 * 60,
      vestingName: "SuperTokenTGE",
      allocations: [
        {
          name: "allocation1",
          owner: users.admin.identityKey,
          quantity: new BigNumber(900),
          cliff: 0,
          vestingDays: 1
        }
      ]
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:CreateVestingToken")
      .signed(users.admin.privateKey);

    // When
    const response = await contract.CreateVestingToken(ctx, vestingTokenDto);

    // Then
    expect(response).toEqual(transactionSuccess());
    expect(getWrites()).toMatchObject(
      writesMap(
        plainToInstance(TokenClass, {
          ...currency.tokenClass(),
          collection: tokenClassKey.collection,
          category: tokenClassKey.category,
          type: tokenClassKey.type,
          totalSupply: new BigNumber(1000),
          maxCapacity: new BigNumber(1000),
          maxSupply: new BigNumber(1000)
        })
      )
    );
  });

  test("Create Vesting Token rejects non-fungible token class", async () => {
    // Given
    const createTokenClassDto = new CreateTokenClassDto();
    const tokenClassKey = new TokenClassKey();
    tokenClassKey.collection = randomize("TEST");
    tokenClassKey.category = "Unit";
    tokenClassKey.type = "none";
    tokenClassKey.additionalKey = "none";

    createTokenClassDto.network = currency.tokenClass().network;
    createTokenClassDto.decimals = currency.tokenClass().decimals;
    createTokenClassDto.maxCapacity = new BigNumber(1000);
    createTokenClassDto.maxSupply = new BigNumber(1000);
    createTokenClassDto.tokenClass = tokenClassKey;
    createTokenClassDto.name = currency.tokenClass().name;
    createTokenClassDto.symbol = currency.tokenClass().symbol;
    createTokenClassDto.description = currency.tokenClass().description;
    createTokenClassDto.totalMintAllowance = currency.tokenClass().totalMintAllowance;
    createTokenClassDto.totalBurned = currency.tokenClass().totalBurned;
    createTokenClassDto.contractAddress = currency.tokenClass().contractAddress;
    createTokenClassDto.metadataAddress = currency.tokenClass().metadataAddress;
    createTokenClassDto.rarity = currency.tokenClass().rarity;
    createTokenClassDto.image = currency.tokenClass().image;
    createTokenClassDto.isNonFungible = true;
    createTokenClassDto.authorities = currency.tokenClass().authorities;

    const { ctx, contract } = fixture(GalaChainTokenContract)
      .caClientIdentity("client|admin", "CuratorOrg")
      .registeredUsers(users.admin);

    const vestingTokenDto: CreateVestingTokenDto = await createValidSubmitDTO(CreateVestingTokenDto, {
      tokenClass: createTokenClassDto,
      startDate: ctx.txUnixTime + 1000 * 60,
      vestingName: "SuperTokenTGE",
      allocations: [
        {
          name: "allocation1",
          owner: users.admin.identityKey,
          quantity: new BigNumber(1000),
          cliff: 0,
          vestingDays: 10
        }
      ]
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:CreateVestingToken")
      .signed(users.admin.privateKey);

    // When
    const response = await contract.CreateVestingToken(ctx, vestingTokenDto);

    // Then
    expect(response).toEqual(
      transactionError("Vesting tokens must be fungible; isNonFungible must not be set to true")
    );
  });
});

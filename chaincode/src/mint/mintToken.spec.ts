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
  AllowanceKey,
  GalaChainResponse,
  MintTokenDto,
  TokenAllowance,
  TokenBalance,
  TokenClaim,
  TokenClass,
  TokenInstance,
  TokenMintFulfillment,
  TokenMintRequest,
  TokenMintStatus,
  UserAlias,
  createValidChainObject,
  createValidDTO,
  createValidRangedChainObject,
  createValidSubmitDTO
} from "@gala-chain/api";
import { fixture, users, writesMap } from "@gala-chain/test";
import BigNumber from "bignumber.js";
import { plainToInstance } from "class-transformer";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { MintCapacityExceededError, TotalSupplyExceededError } from "../allowances/AllowanceError";
import { currency, nft } from "../testdata/index";
import { InvalidDecimalError } from "../token";
import { GalaChainContext } from "../types";
import { inverseEpoch, inverseTime } from "../utils";
import { InsufficientMintAllowanceError } from "./MintError";
import { MintTokenParams, mintToken } from "./mintToken";

describe("MintToken", () => {
  test("mints currency, i.e. FTs", async () => {
    // Given
    const currencyInstance = currency.tokenInstance();
    const currencyInstanceKey = currency.tokenInstanceKey();
    const currencyClass = currency.tokenClass();
    const mintQty = new BigNumber("1000000000000");
    const tokenAllowance = currency.tokenAllowance();

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.admin)
      .savedState(currencyClass, currencyInstance, tokenAllowance)
      .savedRangeState([]);

    const dto = await createValidSubmitDTO(MintTokenDto, {
      tokenClass: currency.tokenClassKey(),
      owner: users.testUser1.identityKey,
      quantity: mintQty
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:MintToken")
      .signed(users.admin.privateKey);

    const tokenClaim = await createValidChainObject(TokenClaim, {
      ...currencyInstanceKey,
      ownerKey: users.admin.identityKey,
      issuerKey: users.admin.identityKey,
      instance: new BigNumber("0"),
      action: 4,
      quantity: mintQty,
      allowanceCreated: 1,
      claimSequence: new BigNumber("1"),
      created: ctx.txUnixTime
    });

    const { collection, category, type, additionalKey } = currencyClass;
    const timeKey = inverseTime(ctx, 0);
    const epochKey = inverseEpoch(ctx, 0);

    const mintRequest = await createValidRangedChainObject(TokenMintRequest, {
      id: "-", // will be set in the mintRequest.requestId() call
      collection,
      category,
      type,
      additionalKey,
      timeKey,
      totalKnownMintsCount: new BigNumber("0"),
      requestor: users.admin.identityKey,
      owner: users.testUser1.identityKey,
      created: ctx.txUnixTime,
      quantity: mintQty,
      state: TokenMintStatus.Unknown,
      epoch: epochKey
    });

    mintRequest.id = mintRequest.requestId();

    const mintFulfillment: TokenMintFulfillment = mintRequest.fulfill(mintRequest.quantity);

    const expectedClass = await createValidChainObject(TokenClass, {
      ...currencyClass,
      totalSupply: mintQty
    });

    const expectedBalance = new TokenBalance({ ...currencyClass, owner: users.testUser1.identityKey });
    expectedBalance.addQuantity(mintQty);

    const expectedAllowance = await createValidChainObject(TokenAllowance, {
      ...tokenAllowance,
      quantitySpent: mintQty,
      usesSpent: new BigNumber("1"),
      expires: ctx.txUnixTime
    });

    // When
    const response = await contract.MintToken(ctx, dto);

    // Then
    expect(response).toEqual(GalaChainResponse.Success([currency.tokenInstanceKey()]));

    expect(getWrites()).toEqual(
      writesMap(tokenClaim, expectedAllowance, expectedBalance, expectedClass, mintRequest, mintFulfillment)
    );
  });

  test("adds a second mint onto the request written in the same transaction", async () => {
    const currencyInstance = currency.tokenInstance();
    const currencyInstanceKey = currency.tokenInstanceKey();
    const currencyClass = currency.tokenClass();
    const firstQty = new BigNumber("1");
    const secondQty = new BigNumber("2");
    const tokenAllowance = currency.tokenAllowance();
    tokenAllowance.uses = new BigNumber("2");

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.admin)
      .savedState(currencyClass, currencyInstance, tokenAllowance)
      .savedRangeState([]);

    const firstDto = await createValidSubmitDTO(MintTokenDto, {
      tokenClass: currency.tokenClassKey(),
      owner: users.testUser1.identityKey,
      quantity: firstQty
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:MintToken")
      .signed(users.admin.privateKey);
    const secondDto = await createValidSubmitDTO(MintTokenDto, {
      tokenClass: currency.tokenClassKey(),
      owner: users.testUser1.identityKey,
      quantity: secondQty
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:MintToken")
      .signed(users.admin.privateKey);

    const { collection, category, type, additionalKey } = currencyClass;
    const mintRequest = await createValidRangedChainObject(TokenMintRequest, {
      id: "-",
      collection,
      category,
      type,
      additionalKey,
      timeKey: inverseTime(ctx, 0),
      totalKnownMintsCount: new BigNumber("0"),
      requestor: users.admin.identityKey,
      owner: users.testUser1.identityKey,
      created: ctx.txUnixTime,
      quantity: firstQty.plus(secondQty),
      state: TokenMintStatus.Unknown,
      epoch: inverseEpoch(ctx, 0)
    });
    mintRequest.id = mintRequest.requestId();
    const mintFulfillment = mintRequest.fulfill(mintRequest.quantity);

    const expectedClass = await createValidChainObject(TokenClass, {
      ...currencyClass,
      totalSupply: firstQty.plus(secondQty)
    });
    const expectedBalance = new TokenBalance({ ...currencyClass, owner: users.testUser1.identityKey });
    expectedBalance.addQuantity(firstQty.plus(secondQty));
    const expectedAllowance = await createValidChainObject(TokenAllowance, {
      ...tokenAllowance,
      quantitySpent: firstQty.plus(secondQty),
      usesSpent: new BigNumber("2"),
      expires: ctx.txUnixTime
    });
    const firstClaim = await createValidChainObject(TokenClaim, {
      ...currencyInstanceKey,
      ownerKey: users.admin.identityKey,
      issuerKey: users.admin.identityKey,
      instance: new BigNumber("0"),
      action: 4,
      quantity: firstQty,
      allowanceCreated: 1,
      claimSequence: new BigNumber("1"),
      created: ctx.txUnixTime
    });
    const secondClaim = await createValidChainObject(TokenClaim, {
      ...currencyInstanceKey,
      ownerKey: users.admin.identityKey,
      issuerKey: users.admin.identityKey,
      instance: new BigNumber("0"),
      action: 4,
      quantity: secondQty,
      allowanceCreated: 1,
      claimSequence: new BigNumber("2"),
      created: ctx.txUnixTime
    });

    const firstResponse = await contract.MintToken(ctx, firstDto);
    const secondResponse = await contract.MintToken(ctx, secondDto);

    expect(firstResponse).toEqual(GalaChainResponse.Success([currency.tokenInstanceKey()]));
    expect(secondResponse).toEqual(GalaChainResponse.Success([currency.tokenInstanceKey()]));
    expect(getWrites()).toEqual(
      writesMap(
        firstClaim,
        secondClaim,
        expectedAllowance,
        expectedBalance,
        expectedClass,
        mintRequest,
        mintFulfillment
      )
    );
  });

  test("keeps the fulfillment of each owner minted in the same transaction", async () => {
    // Given
    const currencyClass = currency.tokenClass();
    const tokenAllowance = currency.tokenAllowance();
    tokenAllowance.uses = new BigNumber("2");

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.admin)
      .savedState(currencyClass, currency.tokenInstance(), tokenAllowance)
      .savedRangeState([]);

    const mintDto = (owner: UserAlias, quantity: BigNumber) =>
      createValidSubmitDTO(MintTokenDto, { tokenClass: currency.tokenClassKey(), owner, quantity })
        .withOperation("asset-channel_basic-asset_GalaChainToken:MintToken")
        .signed(users.admin.privateKey);

    // When
    const firstResponse = await contract.MintToken(
      ctx,
      await mintDto(users.testUser1.identityKey, new BigNumber("1"))
    );
    const secondResponse = await contract.MintToken(
      ctx,
      await mintDto(users.testUser2.identityKey, new BigNumber("2"))
    );

    // Then
    expect(firstResponse).toEqual(GalaChainResponse.Success([currency.tokenInstanceKey()]));
    expect(secondResponse).toEqual(GalaChainResponse.Success([currency.tokenInstanceKey()]));

    const fulfillments = Object.entries(getWrites())
      .filter(([key]) => key.startsWith(`\u0000${TokenMintFulfillment.INDEX_KEY}\u0000`))
      .map(([key, value]) => ({ key, ...(JSON.parse(value) as { owner: string; quantity: string }) }));

    // Each fulfillment is stored under its own key, which includes the owner
    fulfillments.forEach(({ key, ...plain }) => {
      expect(key).toEqual(plainToInstance(TokenMintFulfillment, plain).getCompositeKey());
    });
    expect(fulfillments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ owner: users.testUser1.identityKey, quantity: "1" }),
        expect.objectContaining({ owner: users.testUser2.identityKey, quantity: "2" })
      ])
    );
    expect(fulfillments).toHaveLength(2);
  });

  test("records the reconciled supply as the request baseline when the class total leads", async () => {
    // Given
    const currencyInstance = currency.tokenInstance();
    // A migrated class whose stored total leads the mint-request history.
    const currencyClass = currency.tokenClass();
    currencyClass.totalSupply = new BigNumber("50");
    const tokenAllowance = currency.tokenAllowance();

    const testFixture = fixture(GalaChainTokenContract)
      .registeredUsers(users.admin)
      .savedState(currencyClass, currencyInstance, tokenAllowance);
    const { ctx, contract, getWrites } = testFixture;

    // Request records reconstruct to a lower total than the class leads with.
    const priorRequest = await createValidRangedChainObject(TokenMintRequest, {
      id: "prior-mint",
      collection: currencyClass.collection,
      category: currencyClass.category,
      type: currencyClass.type,
      additionalKey: currencyClass.additionalKey,
      timeKey: inverseTime(ctx, 2000),
      totalKnownMintsCount: new BigNumber("0"),
      requestor: users.admin.identityKey,
      owner: users.testUser1.identityKey,
      created: ctx.txUnixTime - 2000,
      quantity: new BigNumber("13"),
      state: TokenMintStatus.Minted,
      epoch: inverseEpoch(ctx, 0)
    });
    testFixture.savedRangeState([priorRequest]);

    const dto = await createValidSubmitDTO(MintTokenDto, {
      tokenClass: currency.tokenClassKey(),
      owner: users.testUser1.identityKey,
      quantity: new BigNumber("1")
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:MintToken")
      .signed(users.admin.privateKey);

    // When
    const response = await contract.MintToken(ctx, dto);

    // Then
    expect(response).toEqual(GalaChainResponse.Success([currency.tokenInstanceKey()]));

    const newRequests = Object.entries(getWrites())
      .filter(([key]) => key.startsWith(TokenMintRequest.INDEX_KEY))
      .map(([, value]) => JSON.parse(value) as { totalKnownMintsCount: string });
    expect(newRequests).toEqual([expect.objectContaining({ totalKnownMintsCount: "50" })]);
  });

  test("numbers new NFTs after the larger of the class total and the mint requests", async () => {
    // Given
    const nftClass = nft.tokenClass();
    nftClass.totalSupply = new BigNumber("2");
    const tokenAllowance = nft.tokenMintAllowance();

    const testFixture = fixture(GalaChainTokenContract)
      .registeredUsers(users.admin)
      .savedState(nftClass, nft.tokenInstance1(), tokenAllowance);
    const { ctx, contract, getWrites } = testFixture;

    // Request records from an earlier mint flow show 15 instances, while the class total says 2
    const priorRequest = await createValidRangedChainObject(TokenMintRequest, {
      id: "prior-mint",
      collection: nftClass.collection,
      category: nftClass.category,
      type: nftClass.type,
      additionalKey: nftClass.additionalKey,
      timeKey: inverseTime(ctx, 1),
      totalKnownMintsCount: new BigNumber("10"),
      requestor: users.admin.identityKey,
      owner: users.testUser1.identityKey,
      created: ctx.txUnixTime - 1,
      quantity: new BigNumber("5"),
      state: TokenMintStatus.Minted,
      epoch: inverseEpoch(ctx, 0)
    });
    testFixture.savedRangeState([priorRequest]);

    const dto = await createValidSubmitDTO(MintTokenDto, {
      tokenClass: nft.tokenClassKey(),
      owner: users.testUser1.identityKey,
      quantity: new BigNumber("1")
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:MintToken")
      .signed(users.admin.privateKey);

    // When
    const response = await contract.MintToken(ctx, dto);

    // Then
    expect(response).toEqual(
      GalaChainResponse.Success([expect.objectContaining({ instance: new BigNumber("16") })])
    );

    const writes = getWrites();
    const savedClass = Object.entries(writes)
      .filter(([key]) => key.startsWith(`\u0000${TokenClass.INDEX_KEY}\u0000`))
      .map(([, value]) => JSON.parse(value) as { totalSupply: string });
    expect(savedClass).toEqual([expect.objectContaining({ totalSupply: "16" })]);
  });

  test("reserves distinct NFT instance numbers for concurrent mints sharing a context", async () => {
    // Given
    const nftClass = nft.tokenClass();
    const tokenAllowance = nft.tokenMintAllowance();
    tokenAllowance.uses = new BigNumber("2");

    const { ctx } = fixture(GalaChainTokenContract)
      .callingUser(users.admin)
      .registeredUsers(users.admin)
      .savedState(nftClass, tokenAllowance)
      .savedRangeState([]);

    const mintParams = (owner: UserAlias): MintTokenParams => ({
      tokenClassKey: nft.tokenClassKey(),
      owner,
      quantity: new BigNumber("1"),
      authorizedOnBehalf: undefined
    });

    // When - two mints of the same class run concurrently on one context
    const [firstKeys, secondKeys] = await Promise.all([
      mintToken(ctx as GalaChainContext, mintParams(users.testUser1.identityKey)),
      mintToken(ctx as GalaChainContext, mintParams(users.testUser2.identityKey))
    ]);

    // Then - each mint reserves its own instance number instead of the same one
    const mintedInstances = [...firstKeys, ...secondKeys]
      .map((key) => key.instance.toNumber())
      .sort((a, b) => a - b);
    expect(mintedInstances).toEqual([1, 2]);
  });

  test("refuses to mint an NFT whose instance number already exists", async () => {
    // Given
    const nftClass = nft.tokenClass();
    const existingInstance = nft.tokenInstance1();
    const tokenAllowance = nft.tokenMintAllowance();

    // The class total says nothing was minted, but instance 1 is already on the ledger
    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.admin)
      .savedState(nftClass, existingInstance, tokenAllowance)
      .savedRangeState([]);

    const dto = await createValidSubmitDTO(MintTokenDto, {
      tokenClass: nft.tokenClassKey(),
      owner: users.testUser1.identityKey,
      quantity: new BigNumber("1")
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:MintToken")
      .signed(users.admin.privateKey);

    // When
    const response = await contract.MintToken(ctx, dto);

    // Then
    expect(response).toEqual(
      expect.objectContaining({ Status: 0, Message: expect.stringContaining("already exists") })
    );
    expect(getWrites()).toEqual({});
  });

  test("mints unique items, i.e. NFTs", async () => {
    // Given
    const nftInstanceKey = nft.tokenInstance1Key();
    const nftClass = nft.tokenClass();
    const mintQty = new BigNumber("2");
    const tokenAllowance = nft.tokenMintAllowance();

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.admin)
      .savedState(nftClass, tokenAllowance)
      .savedRangeState([]);

    const dto = await createValidSubmitDTO(MintTokenDto, {
      tokenClass: nft.tokenClassKey(),
      owner: users.testUser1.identityKey,
      quantity: mintQty
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:MintToken")
      .signed(users.admin.privateKey);

    const nft1 = await createValidChainObject(TokenInstance, {
      ...nftInstanceKey,
      instance: new BigNumber("1"),
      isNonFungible: true,
      owner: users.testUser1.identityKey
    });

    const nft2 = await createValidChainObject(TokenInstance, {
      ...nftInstanceKey,
      instance: new BigNumber("2"),
      isNonFungible: true,
      owner: users.testUser1.identityKey
    });

    const expectedBalance = new TokenBalance({ ...nftClass, owner: users.testUser1.identityKey });
    expectedBalance.addInstance(new BigNumber("1"));
    expectedBalance.addInstance(new BigNumber("2"));

    const expectedAllowance = await createValidChainObject(TokenAllowance, {
      ...tokenAllowance,
      usesSpent: new BigNumber("1"),
      quantitySpent: mintQty,
      expires: ctx.txUnixTime
    });

    const expectedClass = await createValidChainObject(TokenClass, {
      ...nftClass,
      totalSupply: new BigNumber("2")
    });

    const tokenClaim = await createValidChainObject(TokenClaim, {
      ...nftInstanceKey,
      ownerKey: users.admin.identityKey,
      issuerKey: users.admin.identityKey,
      instance: new BigNumber("0"),
      action: 4,
      quantity: mintQty,
      allowanceCreated: 1,
      claimSequence: new BigNumber("1"),
      created: ctx.txUnixTime
    });

    const { collection, category, type, additionalKey } = nftClass;
    const timeKey = inverseTime(ctx, 0);
    const epochKey = inverseEpoch(ctx, 0);

    const mintRequest = await createValidRangedChainObject(TokenMintRequest, {
      id: "-", // will be set in the mintRequest.requestId() call
      collection,
      category,
      type,
      additionalKey,
      timeKey,
      totalKnownMintsCount: new BigNumber("0"),
      requestor: users.admin.identityKey,
      owner: users.testUser1.identityKey,
      created: ctx.txUnixTime,
      quantity: mintQty,
      state: TokenMintStatus.Unknown,
      epoch: epochKey
    });

    mintRequest.id = mintRequest.requestId();

    const mintFulfillment: TokenMintFulfillment = mintRequest.fulfill(mintRequest.quantity);

    // When
    const response = await contract.MintToken(ctx, dto);

    // Then
    expect(response).toEqual(GalaChainResponse.Success([nft1.instanceKeyObj(), nft2.instanceKeyObj()]));

    expect(getWrites()).toEqual(
      writesMap(
        tokenClaim,
        expectedAllowance,
        nft1,
        nft2,
        expectedBalance,
        expectedClass,
        mintRequest,
        mintFulfillment
      )
    );
  });

  test("does not mint lower than decimal limit (10)", async () => {
    // Given
    const currencyInstance = currency.tokenInstance();
    const currencyClass = currency.tokenClass();
    const tokenAllowance = currency.tokenAllowance();
    const decimalQuantity = new BigNumber("0.000000000001");

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.testUser1)
      .savedState(currencyClass, currencyInstance, tokenAllowance)
      .savedRangeState([]);

    const dto = await createValidSubmitDTO(MintTokenDto, {
      tokenClass: currency.tokenClassKey(),
      owner: users.testUser1.identityKey,
      quantity: decimalQuantity
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:MintToken")
      .signed(users.testUser1.privateKey);

    // When
    const response = await contract.MintToken(ctx, dto);

    // Then
    expect(response).toEqual(
      GalaChainResponse.Error(new InvalidDecimalError(decimalQuantity, currencyClass.decimals))
    );
    expect(getWrites()).toEqual({});
  });

  test("does not mint a fractional quantity for an NFT class, even if its decimals are non-zero", async () => {
    // Given
    const nftClass = nft.tokenClass();
    nftClass.decimals = 1; // legacy/custom state bypassing current model validation
    const tokenAllowance = nft.tokenMintAllowance();
    const fractionalQuantity = new BigNumber("0.5");

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.admin)
      .savedState(nftClass, tokenAllowance)
      .savedRangeState([]);

    const dto = await createValidSubmitDTO(MintTokenDto, {
      tokenClass: nft.tokenClassKey(),
      owner: users.testUser1.identityKey,
      quantity: fractionalQuantity
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:MintToken")
      .signed(users.admin.privateKey);

    // When
    const response = await contract.MintToken(ctx, dto);

    // Then
    expect(response).toEqual(GalaChainResponse.Error(new InvalidDecimalError(fractionalQuantity, 0)));
    expect(getWrites()).toEqual({});
  });

  test("mints an integral quantity for an NFT class whose stored decimals are non-zero", async () => {
    // Given
    const nftInstanceKey = nft.tokenInstance1Key();
    const nftClass = nft.tokenClass();
    nftClass.decimals = 1; // legacy/custom state carrying non-zero decimals
    const mintQty = new BigNumber("2");
    const tokenAllowance = nft.tokenMintAllowance();

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.admin)
      .savedState(nftClass, tokenAllowance)
      .savedRangeState([]);

    const dto = await createValidSubmitDTO(MintTokenDto, {
      tokenClass: nft.tokenClassKey(),
      owner: users.testUser1.identityKey,
      quantity: mintQty
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:MintToken")
      .signed(users.admin.privateKey);

    const nft1 = await createValidChainObject(TokenInstance, {
      ...nftInstanceKey,
      instance: new BigNumber("1"),
      isNonFungible: true,
      owner: users.testUser1.identityKey
    });

    const nft2 = await createValidChainObject(TokenInstance, {
      ...nftInstanceKey,
      instance: new BigNumber("2"),
      isNonFungible: true,
      owner: users.testUser1.identityKey
    });

    const expectedBalance = new TokenBalance({ ...nftClass, owner: users.testUser1.identityKey });
    expectedBalance.addInstance(new BigNumber("1"));
    expectedBalance.addInstance(new BigNumber("2"));

    const expectedAllowance = await createValidChainObject(TokenAllowance, {
      ...tokenAllowance,
      usesSpent: new BigNumber("1"),
      quantitySpent: mintQty,
      expires: ctx.txUnixTime
    });

    const expectedClass = await createValidChainObject(TokenClass, {
      ...nftClass,
      totalSupply: new BigNumber("2")
    });

    const tokenClaim = await createValidChainObject(TokenClaim, {
      ...nftInstanceKey,
      ownerKey: users.admin.identityKey,
      issuerKey: users.admin.identityKey,
      instance: new BigNumber("0"),
      action: 4,
      quantity: mintQty,
      allowanceCreated: 1,
      claimSequence: new BigNumber("1"),
      created: ctx.txUnixTime
    });

    const { collection, category, type, additionalKey } = nftClass;
    const timeKey = inverseTime(ctx, 0);
    const epochKey = inverseEpoch(ctx, 0);

    const mintRequest = await createValidRangedChainObject(TokenMintRequest, {
      id: "-", // will be set in the mintRequest.requestId() call
      collection,
      category,
      type,
      additionalKey,
      timeKey,
      totalKnownMintsCount: new BigNumber("0"),
      requestor: users.admin.identityKey,
      owner: users.testUser1.identityKey,
      created: ctx.txUnixTime,
      quantity: mintQty,
      state: TokenMintStatus.Unknown,
      epoch: epochKey
    });

    mintRequest.id = mintRequest.requestId();

    const mintFulfillment: TokenMintFulfillment = mintRequest.fulfill(mintRequest.quantity);

    // When
    const response = await contract.MintToken(ctx, dto);

    // Then
    expect(response).toEqual(GalaChainResponse.Success([nft1.instanceKeyObj(), nft2.instanceKeyObj()]));

    expect(getWrites()).toEqual(
      writesMap(
        tokenClaim,
        expectedAllowance,
        nft1,
        nft2,
        expectedBalance,
        expectedClass,
        mintRequest,
        mintFulfillment
      )
    );
  });

  test("does not mint if quantity exceeds maxSupply", async () => {
    // Given
    const currencyInstance = currency.tokenInstance();
    const currencyClass = currency.tokenClass();
    currencyClass.maxSupply = new BigNumber("100");
    const tokenAllowance = currency.tokenAllowance();
    tokenAllowance.uses = new BigNumber("1000");
    const mintQuantity = new BigNumber("1000");

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.admin)
      .savedState(currencyClass, currencyInstance, tokenAllowance)
      .savedRangeState([]);

    const dto = await createValidSubmitDTO(MintTokenDto, {
      tokenClass: currency.tokenClassKey(),
      owner: users.admin.identityKey,
      quantity: mintQuantity
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:MintToken")
      .signed(users.admin.privateKey);

    // When
    const response = await contract.MintToken(ctx, dto);

    // Then
    expect(response).toEqual(
      GalaChainResponse.Error(
        new TotalSupplyExceededError(
          currencyClass.getCompositeKey(),
          currencyClass.maxSupply,
          new BigNumber("1000")
        )
      )
    );
    expect(getWrites()).toEqual({});
  });

  test("does not mint when cumulative supply would exceed max capacity", async () => {
    // Given
    const currencyInstance = currency.tokenInstance();
    const currencyClass = currency.tokenClass();
    // unlimited supply so only the max capacity backstop can reject the mint
    currencyClass.maxSupply = new BigNumber("0");
    currencyClass.maxCapacity = new BigNumber("100");
    const mintQty = new BigNumber("60");

    // an allowance large enough to redeem twice, representing grants that already exceed capacity
    const tokenAllowance = currency.tokenAllowance();
    tokenAllowance.quantity = new BigNumber("200");
    tokenAllowance.uses = new BigNumber("2");

    const { ctx, contract } = fixture(GalaChainTokenContract)
      .registeredUsers(users.admin)
      .savedState(currencyClass, currencyInstance, tokenAllowance)
      .savedRangeState([]);

    const mintDto = () =>
      createValidSubmitDTO(MintTokenDto, {
        tokenClass: currency.tokenClassKey(),
        owner: users.admin.identityKey,
        quantity: mintQty
      })
        .withOperation("asset-channel_basic-asset_GalaChainToken:MintToken")
        .signed(users.admin.privateKey);

    // When
    const firstResponse = await contract.MintToken(ctx, await mintDto());
    const secondResponse = await contract.MintToken(ctx, await mintDto());

    // Then
    expect(firstResponse).toEqual(GalaChainResponse.Success([currency.tokenInstanceKey()]));
    expect(secondResponse).toEqual(
      GalaChainResponse.Error(
        new MintCapacityExceededError(currencyClass.getCompositeKey(), currencyClass.maxCapacity, mintQty)
      )
    );
  });

  it("mints NFTs with an explicitly specified admin allowance", async () => {
    // Given
    const nftInstanceKey = nft.tokenInstance1Key();
    const nftClass = nft.tokenClass();
    const mintQty = new BigNumber("2");
    const tokenAllowance = nft.tokenMintAllowance();

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.admin)
      .savedState(nftClass, tokenAllowance)
      .savedRangeState([]);

    const dto = await createValidSubmitDTO(MintTokenDto, {
      tokenClass: nft.tokenClassKey(),
      owner: users.testUser1.identityKey,
      quantity: mintQty
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:MintToken")
      .signed(users.admin.privateKey);

    const nft1 = await createValidChainObject(TokenInstance, {
      ...nftInstanceKey,
      instance: new BigNumber("1"),
      isNonFungible: true,
      owner: users.testUser1.identityKey
    });

    const nft2 = await createValidChainObject(TokenInstance, {
      ...nftInstanceKey,
      instance: new BigNumber("2"),
      isNonFungible: true,
      owner: users.testUser1.identityKey
    });

    const expectedBalance = new TokenBalance({ ...nftClass, owner: users.testUser1.identityKey });
    expectedBalance.addInstance(new BigNumber("1"));
    expectedBalance.addInstance(new BigNumber("2"));

    const expectedAllowance = await createValidChainObject(TokenAllowance, {
      ...tokenAllowance,
      usesSpent: new BigNumber("1"),
      quantitySpent: mintQty,
      expires: ctx.txUnixTime
    });

    const expectedClass = await createValidChainObject(TokenClass, {
      ...nftClass,
      totalSupply: new BigNumber("2")
    });

    const tokenClaim = await createValidChainObject(TokenClaim, {
      ...nftInstanceKey,
      ownerKey: users.admin.identityKey,
      issuerKey: users.admin.identityKey,
      instance: new BigNumber("0"),
      action: 4,
      quantity: mintQty,
      allowanceCreated: 1,
      claimSequence: new BigNumber("1"),
      created: ctx.txUnixTime
    });

    const { collection, category, type, additionalKey } = nftClass;
    const timeKey = inverseTime(ctx, 0);
    const epochKey = inverseEpoch(ctx, 0);

    const mintRequest = await createValidRangedChainObject(TokenMintRequest, {
      id: "-", // will be set in the mintRequest.requestId() call
      collection,
      category,
      type,
      additionalKey,
      timeKey,
      totalKnownMintsCount: new BigNumber("0"),
      requestor: users.admin.identityKey,
      owner: users.testUser1.identityKey,
      created: ctx.txUnixTime,
      quantity: mintQty,
      state: TokenMintStatus.Unknown,
      epoch: epochKey
    });

    mintRequest.id = mintRequest.requestId();

    const mintFulfillment: TokenMintFulfillment = mintRequest.fulfill(mintRequest.quantity);

    // When
    const response = await contract.MintToken(ctx, dto);

    // Then
    expect(response).toEqual(GalaChainResponse.Success([nft1.instanceKeyObj(), nft2.instanceKeyObj()]));
    expect(getWrites()).toEqual(
      writesMap(
        tokenClaim,
        expectedAllowance,
        nft1,
        nft2,
        expectedBalance,
        expectedClass,
        mintRequest,
        mintFulfillment
      )
    );
  });

  test("rejects mint when caller has no allowances (allowance granted to different user)", async () => {
    // Given: An allowance granted to testUser1, but attacker tries to mint
    const currencyInstance = currency.tokenInstance();
    const currencyClass = currency.tokenClass();
    const tokenAllowance = currency.tokenAllowance();
    // Modify allowance to be granted to testUser1
    tokenAllowance.grantedTo = users.testUser1.identityKey;

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.testUser1, users.attacker)
      .savedState(currencyClass, currencyInstance, tokenAllowance);

    // Attacker tries to mint (system will automatically find allowances for attacker)
    const dto = await createValidSubmitDTO(MintTokenDto, {
      tokenClass: currency.tokenClassKey(),
      owner: users.attacker.identityKey,
      quantity: new BigNumber("1000000000000")
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:MintToken")
      .signed(users.attacker.privateKey);

    // When
    const response = await contract.MintToken(ctx, dto);

    // Then: Should reject with InsufficientMintAllowanceError since attacker has no allowances
    expect(response).toEqual(
      GalaChainResponse.Error(
        new InsufficientMintAllowanceError(
          users.attacker.identityKey,
          new BigNumber("0"),
          new BigNumber("1000000000000"),
          currency.tokenInstanceKey(),
          users.attacker.identityKey
        )
      )
    );
    expect(getWrites()).toEqual({});
  });

  test("does not mint when allowance grantor is no longer an authority", async () => {
    // Given
    const currencyInstance = currency.tokenInstance();
    const currencyClass = currency.tokenClass();
    const mintQty = new BigNumber("100");

    // Create allowance from admin
    const tokenAllowance = currency.tokenAllowance();

    // Remove admin from authorities (simulating revoked authority)
    currencyClass.authorities = [];

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.admin)
      .savedState(currencyClass, currencyInstance, tokenAllowance)
      .savedRangeState([]);

    const dto = await createValidSubmitDTO(MintTokenDto, {
      tokenClass: currency.tokenClassKey(),
      owner: users.testUser1.identityKey,
      quantity: mintQty
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:MintToken")
      .signed(users.admin.privateKey);

    // When
    const response = await contract.MintToken(ctx, dto);

    // Then - should fail with insufficient allowance
    expect(response).toEqual(
      GalaChainResponse.Error(
        new InsufficientMintAllowanceError(
          users.admin.identityKey,
          new BigNumber("0"),
          mintQty,
          currency.tokenInstanceKey(),
          users.testUser1.identityKey
        )
      )
    );
    expect(getWrites()).toEqual({});
  });

  test("mints using valid authority allowance when mixed with revoked authority allowance", async () => {
    // Given
    const currencyInstance = currency.tokenInstance();
    const currencyClass = currency.tokenClass();
    const mintQty = new BigNumber("50");

    // Allowance from valid authority (admin is in authorities)
    const validAllowance = await createValidChainObject(TokenAllowance, {
      ...currency.tokenAllowancePlain(1),
      grantedBy: users.admin.identityKey,
      grantedTo: users.admin.identityKey,
      quantity: new BigNumber("100"),
      quantitySpent: new BigNumber("0"),
      uses: new BigNumber("1"),
      usesSpent: new BigNumber("0")
    });

    // Allowance from revoked authority (testUser1 is NOT in authorities)
    const revokedAllowance = await createValidChainObject(TokenAllowance, {
      ...currency.tokenAllowancePlain(2),
      grantedBy: users.testUser1.identityKey,
      grantedTo: users.admin.identityKey,
      quantity: new BigNumber("100"),
      quantitySpent: new BigNumber("0"),
      uses: new BigNumber("1"),
      usesSpent: new BigNumber("0"),
      created: 2
    });

    // Only admin is authority (testUser1 is not)
    currencyClass.authorities = [users.admin.identityKey];

    const { ctx, contract } = fixture(GalaChainTokenContract)
      .registeredUsers(users.admin)
      .savedState(currencyClass, currencyInstance, validAllowance, revokedAllowance)
      .savedRangeState([]);

    const dto = await createValidSubmitDTO(MintTokenDto, {
      tokenClass: currency.tokenClassKey(),
      owner: users.testUser1.identityKey,
      quantity: mintQty
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:MintToken")
      .signed(users.admin.privateKey);

    // When
    const response = await contract.MintToken(ctx, dto);

    // Then - should succeed using only valid allowance
    expect(response).toEqual(GalaChainResponse.Success([currency.tokenInstanceKey()]));
  });
});

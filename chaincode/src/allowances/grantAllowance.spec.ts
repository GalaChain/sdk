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
  AllowanceType,
  BatchDto,
  ChainObject,
  GalaChainResponse,
  GrantAllowanceDto,
  RangedChainObject,
  TokenAllowance,
  TokenBalance,
  TokenClaim,
  TokenInstance,
  TokenInstanceQueryKey,
  TokenMintAllowance,
  TokenMintAllowanceRequest,
  TokenMintRequest,
  TokenMintStatus,
  asValidUserAlias,
  createValidChainObject,
  createValidDTO,
  createValidRangedChainObject,
  createValidSubmitDTO
} from "@gala-chain/api";
import { fixture, transactionErrorKey, users, writesMap } from "@gala-chain/test";
import BigNumber from "bignumber.js";
import { instanceToInstance, instanceToPlain, plainToInstance } from "class-transformer";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { fetchMintAllowanceSupply, fetchMintAllowanceSupplyAtTxTime } from "../mint/fetchMintAllowanceSupply";
import { currency, nft } from "../testdata/index";
import {
  InvalidDecimalError,
  NftInstanceAllowanceMismatchError,
  NotATokenAuthorityError
} from "../token/TokenError";
import { inverseEpoch, inverseTime } from "../utils";
import {
  DuplicateAllowanceError,
  DuplicateUserError,
  MintCapacityExceededError,
  TotalSupplyExceededError
} from "./AllowanceError";
import { grantAllowance, putMintAllowanceRequestsOnChain, putMintAllowancesOnChain } from "./grantAllowance";

describe("GrantAllowance", () => {
  it("should GrantAllowance", async () => {
    const nftInstance = await createValidChainObject(TokenInstance, {
      ...nft.tokenInstance1(),
      owner: users.testUser2.identityKey
    });
    const nftClass = nft.tokenClass();
    const nftClassKey = nft.tokenClassKey();
    const nftInstanceQueryKey = await createValidDTO(TokenInstanceQueryKey, nft.tokenInstance1KeyPlain());

    const nftBalance = new TokenBalance({
      owner: users.testUser2.identityKey,
      ...nftClassKey
    });
    nftBalance.addInstance(new BigNumber("1"));

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.testUser2)
      .savedState(nftClass, nftInstance, nftBalance);

    const dto: GrantAllowanceDto = await createValidSubmitDTO(GrantAllowanceDto, {
      tokenInstance: nftInstanceQueryKey,
      quantities: [{ user: users.testUser1.identityKey, quantity: new BigNumber("1") }],
      allowanceType: AllowanceType.Lock,
      uses: new BigNumber("1")
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:GrantAllowance")
      .signed(users.testUser2.privateKey);

    // When
    const response = await contract.GrantAllowance(ctx, dto);

    // Then
    const allowance = nft.tokenAllowance((a) => ({
      ...a,
      created: ctx.txUnixTime,
      quantity: new BigNumber("1")
    }));
    expect(response).toEqual(GalaChainResponse.Success([allowance]));
    expect(getWrites()).toEqual(writesMap(allowance));
  });

  it("should refuse to grant again under an identity whose claim history remains", async () => {
    // Given
    const nftInstance = await createValidChainObject(TokenInstance, {
      ...nft.tokenInstance1(),
      owner: users.testUser2.identityKey
    });
    const nftBalance = new TokenBalance({ owner: users.testUser2.identityKey, ...nft.tokenClassKey() });
    nftBalance.addInstance(new BigNumber("1"));

    const testFixture = fixture(GalaChainTokenContract)
      .registeredUsers(users.testUser2)
      .savedState(nft.tokenClass(), nftInstance, nftBalance);
    const { ctx, contract } = testFixture;

    // A claim recorded by an earlier, since deleted, allowance granted at this same time
    const earlierClaim = plainToInstance(TokenClaim, {
      ownerKey: users.testUser1.identityKey,
      issuerKey: users.testUser2.identityKey,
      ...nft.tokenInstance1KeyPlain(),
      action: AllowanceType.Lock,
      allowanceCreated: ctx.txUnixTime,
      claimSequence: new BigNumber("1"),
      quantity: new BigNumber("1"),
      created: ctx.txUnixTime
    });
    testFixture.savedState(earlierClaim);

    const dto = await createValidSubmitDTO(GrantAllowanceDto, {
      tokenInstance: await createValidDTO(TokenInstanceQueryKey, nft.tokenInstance1KeyPlain()),
      quantities: [{ user: users.testUser1.identityKey, quantity: new BigNumber("1") }],
      allowanceType: AllowanceType.Lock,
      uses: new BigNumber("1")
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:GrantAllowance")
      .signed(users.testUser2.privateKey);

    // When
    const response = await contract.GrantAllowance(ctx, dto);

    // Then
    expect(response).toEqual(transactionErrorKey("CONFLICT"));
  });

  it("should reject non-mint NFT allowance with quantity other than 1", async () => {
    const nftInstance = await createValidChainObject(TokenInstance, {
      ...nft.tokenInstance1(),
      owner: users.testUser2.identityKey
    });
    const nftClass = nft.tokenClass();
    const nftClassKey = nft.tokenClassKey();
    const nftInstanceQueryKey = await createValidDTO(TokenInstanceQueryKey, nft.tokenInstance1KeyPlain());

    const nftBalance = new TokenBalance({
      owner: users.testUser2.identityKey,
      ...nftClassKey
    });
    nftBalance.addInstance(new BigNumber("1"));

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.testUser2)
      .savedState(nftClass, nftInstance, nftBalance);

    const dto: GrantAllowanceDto = await createValidSubmitDTO(GrantAllowanceDto, {
      tokenInstance: nftInstanceQueryKey,
      quantities: [{ user: users.testUser1.identityKey, quantity: new BigNumber("2") }],
      allowanceType: AllowanceType.Lock,
      uses: new BigNumber("1")
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:GrantAllowance")
      .signed(users.testUser2.privateKey);

    // When
    const response = await contract.GrantAllowance(ctx, dto);

    // Then
    expect(response).toEqual(
      expect.objectContaining({
        Status: 0,
        Message: expect.stringContaining("Quantity for non-fungible token allowance must be 1 (got 2)")
      })
    );
    expect(getWrites()).toEqual({});
  });

  it("should fail to GrantAllowance when the instance is missing in balance", async () => {
    const nftInstance = await createValidChainObject(TokenInstance, {
      ...nft.tokenInstance1(),
      owner: users.testUser2.identityKey
    });
    const nftClass = nft.tokenClass();
    const nftClassKey = nft.tokenClassKey();
    const nftInstanceQueryKey = await createValidDTO(TokenInstanceQueryKey, nft.tokenInstance1KeyPlain());

    const nftBalance = new TokenBalance({
      owner: users.testUser2.identityKey,
      ...nftClassKey
    });
    expect(nftBalance.getNftInstanceIds()).toEqual([]);

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.testUser2)
      .savedState(nftClass, nftInstance, nftBalance);

    const dto: GrantAllowanceDto = await createValidSubmitDTO(GrantAllowanceDto, {
      tokenInstance: nftInstanceQueryKey,
      quantities: [{ user: users.testUser1.identityKey, quantity: new BigNumber("100") }],
      allowanceType: AllowanceType.Lock,
      uses: new BigNumber("1")
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:GrantAllowance")
      .signed(users.testUser2.privateKey);

    // When
    const response = await contract.GrantAllowance(ctx, dto);

    // Then
    expect(response).toEqual(transactionErrorKey("TOKEN_NOT_IN_BALANCE"));
    expect(getWrites()).toEqual(writesMap());
  });

  it("should fail to GrantAllowance when quantity is less than decimal limit", async () => {
    // Given
    const currencyInstance = currency.tokenInstance();
    const currencyClass = currency.tokenClass();
    const currencyClassKey = currency.tokenClassKey();
    const currencyInstanceQueryKey = await createValidDTO(
      TokenInstanceQueryKey,
      currency.tokenInstanceKeyPlain()
    );

    const currencyBalance = new TokenBalance({ owner: users.testUser2.identityKey, ...currencyClassKey });
    currencyBalance.addQuantity(new BigNumber("1000"));

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.testUser2)
      .savedState(currencyClass, currencyInstance, currencyBalance);

    const decimalQuantity = new BigNumber("0.000000000001");

    const dto: GrantAllowanceDto = await createValidSubmitDTO(GrantAllowanceDto, {
      tokenInstance: currencyInstanceQueryKey,
      quantities: [{ user: users.testUser1.identityKey, quantity: decimalQuantity }],
      allowanceType: AllowanceType.Lock,
      uses: new BigNumber("1")
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:GrantAllowance")
      .signed(users.testUser2.privateKey);

    // When
    const response = await contract.GrantAllowance(ctx, dto);

    // Then
    expect(response).toEqual(
      GalaChainResponse.Error(new InvalidDecimalError(decimalQuantity, currencyClass.decimals))
    );
    expect(getWrites()).toEqual({});
  });

  it("should allow user to GrantAllowance for fungible token when quantity is greater than balance", async () => {
    // Given
    const currencyInstance = currency.tokenInstance();
    const currencyClass = currency.tokenClass();
    const currencyClassKey = currency.tokenClassKey();
    const currencyInstanceQueryKey = await createValidDTO(
      TokenInstanceQueryKey,
      currency.tokenInstanceKeyPlain()
    );

    const currencyBalance = new TokenBalance({ owner: users.testUser2.identityKey, ...currencyClassKey });
    currencyBalance.addQuantity(new BigNumber("1000"));

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.testUser2)
      .savedState(currencyClass, currencyInstance, currencyBalance);

    const dto: GrantAllowanceDto = await createValidSubmitDTO(GrantAllowanceDto, {
      tokenInstance: currencyInstanceQueryKey,
      quantities: [{ user: users.testUser1.identityKey, quantity: new BigNumber("1001") }],
      allowanceType: AllowanceType.Lock,
      uses: new BigNumber("1")
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:GrantAllowance")
      .signed(users.testUser2.privateKey);

    // When
    const response = await contract.GrantAllowance(ctx, dto);

    // Then
    const allowance = currency.tokenAllowance((a) => ({
      ...a,
      created: ctx.txUnixTime,
      quantity: new BigNumber("1001"),
      grantedBy: users.testUser2.identityKey,
      grantedTo: users.testUser1.identityKey,
      allowanceType: AllowanceType.Lock
    }));
    expect(response).toEqual(GalaChainResponse.Success([allowance]));
    expect(getWrites()).toEqual(writesMap(allowance));
  });

  it("should GrantAllowance for fungible token when quantity is exactly balance", async () => {
    // Given
    const currencyInstance = currency.tokenInstance();
    const currencyClass = currency.tokenClass();
    const currencyClassKey = currency.tokenClassKey();
    const currencyInstanceQueryKey = await createValidDTO(
      TokenInstanceQueryKey,
      currency.tokenInstanceKeyPlain()
    );

    const currencyBalance = new TokenBalance({ owner: users.testUser2.identityKey, ...currencyClassKey });
    currencyBalance.addQuantity(new BigNumber("1000"));

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.testUser2)
      .savedState(currencyClass, currencyInstance, currencyBalance);

    const dto: GrantAllowanceDto = await createValidSubmitDTO(GrantAllowanceDto, {
      tokenInstance: currencyInstanceQueryKey,
      quantities: [{ user: users.testUser1.identityKey, quantity: new BigNumber("1000") }],
      allowanceType: AllowanceType.Lock,
      uses: new BigNumber("1")
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:GrantAllowance")
      .signed(users.testUser2.privateKey);

    // When
    const response = await contract.GrantAllowance(ctx, dto);

    // Then
    const allowance = currency.tokenAllowance((a) => ({
      ...a,
      created: ctx.txUnixTime,
      quantity: new BigNumber("1000"),
      grantedBy: users.testUser2.identityKey,
      grantedTo: users.testUser1.identityKey,
      allowanceType: AllowanceType.Lock
    }));
    expect(response).toEqual(GalaChainResponse.Success([allowance]));
    expect(getWrites()).toEqual(writesMap(allowance));
  });

  it("should allow infinite Allowances for fungible token", async () => {
    // Given
    const currencyInstance = currency.tokenInstance();
    const currencyClass = currency.tokenClass();
    const currencyClassKey = currency.tokenClassKey();
    const currencyInstanceQueryKey = await createValidDTO(
      TokenInstanceQueryKey,
      currency.tokenInstanceKeyPlain()
    );

    const currencyBalance = plainToInstance(TokenBalance, {
      owner: users.testUser2.identityKey,
      ...currencyClassKey,
      instanceIds: [],
      quantity: new BigNumber("1000")
    });

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.testUser2)
      .savedState(currencyClass, currencyInstance, currencyBalance);

    const dto: GrantAllowanceDto = await createValidSubmitDTO(GrantAllowanceDto, {
      tokenInstance: currencyInstanceQueryKey,
      quantities: [{ user: users.testUser1.identityKey, quantity: new BigNumber(Infinity) }],
      allowanceType: AllowanceType.Lock,
      uses: new BigNumber(Infinity)
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:GrantAllowance")
      .signed(users.testUser2.privateKey);

    // When
    const response = await contract.GrantAllowance(ctx, dto);

    // Then
    const allowance = currency.tokenAllowance((a) => ({
      ...a,
      created: ctx.txUnixTime,
      quantity: new BigNumber(Infinity),
      grantedBy: users.testUser2.identityKey,
      grantedTo: users.testUser1.identityKey,
      allowanceType: AllowanceType.Lock,
      uses: new BigNumber(Infinity)
    }));
    delete allowance.quantitySpent;
    delete allowance.usesSpent;

    expect(response).toEqual(GalaChainResponse.Success([allowance]));
    expect(getWrites()).toEqual(writesMap(allowance));
  });

  it("keeps a finite use count for an unlimited-quantity allowance", async () => {
    // Given
    const currencyInstance = currency.tokenInstance();
    const currencyClass = currency.tokenClass();
    const currencyClassKey = currency.tokenClassKey();
    const currencyInstanceQueryKey = await createValidDTO(
      TokenInstanceQueryKey,
      currency.tokenInstanceKeyPlain()
    );

    const currencyBalance = plainToInstance(TokenBalance, {
      owner: users.testUser2.identityKey,
      ...currencyClassKey,
      instanceIds: [],
      quantity: new BigNumber("1000")
    });

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.testUser2)
      .savedState(currencyClass, currencyInstance, currencyBalance);

    const dto: GrantAllowanceDto = await createValidSubmitDTO(GrantAllowanceDto, {
      tokenInstance: currencyInstanceQueryKey,
      quantities: [{ user: users.testUser1.identityKey, quantity: new BigNumber(Infinity) }],
      allowanceType: AllowanceType.Lock,
      uses: new BigNumber("1")
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:GrantAllowance")
      .signed(users.testUser2.privateKey);

    // When
    const response = await contract.GrantAllowance(ctx, dto);

    // Then - the requested finite use count is preserved and a use counter is initialized,
    // while the unlimited quantity leaves no quantity counter
    const allowance = currency.tokenAllowance((a) => ({
      ...a,
      created: ctx.txUnixTime,
      quantity: new BigNumber(Infinity),
      grantedBy: users.testUser2.identityKey,
      grantedTo: users.testUser1.identityKey,
      allowanceType: AllowanceType.Lock,
      uses: new BigNumber("1"),
      usesSpent: new BigNumber("0")
    }));
    delete allowance.quantitySpent;

    expect(response).toEqual(GalaChainResponse.Success([allowance]));
    expect(getWrites()).toEqual(writesMap(allowance));
  });

  it("resolves an eth recipient reference to the registered alias", async () => {
    // Given
    const currencyInstance = currency.tokenInstance();
    const currencyClass = currency.tokenClass();
    const currencyClassKey = currency.tokenClassKey();
    const currencyInstanceQueryKey = await createValidDTO(
      TokenInstanceQueryKey,
      currency.tokenInstanceKeyPlain()
    );

    const currencyBalance = new TokenBalance({ owner: users.testUser2.identityKey, ...currencyClassKey });
    currencyBalance.addQuantity(new BigNumber("1000"));

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.testUser1, users.testUser2)
      .savedState(currencyClass, currencyInstance, currencyBalance);

    // The recipient is supplied by an equivalent eth| reference, while the
    // user is registered under a client| alias.
    const dto: GrantAllowanceDto = await createValidSubmitDTO(GrantAllowanceDto, {
      tokenInstance: currencyInstanceQueryKey,
      quantities: [
        {
          user: asValidUserAlias(`eth|${users.testUser1.ethAddress}`),
          quantity: new BigNumber("1000")
        }
      ],
      allowanceType: AllowanceType.Lock,
      uses: new BigNumber("1")
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:GrantAllowance")
      .signed(users.testUser2.privateKey);

    // When
    const response = await contract.GrantAllowance(ctx, dto);

    // Then - the stored allowance uses the resolved client alias
    const allowance = currency.tokenAllowance((a) => ({
      ...a,
      created: ctx.txUnixTime,
      quantity: new BigNumber("1000"),
      grantedBy: users.testUser2.identityKey,
      grantedTo: users.testUser1.identityKey,
      allowanceType: AllowanceType.Lock
    }));
    expect(response).toEqual(GalaChainResponse.Success([allowance]));
    expect(getWrites()).toEqual(writesMap(allowance));
  });

  it("ensures a unique set of users", async () => {
    // Given
    const currencyInstance = currency.tokenInstance();
    const currencyClass = currency.tokenClass();
    const currencyClassKey = currency.tokenClassKey();
    const currencyInstanceQueryKey = await createValidDTO(
      TokenInstanceQueryKey,
      currency.tokenInstanceKeyPlain()
    );

    const currencyBalance = new TokenBalance({ owner: users.testUser2.identityKey, ...currencyClassKey });
    currencyBalance.addQuantity(new BigNumber("1000"));

    const { ctx, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.testUser2)
      .savedState(currencyClass, currencyInstance, currencyBalance);

    const dto: GrantAllowanceDto = await createValidSubmitDTO(GrantAllowanceDto, {
      tokenInstance: currencyInstanceQueryKey,
      quantities: [{ user: users.testUser1.identityKey, quantity: new BigNumber("100") }],
      allowanceType: AllowanceType.Lock,
      uses: new BigNumber("1")
    });

    // done separately to bypass validation
    dto.quantities = [dto.quantities[0], dto.quantities[0]];

    dto.sign(users.testUser2.privateKey);

    // When
    // we don't call contract.GrantAllowance directly because it will throw an error on dto validation,
    // and we want to be sure we validate it again inside the function (TODO do we?)
    const response = grantAllowance(ctx, { ...dto, expires: dto.expires ?? 0 });

    // Then
    await expect(response).rejects.toEqual(new DuplicateUserError(dto.quantities.map((q) => q.user)));
    expect(getWrites()).toEqual({});
  });

  it("Supports PartialKeys for NFTs, but skips any FT retrieved", async () => {
    // Given
    const currencyInstance = currency.tokenInstance();
    const currencyClass = currency.tokenClass();
    const currencyClassKey = currency.tokenClassKey();
    const currencyInstanceQueryKey = await createValidDTO(
      TokenInstanceQueryKey,
      currency.tokenInstanceKeyPlain()
    );

    const nftClass = nft.tokenClass();
    const nftClassKey = nft.tokenClassKey();
    const nftInstance = await createValidChainObject(TokenInstance, {
      ...nft.tokenInstance1(),
      owner: users.testUser2.identityKey
    });

    const currencyBalance = new TokenBalance({
      owner: users.testUser2.identityKey,
      ...currencyClassKey
    });
    currencyBalance.addQuantity(new BigNumber("1000"));

    const nftBalance = new TokenBalance({ owner: users.testUser2.identityKey, ...nftClassKey });
    nftBalance.addInstance(new BigNumber("1"));

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.testUser2)
      .savedState(currencyClass, currencyInstance, nftClass, currencyBalance, nftBalance, nftInstance);

    const dto: GrantAllowanceDto = await createValidSubmitDTO(GrantAllowanceDto, {
      tokenInstance: currencyInstanceQueryKey,
      quantities: [{ user: users.testUser1.identityKey, quantity: new BigNumber("1") }],
      allowanceType: AllowanceType.Lock,
      uses: new BigNumber("1")
    });

    const partialDto = instanceToInstance(dto);
    partialDto.tokenInstance = await createValidDTO(TokenInstanceQueryKey, { collection: "TEST" });

    partialDto.dtoOperation = "asset-channel_basic-asset_GalaChainToken:GrantAllowance";
    partialDto.sign(users.testUser2.privateKey);

    // When
    const response = await contract.GrantAllowance(ctx, partialDto);

    // Then
    const allowance = nft.tokenAllowance((a) => ({
      ...a,
      created: ctx.txUnixTime,
      quantity: new BigNumber("1")
    }));
    expect(response).toEqual(GalaChainResponse.Success([allowance]));
    expect(getWrites()).toEqual(writesMap(allowance));
  });

  it("rejects a partial-key grant once the expanded pair budget is exceeded", async () => {
    // Given
    const originalMaxAggregateExpansion = GrantAllowanceDto.MAX_AGGREGATE_EXPANSION;
    GrantAllowanceDto.MAX_AGGREGATE_EXPANSION = 3;

    const nftClass = nft.tokenClass();
    const nftClassKey = nft.tokenClassKey();
    const nftBalance = new TokenBalance({ owner: users.testUser2.identityKey, ...nftClassKey });
    nftBalance.addInstance(new BigNumber("1"));
    nftBalance.addInstance(new BigNumber("2"));

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.testUser2)
      .savedState(nftClass, nftBalance);

    // 2 recipients x 2 NFT instances = 4 expanded pairs, over the lowered budget of 3.
    const dto = await createValidSubmitDTO(GrantAllowanceDto, {
      tokenInstance: await createValidDTO(TokenInstanceQueryKey, { collection: "TEST" }),
      quantities: [
        { user: users.testUser1.identityKey, quantity: new BigNumber("1") },
        { user: users.testUser3.identityKey, quantity: new BigNumber("1") }
      ],
      allowanceType: AllowanceType.Lock,
      uses: new BigNumber("1")
    });
    dto.dtoOperation = "asset-channel_basic-asset_GalaChainToken:GrantAllowance";
    dto.sign(users.testUser2.privateKey);

    try {
      // When
      const response = await contract.GrantAllowance(ctx, dto);

      // Then
      expect(response).toEqual(transactionErrorKey("GRANT_ALLOWANCE_PARTIAL_KEY_EXPANSION_LIMIT_EXCEEDED"));
      expect(getWrites()).toEqual(writesMap());
    } finally {
      GrantAllowanceDto.MAX_AGGREGATE_EXPANSION = originalMaxAggregateExpansion;
    }
  });

  it("refreshes an existing partial-key allowance for every recipient", async () => {
    const nftClass = nft.tokenClass();
    const nftClassKey = nft.tokenClassKey();
    const nftInstance = await createValidChainObject(TokenInstance, {
      ...nft.tokenInstance1(),
      owner: users.testUser2.identityKey
    });
    const nftBalance = new TokenBalance({ owner: users.testUser2.identityKey, ...nftClassKey });
    nftBalance.addInstance(new BigNumber("1"));

    const first = nft.tokenAllowance((allowance) => ({ ...allowance, created: 1 }));
    const second = nft.tokenAllowance((allowance) => ({
      ...allowance,
      created: 2,
      grantedTo: users.testUser3.identityKey
    }));

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.testUser2)
      .savedState(nftClass, nftBalance, nftInstance, first, second);

    const dto = await createValidSubmitDTO(GrantAllowanceDto, {
      tokenInstance: await createValidDTO(TokenInstanceQueryKey, { collection: "TEST" }),
      quantities: [
        { user: users.testUser1.identityKey, quantity: new BigNumber("100") },
        { user: users.testUser3.identityKey, quantity: new BigNumber("100") }
      ],
      allowanceType: AllowanceType.Lock,
      uses: new BigNumber("5"),
      expires: 50
    });
    dto.dtoOperation = "asset-channel_basic-asset_GalaChainToken:GrantAllowance";
    dto.sign(users.testUser2.privateKey);

    const response = await contract.GrantAllowance(ctx, dto);

    const refreshedFirst = nft.tokenAllowance((allowance) => ({
      ...allowance,
      created: 1,
      uses: new BigNumber("5"),
      expires: 50
    }));
    const refreshedSecond = nft.tokenAllowance((allowance) => ({
      ...allowance,
      created: 2,
      grantedTo: users.testUser3.identityKey,
      uses: new BigNumber("5"),
      expires: 50
    }));

    expect(response).toEqual(GalaChainResponse.Success([]));
    expect(getWrites()).toEqual(writesMap(refreshedFirst, refreshedSecond));
  });

  it("still grants an NFT to a recipient who does not already hold it", async () => {
    const nftClass = nft.tokenClass();
    const nftClassKey = nft.tokenClassKey();
    const nftInstance = await createValidChainObject(TokenInstance, {
      ...nft.tokenInstance1(),
      owner: users.testUser2.identityKey
    });
    const nftBalance = new TokenBalance({ owner: users.testUser2.identityKey, ...nftClassKey });
    nftBalance.addInstance(new BigNumber("1"));

    const existing = nft.tokenAllowance((allowance) => ({ ...allowance, created: 1 }));

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.testUser2)
      .savedState(nftClass, nftBalance, nftInstance, existing);

    const dto = await createValidSubmitDTO(GrantAllowanceDto, {
      tokenInstance: await createValidDTO(TokenInstanceQueryKey, { collection: "TEST" }),
      quantities: [
        { user: users.testUser1.identityKey, quantity: new BigNumber("1") },
        { user: users.testUser3.identityKey, quantity: new BigNumber("1") }
      ],
      allowanceType: AllowanceType.Lock,
      uses: new BigNumber("5"),
      expires: 50
    });
    dto.dtoOperation = "asset-channel_basic-asset_GalaChainToken:GrantAllowance";
    dto.sign(users.testUser2.privateKey);

    const response = await contract.GrantAllowance(ctx, dto);

    const refreshed = nft.tokenAllowance((allowance) => ({
      ...allowance,
      created: 1,
      uses: new BigNumber("5"),
      expires: 50
    }));
    const granted = nft.tokenAllowance((allowance) => ({
      ...allowance,
      created: ctx.txUnixTime,
      grantedTo: users.testUser3.identityKey,
      quantity: new BigNumber("1"),
      uses: new BigNumber("5"),
      expires: 50
    }));

    expect(response).toEqual(GalaChainResponse.Success([granted]));
    expect(getWrites()).toEqual(writesMap(refreshed, granted));
  });

  it("grants a fresh partial-key allowance when the recipient's existing row is fully spent", async () => {
    // Given
    const nftClass = nft.tokenClass();
    const nftClassKey = nft.tokenClassKey();
    const nftInstance = await createValidChainObject(TokenInstance, {
      ...nft.tokenInstance1(),
      owner: users.testUser2.identityKey
    });
    const nftBalance = new TokenBalance({ owner: users.testUser2.identityKey, ...nftClassKey });
    nftBalance.addInstance(new BigNumber("1"));

    // The recipient already has a historical allowance whose quantity is fully spent, so
    // refreshing its uses or expiry cannot restore any usable quantity.
    const spent = nft.tokenAllowance((allowance) => ({
      ...allowance,
      created: 1,
      quantity: new BigNumber("1"),
      quantitySpent: new BigNumber("1")
    }));

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.testUser2)
      .savedState(nftClass, nftBalance, nftInstance, spent);

    const dto = await createValidSubmitDTO(GrantAllowanceDto, {
      tokenInstance: await createValidDTO(TokenInstanceQueryKey, { collection: "TEST" }),
      quantities: [{ user: users.testUser1.identityKey, quantity: new BigNumber("1") }],
      allowanceType: AllowanceType.Lock,
      uses: new BigNumber("5"),
      expires: 50
    });
    dto.dtoOperation = "asset-channel_basic-asset_GalaChainToken:GrantAllowance";
    dto.sign(users.testUser2.privateKey);

    // When
    const response = await contract.GrantAllowance(ctx, dto);

    // Then - a fresh grant is created rather than the spent row being treated as coverage
    const granted = nft.tokenAllowance((allowance) => ({
      ...allowance,
      created: ctx.txUnixTime,
      quantity: new BigNumber("1"),
      uses: new BigNumber("5"),
      expires: 50
    }));

    expect(response).toEqual(GalaChainResponse.Success([granted]));
    expect(getWrites()).toEqual(writesMap(granted));
  });

  it("only permits tokenClass.authorities to Mint", async () => {
    // Given
    const nftInstance = await createValidChainObject(TokenInstance, {
      ...nft.tokenInstance1(),
      owner: users.testUser2.identityKey
    });
    const nftClass = nft.tokenClass();
    const nftInstanceQueryKey = await createValidDTO(TokenInstanceQueryKey, nft.tokenInstance1KeyPlain());

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.testUser2)
      .savedState(nftClass, nftInstance);

    const dto: GrantAllowanceDto = await createValidSubmitDTO(GrantAllowanceDto, {
      tokenInstance: nftInstanceQueryKey,
      quantities: [{ user: users.testUser1.identityKey, quantity: new BigNumber("100") }],
      allowanceType: AllowanceType.Mint,
      uses: new BigNumber("1")
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:GrantAllowance")
      .signed(users.testUser2.privateKey);

    // When
    const response = await contract.GrantAllowance(ctx, dto);

    // Then
    expect(response).toEqual(
      GalaChainResponse.Error(
        new NotATokenAuthorityError(
          users.testUser2.identityKey,
          nftClass.getCompositeKey(),
          nftClass.authorities
        )
      )
    );
    expect(getWrites()).toEqual({});
  });

  it("rejects a fungible Mint allowance grant at a nonzero instance", async () => {
    // Given
    const currencyInstance = currency.tokenInstance();
    const currencyClass = currency.tokenClass();
    const nonzeroInstance = new BigNumber("1");
    const currencyInstanceQueryKey = await createValidDTO(TokenInstanceQueryKey, {
      ...currency.tokenInstanceKeyPlain(),
      instance: nonzeroInstance
    });

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.admin)
      .savedState(currencyClass, currencyInstance);

    const dto: GrantAllowanceDto = await createValidSubmitDTO(GrantAllowanceDto, {
      tokenInstance: currencyInstanceQueryKey,
      quantities: [{ user: users.testUser1.identityKey, quantity: new BigNumber("100") }],
      allowanceType: AllowanceType.Mint,
      uses: new BigNumber("1")
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:GrantAllowance")
      .signed(users.admin.privateKey);

    // When
    const response = await contract.GrantAllowance(ctx, dto);

    // Then
    expect(response).toEqual(
      GalaChainResponse.Error(new NftInstanceAllowanceMismatchError(nonzeroInstance, AllowanceType.Mint))
    );
    expect(getWrites()).toEqual({});
  });

  it("grants a fungible Mint allowance at instance zero", async () => {
    // Given
    const currencyInstance = currency.tokenInstance();
    const currencyClass = currency.tokenClass();
    const currencyInstanceQueryKey = await createValidDTO(
      TokenInstanceQueryKey,
      currency.tokenInstanceKeyPlain()
    );

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.admin)
      .savedState(currencyClass, currencyInstance);

    const dto: GrantAllowanceDto = await createValidSubmitDTO(GrantAllowanceDto, {
      tokenInstance: currencyInstanceQueryKey,
      quantities: [{ user: users.testUser1.identityKey, quantity: new BigNumber("100") }],
      allowanceType: AllowanceType.Mint,
      uses: new BigNumber("1")
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:GrantAllowance")
      .signed(users.admin.privateKey);

    // When
    const response = await contract.GrantAllowance(ctx, dto);

    // Then
    expect(response).toEqual(GalaChainResponse.Success(expect.any(Array)));
    expect(Object.keys(getWrites()).length).toBeGreaterThan(0);
  });

  it("should fail to grant Infinite Mint allowance", async () => {
    // Given
    const currencyInstance = currency.tokenInstance();
    const currencyClass = currency.tokenClass();
    const currencyInstanceQueryKey = await createValidDTO(
      TokenInstanceQueryKey,
      currency.tokenInstanceKeyPlain()
    );

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.admin)
      .savedState(currencyClass, currencyInstance);

    const dto: GrantAllowanceDto = await createValidSubmitDTO(GrantAllowanceDto, {
      tokenInstance: currencyInstanceQueryKey,
      quantities: [{ user: users.testUser1.identityKey, quantity: new BigNumber(Infinity) }],
      allowanceType: AllowanceType.Mint,
      uses: new BigNumber(Infinity)
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:GrantAllowance")
      .signed(users.admin.privateKey);

    const response = await contract.GrantAllowance(ctx, dto);

    // Then
    expect(response).toEqual(
      GalaChainResponse.Error(
        new MintCapacityExceededError(
          currencyClass.getCompositeKey(),
          currencyClass.maxCapacity,
          new BigNumber(Infinity)
        )
      )
    );
    expect(getWrites()).toEqual({});
  });

  it("counts the seeded historical allowance against mint capacity", async () => {
    // Given
    const currencyInstance = currency.tokenInstance();
    // A class seeded with a historical allowance baseline close to its capacity.
    const currencyClass = currency.tokenClass((t) => ({
      ...t,
      maxCapacity: new BigNumber("100"),
      totalMintAllowance: new BigNumber("80")
    }));
    const currencyInstanceQueryKey = await createValidDTO(
      TokenInstanceQueryKey,
      currency.tokenInstanceKeyPlain()
    );

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.admin)
      .savedState(currencyClass, currencyInstance);

    // A grant that fits the record-based count alone but overflows the seeded baseline plus it.
    const dto: GrantAllowanceDto = await createValidSubmitDTO(GrantAllowanceDto, {
      tokenInstance: currencyInstanceQueryKey,
      quantities: [{ user: users.testUser1.identityKey, quantity: new BigNumber("30") }],
      allowanceType: AllowanceType.Mint,
      uses: new BigNumber("1")
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:GrantAllowance")
      .signed(users.admin.privateKey);

    // When
    const response = await contract.GrantAllowance(ctx, dto);

    // Then
    expect(response).toEqual(
      GalaChainResponse.Error(
        new MintCapacityExceededError(
          currencyClass.getCompositeKey(),
          currencyClass.maxCapacity,
          new BigNumber("30")
        )
      )
    );
    expect(getWrites()).toEqual({});
  });

  it("rejects a mint allowance grant against the reconciled supply when the stored total lags", async () => {
    // Given
    const currencyInstance = currency.tokenInstance();
    // A migrated class whose stored total lags the historical mint records.
    const currencyClass = currency.tokenClass((t) => ({
      ...t,
      maxSupply: new BigNumber("100"),
      totalSupply: new BigNumber("10")
    }));
    const currencyInstanceQueryKey = await createValidDTO(
      TokenInstanceQueryKey,
      currency.tokenInstanceKeyPlain()
    );

    const { ctx: seedCtx } = fixture(GalaChainTokenContract);
    // Mint-request history shows a higher reconciled supply than the stored class total.
    const priorMint = await createValidRangedChainObject(TokenMintRequest, {
      id: "prior-mint",
      collection: currencyClass.collection,
      category: currencyClass.category,
      type: currencyClass.type,
      additionalKey: currencyClass.additionalKey,
      timeKey: inverseTime(seedCtx, 0),
      totalKnownMintsCount: new BigNumber("0"),
      requestor: users.admin.identityKey,
      owner: users.testUser1.identityKey,
      created: seedCtx.txUnixTime,
      quantity: new BigNumber("90"),
      state: TokenMintStatus.Minted,
      epoch: inverseEpoch(seedCtx, 0)
    });

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.admin)
      .savedState(currencyClass, currencyInstance)
      .savedRangeState([priorMint]);

    // A grant that fits the stored total but overflows maxSupply against the reconciled supply.
    const dto: GrantAllowanceDto = await createValidSubmitDTO(GrantAllowanceDto, {
      tokenInstance: currencyInstanceQueryKey,
      quantities: [{ user: users.testUser1.identityKey, quantity: new BigNumber("30") }],
      allowanceType: AllowanceType.Mint,
      uses: new BigNumber("1")
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:GrantAllowance")
      .signed(users.admin.privateKey);

    // When
    const response = await contract.GrantAllowance(ctx, dto);

    // Then
    expect(response).toEqual(
      GalaChainResponse.Error(
        new TotalSupplyExceededError(
          currencyClass.getCompositeKey(),
          currencyClass.maxSupply,
          new BigNumber("30")
        )
      )
    );
    expect(getWrites()).toEqual({});
  });

  describe("grants admitted at the same time", () => {
    const cappedClass = () =>
      currency.tokenClass((t) => ({
        ...t,
        maxSupply: new BigNumber("100"),
        maxCapacity: new BigNumber("1000")
      }));

    const mintGrant = async (user: string, quantity: string) => {
      const tokenInstance = await createValidDTO(TokenInstanceQueryKey, currency.tokenInstanceKeyPlain());
      return {
        tokenInstance,
        allowanceType: AllowanceType.Mint,
        quantities: [{ user: asValidUserAlias(user), quantity: new BigNumber(quantity) }],
        uses: new BigNumber("1"),
        expires: 0
      };
    };

    it("counts a grant written earlier in the same transaction against maxSupply", async () => {
      // Given
      const currencyClass = cappedClass();
      const { ctx } = fixture(GalaChainTokenContract)
        .registeredUsers(users.admin, users.testUser1, users.testUser2)
        .callingUser(users.admin)
        .savedState(currencyClass, currency.tokenInstance());
      await grantAllowance(ctx, await mintGrant(users.testUser1.identityKey, "60"));

      // When
      const second = grantAllowance(ctx, await mintGrant(users.testUser2.identityKey, "60"));

      // Then
      await expect(second).rejects.toThrow(TotalSupplyExceededError);
    });

    it("still admits same-transaction grants that fit maxSupply together", async () => {
      // Given
      const currencyClass = cappedClass();
      const { ctx } = fixture(GalaChainTokenContract)
        .registeredUsers(users.admin, users.testUser1, users.testUser2)
        .callingUser(users.admin)
        .savedState(currencyClass, currency.tokenInstance());
      await grantAllowance(ctx, await mintGrant(users.testUser1.identityKey, "60"));

      // When
      const second = await grantAllowance(ctx, await mintGrant(users.testUser2.identityKey, "40"));

      // Then
      expect(second).toHaveLength(1);
      expect(await fetchMintAllowanceSupplyAtTxTime(ctx, currencyClass)).toEqual(new BigNumber("100"));
    });

    it("counts a grant committed by another transaction with the same timestamp", async () => {
      // Given
      const currencyClass = cappedClass();
      const testFixture = fixture(GalaChainTokenContract)
        .registeredUsers(users.admin, users.testUser1, users.testUser2)
        .callingUser(users.admin)
        .savedState(currencyClass, currency.tokenInstance());
      const { ctx } = testFixture;
      const committed = await createValidRangedChainObject(TokenMintAllowanceRequest, {
        id: "-",
        collection: currencyClass.collection,
        category: currencyClass.category,
        type: currencyClass.type,
        additionalKey: currencyClass.additionalKey,
        timeKey: inverseTime(ctx, 0),
        totalKnownMintAllowancesCount: new BigNumber("0"),
        grantedBy: users.admin.identityKey,
        grantedTo: users.testUser1.identityKey,
        created: ctx.txUnixTime,
        quantity: new BigNumber("60"),
        state: TokenMintStatus.Unknown,
        epoch: inverseEpoch(ctx, 0),
        expires: 0,
        uses: new BigNumber("1")
      });
      committed.id = committed.requestId();
      testFixture.savedRangeState([committed]);

      // When
      const grant = grantAllowance(ctx, await mintGrant(users.testUser2.identityKey, "60"));

      // Then
      await expect(grant).rejects.toThrow(TotalSupplyExceededError);
    });

    it("rejects a batch whose mint grants together exceed maxSupply", async () => {
      // Given
      const currencyClass = cappedClass();
      const { ctx, contract } = fixture(GalaChainTokenContract)
        .caClientIdentity("curator", "CuratorOrg")
        .registeredUsers(users.admin, users.testUser1, users.testUser2)
        .savedState(currencyClass, currency.tokenInstance());
      const signedGrant = async (user: string, quantity: string, uniqueKey: string) =>
        (
          await createValidSubmitDTO(GrantAllowanceDto, {
            tokenInstance: await createValidDTO(TokenInstanceQueryKey, currency.tokenInstanceKeyPlain()),
            quantities: [{ user: asValidUserAlias(user), quantity: new BigNumber(quantity) }],
            allowanceType: AllowanceType.Mint,
            uses: new BigNumber("1"),
            uniqueKey
          })
        )
          .withOperation("asset-channel_basic-asset_GalaChainToken:GrantAllowance")
          .signed(users.admin.privateKey);
      const batch = plainToInstance(BatchDto, {
        uniqueKey: "batch-two-grants",
        operations: [
          { method: "GrantAllowance", dto: await signedGrant(users.testUser1.identityKey, "60", "grant-1") },
          { method: "GrantAllowance", dto: await signedGrant(users.testUser2.identityKey, "60", "grant-2") }
        ]
      });

      // When
      const response = await contract.BatchSubmit(ctx, batch);

      // Then
      expect(response).toEqual(
        GalaChainResponse.Success([
          expect.objectContaining({ Status: 1 }),
          expect.objectContaining({ Status: 0, ErrorKey: "TOTAL_SUPPLY_EXCEEDED" })
        ])
      );
    });

    it("admits a grant on a class minted before grant records only up to the mintable remainder", async () => {
      // Given
      // A legacy class: 973 minted without grant records, 27 granted on record, cap 1000.
      const legacyClass = currency.tokenClass((t) => ({
        ...t,
        maxSupply: new BigNumber("1000"),
        maxCapacity: new BigNumber("Infinity"),
        totalSupply: new BigNumber("973")
      }));
      const { ctx: seedCtx } = fixture(GalaChainTokenContract);
      const priorGrant = await createValidRangedChainObject(TokenMintAllowanceRequest, {
        id: "-",
        collection: legacyClass.collection,
        category: legacyClass.category,
        type: legacyClass.type,
        additionalKey: legacyClass.additionalKey,
        timeKey: inverseTime(seedCtx, 60_000),
        totalKnownMintAllowancesCount: new BigNumber("0"),
        grantedBy: users.admin.identityKey,
        grantedTo: users.testUser1.identityKey,
        created: seedCtx.txUnixTime - 60_000,
        quantity: new BigNumber("27"),
        state: TokenMintStatus.Unknown,
        epoch: inverseEpoch(seedCtx, 60_000),
        expires: 0,
        uses: new BigNumber("1")
      });
      priorGrant.id = priorGrant.requestId();
      const setup = () =>
        fixture(GalaChainTokenContract)
          .registeredUsers(users.admin, users.testUser2)
          .callingUser(users.admin)
          .savedState(legacyClass, currency.tokenInstance())
          .savedRangeState([priorGrant]);

      // When
      const overRemainder = grantAllowance(setup().ctx, await mintGrant(users.testUser2.identityKey, "28"));
      const atRemainder = grantAllowance(setup().ctx, await mintGrant(users.testUser2.identityKey, "27"));

      // Then
      await expect(overRemainder).rejects.toThrow(TotalSupplyExceededError);
      await expect(atRemainder).resolves.toHaveLength(1);
    });
  });

  it("grants a finite-quantity mint allowance with unlimited uses", async () => {
    // Given
    const nftInstance = await createValidChainObject(TokenInstance, {
      ...nft.tokenInstance1(),
      owner: users.testUser2.identityKey
    });
    const nftClass = nft.tokenClass();
    const { collection, category, type, additionalKey } = nft.tokenInstance1KeyPlain();
    const instance = TokenInstance.FUNGIBLE_TOKEN_INSTANCE;
    const nftInstanceQueryKey = await createValidDTO(TokenInstanceQueryKey, {
      collection,
      category,
      type,
      additionalKey,
      instance
    });

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.admin)
      .savedState(nftClass, nftInstance);

    const dto: GrantAllowanceDto = await createValidSubmitDTO(GrantAllowanceDto, {
      tokenInstance: nftInstanceQueryKey,
      quantities: [{ user: users.testUser1.identityKey, quantity: new BigNumber("100") }],
      allowanceType: AllowanceType.Mint,
      uses: new BigNumber(Infinity)
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:GrantAllowance")
      .signed(users.admin.privateKey);

    // When
    const response = await contract.GrantAllowance(ctx, dto);

    // Then
    expect(response).toEqual(GalaChainResponse.Success(expect.any(Array)));

    const requests = Object.entries(getWrites())
      .filter(([key]) => key.startsWith(TokenMintAllowanceRequest.INDEX_KEY))
      .map(([, value]) => RangedChainObject.deserialize(TokenMintAllowanceRequest, value));
    expect(requests).toHaveLength(1);
    expect(requests[0].uses).toEqual(new BigNumber(Infinity));
    expect(requests[0].quantity).toEqual(new BigNumber("100"));
  });

  it("prevents issuing duplicate Lock allowances", async () => {
    // Given
    const nftInstance = await createValidChainObject(TokenInstance, {
      ...nft.tokenInstance1(),
      owner: users.testUser2.identityKey
    });
    const nftClass = nft.tokenClass();
    const nftClassKey = nft.tokenClassKey();
    const nftInstanceQueryKey = await createValidDTO(TokenInstanceQueryKey, nft.tokenInstance1KeyPlain());

    const nftBalance = new TokenBalance({ owner: users.testUser2.identityKey, ...nftClassKey });
    nftBalance.addInstance(new BigNumber("1"));

    const existingAllowance = await createValidChainObject(TokenAllowance, {
      grantedTo: users.testUser1.identityKey,
      ...nft.tokenInstance1KeyPlain(),
      allowanceType: AllowanceType.Lock,
      grantedBy: users.testUser2.identityKey,
      created: 1,
      uses: new BigNumber("1"),
      usesSpent: new BigNumber("0"),
      expires: 0,
      quantity: new BigNumber("1"),
      quantitySpent: new BigNumber("0")
    });

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.testUser2)
      .savedState(nftClass, nftInstance, existingAllowance, nftBalance);

    existingAllowance.created = ctx.txUnixTime;

    const existingChainKey = `client|testUser1$TEST$Item$Potion$Elixir$1$1$client|testUser2`;
    const expectedErrorPayload = instanceToPlain(existingAllowance);

    const dto: GrantAllowanceDto = await createValidSubmitDTO(GrantAllowanceDto, {
      tokenInstance: nftInstanceQueryKey,
      quantities: [{ user: users.testUser1.identityKey, quantity: new BigNumber("1") }],
      allowanceType: AllowanceType.Lock,
      uses: new BigNumber("1")
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:GrantAllowance")
      .signed(users.testUser2.privateKey);

    // When
    const response = await contract.GrantAllowance(ctx, dto);

    // Then
    expect(response).toEqual(
      GalaChainResponse.Error(new DuplicateAllowanceError(existingChainKey, expectedErrorPayload))
    );
    expect(getWrites()).toEqual({});
  });

  it("merges a new grant into an exhausted allowance at the same key", async () => {
    // Given
    const currencyInstance = currency.tokenInstance();
    const currencyClass = currency.tokenClass();
    const currencyClassKey = currency.tokenClassKey();
    const currencyInstanceQueryKey = await createValidDTO(
      TokenInstanceQueryKey,
      currency.tokenInstanceKeyPlain()
    );

    const currencyBalance = new TokenBalance({ owner: users.testUser2.identityKey, ...currencyClassKey });
    currencyBalance.addQuantity(new BigNumber("1000"));

    const f = fixture(GalaChainTokenContract).registeredUsers(users.testUser2);

    // This allowance already recorded two claims (usesSpent and quantitySpent reached their limits)
    // and is no longer useable. It shares the new grant's created time (ctx.txUnixTime) so the grant
    // lands on the same TokenAllowance composite key.
    const exhaustedAllowance = await createValidChainObject(TokenAllowance, {
      grantedTo: users.testUser1.identityKey,
      ...currency.tokenInstanceKeyPlain(),
      allowanceType: AllowanceType.Lock,
      grantedBy: users.testUser2.identityKey,
      created: f.ctx.txUnixTime,
      uses: new BigNumber("2"),
      usesSpent: new BigNumber("2"),
      expires: 0,
      quantity: new BigNumber("100"),
      quantitySpent: new BigNumber("100")
    });

    const { ctx, contract, getWrites } = f.savedState(
      currencyClass,
      currencyInstance,
      exhaustedAllowance,
      currencyBalance
    );

    const dto: GrantAllowanceDto = await createValidSubmitDTO(GrantAllowanceDto, {
      tokenInstance: currencyInstanceQueryKey,
      quantities: [{ user: users.testUser1.identityKey, quantity: new BigNumber("50") }],
      allowanceType: AllowanceType.Lock,
      uses: new BigNumber("3"),
      expires: 7000000000000
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:GrantAllowance")
      .signed(users.testUser2.privateKey);

    // When
    const response = await contract.GrantAllowance(ctx, dto);

    // Then - one record with cumulative quantity and uses, keeping the spent counters so the next
    // claim continues past the earlier claims instead of overwriting them.
    const merged = await createValidChainObject(TokenAllowance, {
      grantedTo: users.testUser1.identityKey,
      ...currency.tokenInstanceKeyPlain(),
      allowanceType: AllowanceType.Lock,
      grantedBy: users.testUser2.identityKey,
      created: ctx.txUnixTime,
      uses: new BigNumber("5"),
      usesSpent: new BigNumber("2"),
      expires: 7000000000000,
      quantity: new BigNumber("150"),
      quantitySpent: new BigNumber("100")
    });

    expect(response).toEqual(GalaChainResponse.Success([merged]));
    expect(getWrites()).toEqual(writesMap(merged));
  });

  it("merges without restoring the unspent uses of a quantity-exhausted allowance", async () => {
    // Given
    const currencyInstance = currency.tokenInstance();
    const currencyClass = currency.tokenClass();
    const currencyClassKey = currency.tokenClassKey();
    const currencyInstanceQueryKey = await createValidDTO(
      TokenInstanceQueryKey,
      currency.tokenInstanceKeyPlain()
    );

    const currencyBalance = new TokenBalance({ owner: users.testUser2.identityKey, ...currencyClassKey });
    currencyBalance.addQuantity(new BigNumber("1000"));

    const f = fixture(GalaChainTokenContract).registeredUsers(users.testUser2);

    // This allowance is exhausted because its quantity is spent, even though only 2 of its 5 uses
    // were spent. It shares the new grant's created time so the grant lands on the same composite key.
    const quantityExhaustedAllowance = await createValidChainObject(TokenAllowance, {
      grantedTo: users.testUser1.identityKey,
      ...currency.tokenInstanceKeyPlain(),
      allowanceType: AllowanceType.Lock,
      grantedBy: users.testUser2.identityKey,
      created: f.ctx.txUnixTime,
      uses: new BigNumber("5"),
      usesSpent: new BigNumber("2"),
      expires: 0,
      quantity: new BigNumber("100"),
      quantitySpent: new BigNumber("100")
    });

    const { ctx, contract, getWrites } = f.savedState(
      currencyClass,
      currencyInstance,
      quantityExhaustedAllowance,
      currencyBalance
    );

    const dto: GrantAllowanceDto = await createValidSubmitDTO(GrantAllowanceDto, {
      tokenInstance: currencyInstanceQueryKey,
      quantities: [{ user: users.testUser1.identityKey, quantity: new BigNumber("50") }],
      allowanceType: AllowanceType.Lock,
      uses: new BigNumber("3"),
      expires: 7000000000000
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:GrantAllowance")
      .signed(users.testUser2.privateKey);

    // When
    const response = await contract.GrantAllowance(ctx, dto);

    // Then - only the new grant's uses are claimable (uses - usesSpent = 3), not the 3 left unspent
    // on the exhausted allowance. quantity = quantitySpent + new quantity, uses = usesSpent + new uses.
    const merged = await createValidChainObject(TokenAllowance, {
      grantedTo: users.testUser1.identityKey,
      ...currency.tokenInstanceKeyPlain(),
      allowanceType: AllowanceType.Lock,
      grantedBy: users.testUser2.identityKey,
      created: ctx.txUnixTime,
      uses: new BigNumber("5"),
      usesSpent: new BigNumber("2"),
      expires: 7000000000000,
      quantity: new BigNumber("150"),
      quantitySpent: new BigNumber("100")
    });

    expect(response).toEqual(GalaChainResponse.Success([merged]));
    expect(getWrites()).toEqual(writesMap(merged));
  });

  it("merges a new grant into an expired allowance at the same key", async () => {
    // Given
    const currencyInstance = currency.tokenInstance();
    const currencyClass = currency.tokenClass();
    const currencyClassKey = currency.tokenClassKey();
    const currencyInstanceQueryKey = await createValidDTO(
      TokenInstanceQueryKey,
      currency.tokenInstanceKeyPlain()
    );

    const currencyBalance = new TokenBalance({ owner: users.testUser2.identityKey, ...currencyClassKey });
    currencyBalance.addQuantity(new BigNumber("1000"));

    const f = fixture(GalaChainTokenContract).registeredUsers(users.testUser2);

    // This allowance expired before the new grant (expires is in the past) with one claim recorded.
    // It shares the new grant's created time so the grant lands on the same composite key.
    const expiredAllowance = await createValidChainObject(TokenAllowance, {
      grantedTo: users.testUser1.identityKey,
      ...currency.tokenInstanceKeyPlain(),
      allowanceType: AllowanceType.Lock,
      grantedBy: users.testUser2.identityKey,
      created: f.ctx.txUnixTime,
      uses: new BigNumber("3"),
      usesSpent: new BigNumber("1"),
      expires: 1,
      quantity: new BigNumber("100"),
      quantitySpent: new BigNumber("40")
    });

    const { ctx, contract, getWrites } = f.savedState(
      currencyClass,
      currencyInstance,
      expiredAllowance,
      currencyBalance
    );

    const dto: GrantAllowanceDto = await createValidSubmitDTO(GrantAllowanceDto, {
      tokenInstance: currencyInstanceQueryKey,
      quantities: [{ user: users.testUser1.identityKey, quantity: new BigNumber("50") }],
      allowanceType: AllowanceType.Lock,
      uses: new BigNumber("2"),
      expires: 0
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:GrantAllowance")
      .signed(users.testUser2.privateKey);

    // When
    const response = await contract.GrantAllowance(ctx, dto);

    // Then - the record exposes only the new grant on top of the spent counters (uses =
    // usesSpent + new uses, quantity = quantitySpent + new quantity), adopts the new expiry, and
    // keeps the spent counters so the next claim does not reuse an earlier claim's key. The
    // expired allowance's unspent remainder (60 quantity, 2 uses) is not restored.
    const merged = await createValidChainObject(TokenAllowance, {
      grantedTo: users.testUser1.identityKey,
      ...currency.tokenInstanceKeyPlain(),
      allowanceType: AllowanceType.Lock,
      grantedBy: users.testUser2.identityKey,
      created: ctx.txUnixTime,
      uses: new BigNumber("3"),
      usesSpent: new BigNumber("1"),
      expires: 0,
      quantity: new BigNumber("90"),
      quantitySpent: new BigNumber("40")
    });

    expect(response).toEqual(GalaChainResponse.Success([merged]));
    expect(getWrites()).toEqual(writesMap(merged));
  });

  it("merges without restoring the unspent quantity of a uses-exhausted allowance", async () => {
    // Given
    const currencyInstance = currency.tokenInstance();
    const currencyClass = currency.tokenClass();
    const currencyClassKey = currency.tokenClassKey();
    const currencyInstanceQueryKey = await createValidDTO(
      TokenInstanceQueryKey,
      currency.tokenInstanceKeyPlain()
    );

    const currencyBalance = new TokenBalance({ owner: users.testUser2.identityKey, ...currencyClassKey });
    currencyBalance.addQuantity(new BigNumber("1000"));

    const f = fixture(GalaChainTokenContract).registeredUsers(users.testUser2);

    // This allowance is exhausted because its single use is spent, even though only 2 of its 10
    // quantity were spent. It shares the new grant's created time so the grant lands on the same
    // composite key.
    const usesExhaustedAllowance = await createValidChainObject(TokenAllowance, {
      grantedTo: users.testUser1.identityKey,
      ...currency.tokenInstanceKeyPlain(),
      allowanceType: AllowanceType.Lock,
      grantedBy: users.testUser2.identityKey,
      created: f.ctx.txUnixTime,
      uses: new BigNumber("1"),
      usesSpent: new BigNumber("1"),
      expires: 0,
      quantity: new BigNumber("10"),
      quantitySpent: new BigNumber("2")
    });

    const { ctx, contract, getWrites } = f.savedState(
      currencyClass,
      currencyInstance,
      usesExhaustedAllowance,
      currencyBalance
    );

    const dto: GrantAllowanceDto = await createValidSubmitDTO(GrantAllowanceDto, {
      tokenInstance: currencyInstanceQueryKey,
      quantities: [{ user: users.testUser1.identityKey, quantity: new BigNumber("5") }],
      allowanceType: AllowanceType.Lock,
      uses: new BigNumber("1"),
      expires: 7000000000000
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:GrantAllowance")
      .signed(users.testUser2.privateKey);

    // When
    const response = await contract.GrantAllowance(ctx, dto);

    // Then - only the new grant is claimable (quantity - quantitySpent = 5), not the 8 left unspent
    // on the exhausted allowance. quantity = quantitySpent + new quantity, uses = usesSpent + new uses.
    const merged = await createValidChainObject(TokenAllowance, {
      grantedTo: users.testUser1.identityKey,
      ...currency.tokenInstanceKeyPlain(),
      allowanceType: AllowanceType.Lock,
      grantedBy: users.testUser2.identityKey,
      created: ctx.txUnixTime,
      uses: new BigNumber("2"),
      usesSpent: new BigNumber("1"),
      expires: 7000000000000,
      quantity: new BigNumber("7"),
      quantitySpent: new BigNumber("2")
    });

    expect(response).toEqual(GalaChainResponse.Success([merged]));
    expect(getWrites()).toEqual(writesMap(merged));
  });

  it("writes TokenMintAllowanceRequest chain objects for mint allowances", async () => {
    // Given
    const nftInstance = await createValidChainObject(TokenInstance, {
      ...nft.tokenInstance1(),
      owner: users.testUser2.identityKey
    });
    const nftClass = nft.tokenClass();
    const { collection, category, type, additionalKey } = nft.tokenInstance1KeyPlain();
    const instance = TokenInstance.FUNGIBLE_TOKEN_INSTANCE;
    const nftInstanceQueryKey = await createValidDTO(TokenInstanceQueryKey, {
      collection,
      category,
      type,
      additionalKey,
      instance
    });

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.admin)
      .savedState(nftClass, nftInstance);

    const requestedQuantity = new BigNumber("100");
    const dto: GrantAllowanceDto = await createValidSubmitDTO(GrantAllowanceDto, {
      tokenInstance: nftInstanceQueryKey,
      quantities: [{ user: users.testUser1.identityKey, quantity: requestedQuantity }],
      allowanceType: AllowanceType.Mint,
      uses: new BigNumber("1")
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:GrantAllowance")
      .signed(users.admin.privateKey);

    // When
    const response = await contract.GrantAllowance(ctx, dto);

    // Then
    const timeKey = inverseTime(ctx);
    const epoch = inverseEpoch(ctx);
    const allowance = nft.tokenAllowance((a) => ({
      ...a,
      grantedBy: users.admin.identityKey,
      created: ctx.txUnixTime,
      allowanceType: AllowanceType.Mint,
      instance: new BigNumber("0")
    }));
    const totalKnownMintAllowancesCount = new BigNumber("0");
    const mintAllowance = await createValidChainObject(TokenMintAllowance, {
      collection,
      category,
      type,
      additionalKey,
      grantedBy: allowance.grantedBy,
      grantedTo: allowance.grantedTo,
      created: ctx.txUnixTime,
      totalKnownMintAllowancesAtRequest: new BigNumber("0"),
      quantity: requestedQuantity,
      reqId: "-" // will be updated later
    });

    const mintAllowanceRequest = await createValidRangedChainObject(TokenMintAllowanceRequest, {
      id: "-", // will be updated later
      collection,
      category,
      type,
      additionalKey,
      timeKey,
      totalKnownMintAllowancesCount,
      grantedBy: allowance.grantedBy,
      grantedTo: allowance.grantedTo,
      created: ctx.txUnixTime,
      quantity: requestedQuantity,
      state: TokenMintStatus.Unknown,
      epoch: epoch,
      expires: 0,
      uses: new BigNumber("1")
    });

    mintAllowance.reqId = mintAllowanceRequest.requestId();
    mintAllowanceRequest.id = mintAllowanceRequest.requestId();

    expect(response).toEqual(GalaChainResponse.Success([allowance]));

    expect(getWrites()).toEqual(writesMap(allowance, mintAllowance, mintAllowanceRequest));
  });

  it("keeps mint allowance requests and grants distinct when a later call uses a changed known-supply baseline", async () => {
    // Given
    const nftClass = nft.tokenClass();
    const { ctx, getWrites } = fixture(GalaChainTokenContract).callingUser(users.admin).savedState(nftClass);

    const quantities = (quantity: BigNumber) => [{ user: users.testUser1.identityKey, quantity }];
    const uses = new BigNumber("1");
    const expires = 0;

    // When
    const firstRequests = await putMintAllowanceRequestsOnChain(
      ctx,
      { allowanceType: AllowanceType.Mint, quantities: quantities(new BigNumber("100")), uses, expires },
      nftClass,
      new BigNumber("0")
    );
    await putMintAllowancesOnChain(
      ctx,
      { mintAllowanceRequests: firstRequests },
      nftClass,
      new BigNumber("0")
    );

    // A later call observes a changed known-supply baseline for the same issuer/recipient
    // in the same time bucket, instead of the one the first call used.
    const secondRequests = await putMintAllowanceRequestsOnChain(
      ctx,
      { allowanceType: AllowanceType.Mint, quantities: quantities(new BigNumber("50")), uses, expires },
      nftClass,
      new BigNumber("100")
    );
    await putMintAllowancesOnChain(
      ctx,
      { mintAllowanceRequests: secondRequests },
      nftClass,
      new BigNumber("100")
    );

    // Then
    await ctx.stub.flushWrites();
    const grants = Object.entries(getWrites())
      .filter(([key]) => key.startsWith(`\u0000${TokenMintAllowance.INDEX_KEY}\u0000`))
      .map(([, value]) => ChainObject.deserialize(TokenMintAllowance, value));

    expect(grants).toHaveLength(2);
    expect(new Set(grants.map((g) => g.reqId)).size).toEqual(2);
    expect(grants.reduce((sum, g) => sum.plus(g.quantity), new BigNumber("0")).toString()).toEqual("150");
  });

  it("counts mint allowance grants from two issuers to one user in the same transaction", async () => {
    // Given
    const nftClass = nft.tokenClass((defaults) => ({
      ...defaults,
      authorities: [users.admin.identityKey, users.testUser2.identityKey]
    }));
    const { collection, category, type, additionalKey } = nft.tokenInstance1KeyPlain();
    const tokenInstance = await createValidDTO(TokenInstanceQueryKey, {
      collection,
      category,
      type,
      additionalKey,
      instance: TokenInstance.FUNGIBLE_TOKEN_INSTANCE
    });

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.admin, users.testUser2)
      .savedState(nftClass, nft.tokenInstance1());
    ctx.setContractName("GalaChainToken");
    ctx.bindOperationMethod("GalaChainToken:GrantAllowance");

    const grantDto = (issuer: typeof users.admin, quantity: BigNumber) =>
      createValidSubmitDTO(GrantAllowanceDto, {
        tokenInstance,
        quantities: [{ user: users.testUser1.identityKey, quantity }],
        allowanceType: AllowanceType.Mint,
        uses: new BigNumber("1")
      })
        .withOperation("asset-channel_basic-asset_GalaChainToken:GrantAllowance")
        .signed(issuer.privateKey);

    // When
    const first = await contract.GrantAllowance(ctx, await grantDto(users.admin, new BigNumber("100")));
    const second = await contract.GrantAllowance(ctx, await grantDto(users.testUser2, new BigNumber("50")));

    // Then
    expect(first).toEqual(GalaChainResponse.Success(expect.any(Array)));
    expect(second).toEqual(GalaChainResponse.Success(expect.any(Array)));

    const requests = Object.entries(getWrites())
      .filter(([key]) => key.startsWith(TokenMintAllowanceRequest.INDEX_KEY))
      .map(([, value]) => RangedChainObject.deserialize(TokenMintAllowanceRequest, value));
    expect(requests.map((r) => [r.grantedBy, r.quantity.toString()])).toEqual(
      expect.arrayContaining([
        [users.admin.identityKey, "100"],
        [users.testUser2.identityKey, "50"]
      ])
    );
    expect(requests).toHaveLength(2);

    const { ctx: nextCtx } = fixture(GalaChainTokenContract).savedRangeState(requests);
    expect(await fetchMintAllowanceSupply(nextCtx, nftClass, 0)).toEqual(new BigNumber("150"));
  });

  it("rejects a second mint allowance grant to the same user in the same transaction", async () => {
    // Given
    const nftClass = nft.tokenClass();
    const { collection, category, type, additionalKey } = nft.tokenInstance1KeyPlain();
    const tokenInstance = await createValidDTO(TokenInstanceQueryKey, {
      collection,
      category,
      type,
      additionalKey,
      instance: TokenInstance.FUNGIBLE_TOKEN_INSTANCE
    });

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.admin)
      .savedState(nftClass, nft.tokenInstance1());

    const grantDto = (quantity: BigNumber) =>
      createValidSubmitDTO(GrantAllowanceDto, {
        tokenInstance,
        quantities: [{ user: users.testUser1.identityKey, quantity }],
        allowanceType: AllowanceType.Mint,
        uses: new BigNumber("1")
      })
        .withOperation("asset-channel_basic-asset_GalaChainToken:GrantAllowance")
        .signed(users.admin.privateKey);

    // When
    const first = await contract.GrantAllowance(ctx, await grantDto(new BigNumber("100")));
    const second = await contract.GrantAllowance(ctx, await grantDto(new BigNumber("50")));

    // Then
    expect(first).toEqual(GalaChainResponse.Success(expect.any(Array)));
    expect(second).toEqual(expect.objectContaining({ Status: 0, ErrorKey: "DUPLICATE_ALLOWANCE" }));

    const allowances = Object.entries(getWrites())
      .filter(([key]) => key.startsWith(`\u0000${TokenAllowance.INDEX_KEY}\u0000`))
      .map(([, value]) => ChainObject.deserialize(TokenAllowance, value));

    expect(allowances.map((a) => a.quantity.toString())).toEqual(["100"]);
  });
});

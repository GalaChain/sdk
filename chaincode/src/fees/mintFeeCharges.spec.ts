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
  BatchMintTokenDto,
  BurnToMintConfiguration,
  FeeAccelerationRateType,
  FeeCodeDefinition,
  FeeExemption,
  FeeGateCodes,
  FeePendingBalance,
  FeeThresholdUses,
  GalaChainResponse,
  MintTokenDto,
  PaymentRequiredError,
  PostMintLockConfiguration,
  TokenBurn,
  TokenClass,
  TokenClassKey,
  TokenInstanceKey,
  TokenMintConfiguration,
  ValidationFailedError,
  createValidChainObject
} from "@gala-chain/api";
import { fixture, users } from "@gala-chain/test";
import BigNumber from "bignumber.js";
import { plainToInstance } from "class-transformer";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { currency, nft } from "../testdata/index";
import { GalaChainContext } from "../types";
import { mintTokenExitGate } from "./exitGateImplementations";
import { percentageOfQuantity } from "./extendedFeeGateProcessing";
import { batchMintTokenFeeGate, mintPreProcessing } from "./feeGateImplementations";

const tokenClass = {
  collection: "GALA",
  category: "Unit",
  type: "none",
  additionalKey: "none"
} as TokenClassKey;

describe("percentageOfQuantity", () => {
  it("charges one unit when a positive percentage rounds to zero", () => {
    const amount = percentageOfQuantity(new BigNumber("1"), 0.25, 0);

    expect(amount.isEqualTo(1)).toBe(true);
  });

  it("keeps a zero percentage at zero", () => {
    const amount = percentageOfQuantity(new BigNumber("4"), 0, 0);

    expect(amount.isEqualTo(0)).toBe(true);
  });
});

describe("batchMintTokenFeeGate", () => {
  it("charges the base fee once per mint", async () => {
    const definition = await createValidChainObject(FeeCodeDefinition, {
      feeCode: FeeGateCodes.BatchMintToken,
      feeThresholdUses: new BigNumber("0"),
      feeThresholdTimePeriod: 0,
      baseQuantity: new BigNumber("5"),
      maxQuantity: new BigNumber("1000"),
      feeAccelerationRateType: FeeAccelerationRateType.Additive,
      feeAccelerationRate: new BigNumber("0"),
      isCrossChannel: true
    });
    const balance = await createValidChainObject(FeePendingBalance, {
      owner: users.testUser1.identityKey,
      quantity: new BigNumber("100")
    });
    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(definition, balance);

    const dto = {
      mintDtos: [
        { tokenClass, quantity: new BigNumber("1") },
        { tokenClass, quantity: new BigNumber("1") }
      ]
    } as BatchMintTokenDto;

    await batchMintTokenFeeGate(ctx, dto);
    await ctx.stub.flushWrites();

    const usageJson = Object.entries(getWrites()).find(([key]) =>
      key.includes(FeeThresholdUses.INDEX_KEY)
    )?.[1];
    const usage = JSON.parse(usageJson ?? "{}") as {
      cumulativeUses?: string;
      cumulativeFeeQuantity?: string;
    };
    expect(usage.cumulativeUses).toBe("2");
    expect(usage.cumulativeFeeQuantity).toBe("10");
  });

  it("rejects a batch mint fee total that exceeds the caller's maximum acceptable fee", async () => {
    // Given a per-mint fee of 5, under a maxAcceptableFee of 7, but a batch of two mints
    // summing to 10
    const definition = await createValidChainObject(FeeCodeDefinition, {
      feeCode: FeeGateCodes.BatchMintToken,
      feeThresholdUses: new BigNumber("0"),
      feeThresholdTimePeriod: 0,
      baseQuantity: new BigNumber("5"),
      maxQuantity: new BigNumber("1000"),
      feeAccelerationRateType: FeeAccelerationRateType.Additive,
      feeAccelerationRate: new BigNumber("0"),
      isCrossChannel: true
    });
    const balance = await createValidChainObject(FeePendingBalance, {
      owner: users.testUser1.identityKey,
      quantity: new BigNumber("100")
    });
    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(definition, balance);

    const dto = {
      mintDtos: [
        { tokenClass, quantity: new BigNumber("1") },
        { tokenClass, quantity: new BigNumber("1") }
      ],
      maxAcceptableFee: new BigNumber("7")
    } as BatchMintTokenDto;

    // When
    const runGate = batchMintTokenFeeGate(ctx, dto);

    // Then the gate rejects before any balance is debited
    await expect(runGate).rejects.toThrow(ValidationFailedError);
    expect(getWrites()).toEqual({});
  });
});

describe("mintTokenExitGate", () => {
  it("skips the post-mint burn for a user exempt from the mint fee", async () => {
    const configuration = await createValidChainObject(TokenMintConfiguration, {
      ...tokenClass,
      postMintBurn: plainToInstance(BurnToMintConfiguration, { burnPercentage: 0.25 })
    });
    const exemption = await createValidChainObject(FeeExemption, {
      user: users.testUser1.identityKey,
      limitedTo: [FeeGateCodes.MintToken]
    });
    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(configuration, exemption);

    await mintTokenExitGate(
      ctx,
      { tokenClass, quantity: new BigNumber("4") } as MintTokenDto,
      GalaChainResponse.Success([{} as TokenInstanceKey])
    );

    expect(getWrites()).toEqual({});
  });

  it("writes no TokenBurn when the computed post-mint burn quantity is zero", async () => {
    // Given
    const configuration = await createValidChainObject(TokenMintConfiguration, {
      ...currency.tokenClassKey(),
      postMintBurn: plainToInstance(BurnToMintConfiguration, { burnPercentage: 0 })
    });
    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(currency.tokenClass(), currency.tokenInstance(), currency.tokenBalance(), configuration);

    // When
    await mintTokenExitGate(
      ctx,
      {
        tokenClass: currency.tokenClassKey(),
        quantity: new BigNumber("4"),
        owner: users.testUser1.identityKey
      } as MintTokenDto,
      GalaChainResponse.Success([{} as TokenInstanceKey])
    );
    await ctx.stub.flushWrites();

    // Then
    const writes = Object.keys(getWrites());
    expect(writes.some((key) => key.includes(TokenBurn.INDEX_KEY))).toBe(false);
  });

  it("rejects the post-mint burn when minting to another recipient without burn authority", async () => {
    // Given
    const configuration = await createValidChainObject(TokenMintConfiguration, {
      ...currency.tokenClassKey(),
      postMintBurn: plainToInstance(BurnToMintConfiguration, { burnPercentage: 0.25 })
    });
    const { ctx } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser2)
      .savedState(currency.tokenClass(), currency.tokenInstance(), currency.tokenBalance(), configuration);

    // When
    const result = mintTokenExitGate(
      ctx,
      {
        tokenClass: currency.tokenClassKey(),
        quantity: new BigNumber("4"),
        owner: users.testUser1.identityKey
      } as MintTokenDto,
      GalaChainResponse.Success([{} as TokenInstanceKey])
    );

    // Then
    await expect(result).rejects.toThrow(PaymentRequiredError);
  });

  it("burns the recipient balance when the recipient granted burn authority", async () => {
    // Given
    const configuration = await createValidChainObject(TokenMintConfiguration, {
      ...currency.tokenClassKey(),
      postMintBurn: plainToInstance(BurnToMintConfiguration, { burnPercentage: 0.25 })
    });
    const burnAllowance = currency.tokenBurnAllowance();
    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser2)
      .savedState(
        currency.tokenClass(),
        currency.tokenInstance(),
        currency.tokenBalance(),
        burnAllowance,
        configuration
      );

    // When
    await mintTokenExitGate(
      ctx,
      {
        tokenClass: currency.tokenClassKey(),
        quantity: new BigNumber("4"),
        owner: users.testUser1.identityKey
      } as MintTokenDto,
      GalaChainResponse.Success([{} as TokenInstanceKey])
    );
    await ctx.stub.flushWrites();

    // Then
    expect(getWrites()).not.toEqual({});
  });

  it("keeps the combined post-mint burn and lock within the minted quantity", async () => {
    // Given
    const configuration = await createValidChainObject(TokenMintConfiguration, {
      ...currency.tokenClassKey(),
      postMintBurn: plainToInstance(BurnToMintConfiguration, { burnPercentage: 0.25 }),
      postMintLock: plainToInstance(PostMintLockConfiguration, {
        lockName: "postmint",
        lockAuthority: users.testUser1.identityKey,
        expirationModifier: 0,
        lockPercentage: 0.25
      })
    });
    // Zero-decimal token: a positive sub-unit share rounds up to one whole unit.
    const tokenClassEntry = await createValidChainObject(TokenClass, {
      ...currency.tokenClassPlain(),
      decimals: 0
    });
    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(tokenClassEntry, currency.tokenInstance(), currency.tokenBalance(), configuration);

    // When
    await mintTokenExitGate(
      ctx,
      {
        tokenClass: currency.tokenClassKey(),
        quantity: new BigNumber("1"),
        owner: users.testUser1.identityKey
      } as MintTokenDto,
      GalaChainResponse.Success([{} as TokenInstanceKey])
    );
    await ctx.stub.flushWrites();

    // Then
    // The one-unit burn consumes the whole minted quantity, so no units
    // remain to lock and the pre-existing balance is not encumbered.
    const writes = Object.values(getWrites()).map((value) => Buffer.from(value).toString());
    expect(writes.some((write) => write.includes("postmint"))).toBe(false);
  });

  it("stores the post-mint lock authority as its registered alias", async () => {
    // Given
    const configuration = await createValidChainObject(TokenMintConfiguration, {
      ...currency.tokenClassKey(),
      postMintLock: plainToInstance(PostMintLockConfiguration, {
        lockName: "postmint",
        lockAuthority: `eth|${users.testUser2.ethAddress}`,
        expirationModifier: 0,
        lockPercentage: 1
      })
    });
    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .registeredUsers(users.testUser2)
      .savedState(currency.tokenClass(), currency.tokenInstance(), currency.tokenBalance(), configuration);

    // When
    await mintTokenExitGate(
      ctx,
      {
        tokenClass: currency.tokenClassKey(),
        quantity: new BigNumber("100"),
        owner: users.testUser1.identityKey
      } as MintTokenDto,
      GalaChainResponse.Success([{} as TokenInstanceKey])
    );
    await ctx.stub.flushWrites();

    // Then
    // The configured eth| authority resolves to the holder's client alias, so
    // the stored hold matches the alias they authenticate as when releasing it.
    const balanceWrite = Object.values(getWrites())
      .map((value) => Buffer.from(value).toString())
      .find((write) => write.includes("postmint"));
    const persisted = JSON.parse(balanceWrite ?? "{}") as {
      lockedHolds?: Array<{ lockAuthority?: string }>;
    };
    expect(persisted.lockedHolds?.[0]?.lockAuthority).toBe(users.testUser2.identityKey);
  });

  it("burns the caller's own balance on a self mint without a burn allowance", async () => {
    // Given
    const configuration = await createValidChainObject(TokenMintConfiguration, {
      ...currency.tokenClassKey(),
      postMintBurn: plainToInstance(BurnToMintConfiguration, { burnPercentage: 0.25 })
    });
    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(currency.tokenClass(), currency.tokenInstance(), currency.tokenBalance(), configuration);

    // When
    await mintTokenExitGate(
      ctx,
      {
        tokenClass: currency.tokenClassKey(),
        quantity: new BigNumber("4"),
        owner: users.testUser1.identityKey
      } as MintTokenDto,
      GalaChainResponse.Success([{} as TokenInstanceKey])
    );
    await ctx.stub.flushWrites();

    // Then
    expect(getWrites()).not.toEqual({});
  });

  it("fails an NFT mint when the configuration defines a post-mint burn", async () => {
    // Given
    const configuration = await createValidChainObject(TokenMintConfiguration, {
      ...nft.tokenClassKey(),
      postMintBurn: plainToInstance(BurnToMintConfiguration, { burnPercentage: 0.25 })
    });
    const { ctx } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(nft.tokenClass(), configuration);

    // When
    const result = mintTokenExitGate(
      ctx,
      {
        tokenClass: nft.tokenClassKey(),
        quantity: new BigNumber("1"),
        owner: users.testUser1.identityKey
      } as MintTokenDto,
      GalaChainResponse.Success([nft.tokenInstance1Key()])
    );

    // Then
    await expect(result).rejects.toThrow(ValidationFailedError);
  });

  it("fails an NFT mint when the configuration defines a post-mint lock", async () => {
    // Given
    const configuration = await createValidChainObject(TokenMintConfiguration, {
      ...nft.tokenClassKey(),
      postMintLock: plainToInstance(PostMintLockConfiguration, {
        lockName: "postmint",
        lockAuthority: users.testUser1.identityKey,
        expirationModifier: 0,
        lockPercentage: 1
      })
    });
    const { ctx } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(nft.tokenClass(), configuration);

    // When
    const result = mintTokenExitGate(
      ctx,
      {
        tokenClass: nft.tokenClassKey(),
        quantity: new BigNumber("1"),
        owner: users.testUser1.identityKey
      } as MintTokenDto,
      GalaChainResponse.Success([nft.tokenInstance1Key()])
    );

    // Then
    await expect(result).rejects.toThrow(ValidationFailedError);
  });

  it("fails an NFT mint when the configuration defines a pre-mint burn", async () => {
    // Given
    const configuration = await createValidChainObject(TokenMintConfiguration, {
      ...nft.tokenClassKey(),
      preMintBurn: plainToInstance(BurnToMintConfiguration, { burnPercentage: 0.25 })
    });
    const { ctx } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(nft.tokenClass(), configuration);

    // When
    const result = mintPreProcessing(ctx, {
      tokenClass: nft.tokenClassKey(),
      owner: users.testUser1.identityKey,
      quantity: new BigNumber("1"),
      feeCode: FeeGateCodes.MintToken
    });

    // Then
    await expect(result).rejects.toThrow(ValidationFailedError);
  });

  it("mints an NFT normally when the configuration defines no hooks", async () => {
    // Given
    const configuration = await createValidChainObject(TokenMintConfiguration, {
      ...nft.tokenClassKey()
    });
    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(nft.tokenClass(), configuration);

    // When
    await mintTokenExitGate(
      ctx,
      {
        tokenClass: nft.tokenClassKey(),
        quantity: new BigNumber("1"),
        owner: users.testUser1.identityKey
      } as MintTokenDto,
      GalaChainResponse.Success([nft.tokenInstance1Key()])
    );
    await ctx.stub.flushWrites();

    // Then
    expect(getWrites()).toEqual({});
  });
});

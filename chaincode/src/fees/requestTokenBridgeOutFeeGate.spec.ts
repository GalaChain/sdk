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
  ChainId,
  ExpiredError,
  ExternalToken,
  FeeAccelerationRateType,
  FeeChannelPaymentReceipt,
  FeeCodeDefinition,
  FeeExemption,
  FeeGateCodes,
  FeeProperties,
  OracleBridgeFeeAssertion,
  OracleBridgeFeeAssertionDto,
  OracleDefinition,
  OraclePriceAssertionDto,
  OraclePriceCrossRateAssertionDto,
  UnauthorizedError,
  ValidationFailedError,
  asValidUserRef,
  createValidChainObject,
  createValidSubmitDTO
} from "@gala-chain/api";
import { fixture, users } from "@gala-chain/test";
import BigNumber from "bignumber.js";
import { plainToInstance } from "class-transformer";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { KnownOracles } from "../oracle";
import { currency } from "../testdata";
import { GalaChainContext } from "../types";
import { requestTokenBridgeOutFeeGate } from "./feeGateImplementations";

describe("requestTokenBridgeOutFeeGate", () => {
  const oracle = users.testUser1;
  const otherOracle = users.testUser2;

  function setup(authorities: string[]) {
    const oracleDefinition = new OracleDefinition();
    oracleDefinition.name = KnownOracles.Bridge;
    oracleDefinition.authorities = authorities;

    return fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(oracle)
      .registeredUsers(oracle, otherOracle, users.attacker)
      .savedState(oracleDefinition);
  }

  async function feeAssertion(
    signingIdentity: string,
    signerKey: string,
    timestamp: number,
    dtoExpiresAt?: number
  ) {
    return createValidSubmitDTO(OracleBridgeFeeAssertionDto, {
      galaDecimals: 8,
      bridgeToken: currency.tokenClassKey(),
      bridgeTokenIsNonFungible: false,
      estimatedTxFeeUnitsTotal: new BigNumber("0"),
      estimatedPricePerTxFeeUnit: new BigNumber("0"),
      estimatedTotalTxFeeInExternalToken: new BigNumber("0"),
      estimatedTotalTxFeeInGala: new BigNumber("0"),
      destinationChainId: ChainId.Ethereum,
      timestamp,
      signingIdentity,
      dtoExpiresAt
    }).signed(signerKey);
  }

  function storedFeeAssertions(writes: Record<string, string>): OracleBridgeFeeAssertion[] {
    return Object.entries(writes)
      .filter(([key]) => key.includes(OracleBridgeFeeAssertion.INDEX_KEY))
      .map(([, value]) => JSON.parse(value));
  }

  async function run(
    authorities: string[],
    signingIdentity: string,
    signerKey: string,
    timestamp?: number,
    dtoExpiresAt?: number
  ) {
    const { ctx, getWrites } = setup(authorities);
    const assertion = await feeAssertion(
      signingIdentity,
      signerKey,
      timestamp ?? ctx.txUnixTime,
      dtoExpiresAt
    );
    const runGate = requestTokenBridgeOutFeeGate(ctx, {
      destinationChainId: ChainId.Ethereum,
      tokenInstance: currency.tokenInstanceKey(),
      quantity: new BigNumber("1"),
      destinationChainTxFee: assertion
    });
    return { ctx, getWrites, runGate };
  }

  it("accepts an assertion signed by a listed authority and saves that alias", async () => {
    const { ctx, getWrites, runGate } = await run(
      [oracle.identityKey],
      oracle.identityKey,
      oracle.privateKey
    );

    await runGate;
    await ctx.stub.flushWrites();

    expect(storedFeeAssertions(getWrites())).toEqual([
      expect.objectContaining({ oracle: KnownOracles.Bridge, signingIdentity: oracle.identityKey })
    ]);
  });

  it("accepts an authority listed by eth address and still saves the alias", async () => {
    const { ctx, getWrites, runGate } = await run([oracle.ethAddress], oracle.identityKey, oracle.privateKey);

    await runGate;
    await ctx.stub.flushWrites();

    expect(storedFeeAssertions(getWrites())).toEqual([
      expect.objectContaining({ signingIdentity: oracle.identityKey })
    ]);
  });

  it("rejects a registered user who claims another authority", async () => {
    const { getWrites, runGate } = await run(
      [oracle.identityKey],
      oracle.identityKey,
      users.attacker.privateKey
    );

    await expect(runGate).rejects.toThrow(UnauthorizedError);
    expect(getWrites()).toEqual({});
  });

  it("rejects an unregistered key that claims an authority", async () => {
    const throwaway = users.random();
    const { getWrites, runGate } = await run([oracle.identityKey], oracle.identityKey, throwaway.privateKey);

    await expect(runGate).rejects.toThrow(UnauthorizedError);
    expect(getWrites()).toEqual({});
  });

  it("rejects an authority that claims a different authority", async () => {
    const { getWrites, runGate } = await run(
      [oracle.identityKey, otherOracle.identityKey],
      otherOracle.identityKey,
      oracle.privateKey
    );

    await expect(runGate).rejects.toThrow(UnauthorizedError);
    expect(getWrites()).toEqual({});
  });

  it("rejects an expired assertion from a listed authority", async () => {
    const { getWrites, runGate } = await run([oracle.identityKey], oracle.identityKey, oracle.privateKey, 0);

    await expect(runGate).rejects.toThrow(ValidationFailedError);
    expect(getWrites()).toEqual({});
  });

  it("rejects an assertion dated too far in the future", async () => {
    // Given an assertion timestamped well beyond the allowed clock-skew window
    const { ctx, getWrites } = setup([oracle.identityKey]);
    const assertion = await feeAssertion(
      oracle.identityKey,
      oracle.privateKey,
      ctx.txUnixTime + 60 * 60 * 1000
    );

    // When
    const runGate = requestTokenBridgeOutFeeGate(ctx, {
      destinationChainId: ChainId.Ethereum,
      tokenInstance: currency.tokenInstanceKey(),
      quantity: new BigNumber("1"),
      destinationChainTxFee: assertion
    });

    // Then
    await expect(runGate).rejects.toThrow(ValidationFailedError);
    expect(getWrites()).toEqual({});
  });

  it("accepts an assertion dated slightly ahead within the skew allowance", async () => {
    // Given an assertion a few seconds ahead of transaction time
    const { ctx, getWrites } = setup([oracle.identityKey]);
    const assertion = await feeAssertion(oracle.identityKey, oracle.privateKey, ctx.txUnixTime + 5 * 1000);

    // When
    await requestTokenBridgeOutFeeGate(ctx, {
      destinationChainId: ChainId.Ethereum,
      tokenInstance: currency.tokenInstanceKey(),
      quantity: new BigNumber("1"),
      destinationChainTxFee: assertion
    });
    await ctx.stub.flushWrites();

    // Then the assertion is saved
    expect(storedFeeAssertions(getWrites())).toEqual([
      expect.objectContaining({ signingIdentity: oracle.identityKey })
    ]);
  });

  it("does not meter or charge an exempt caller when the oracle is defined", async () => {
    // Given a defined bridge oracle and an exemption for the calling user
    const oracleDefinition = new OracleDefinition();
    oracleDefinition.name = KnownOracles.Bridge;
    oracleDefinition.authorities = [oracle.identityKey];
    const exemption = await createValidChainObject(FeeExemption, { user: oracle.identityKey });

    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(oracle)
      .registeredUsers(oracle)
      .savedState(oracleDefinition, exemption);

    const assertion = await feeAssertion(oracle.identityKey, oracle.privateKey, ctx.txUnixTime);

    // When
    await requestTokenBridgeOutFeeGate(ctx, {
      destinationChainId: ChainId.Ethereum,
      tokenInstance: currency.tokenInstanceKey(),
      quantity: new BigNumber("1"),
      destinationChainTxFee: assertion
    });
    await ctx.stub.flushWrites();

    // Then no usage, payment, or assertion record is written
    expect(getWrites()).toEqual({});
  });

  it("charges the minimum base unit for a positive sub-unit gas fee", async () => {
    // Given a bridge oracle, a fee currency, a funded caller, and a gas fee quote
    // whose GALA amount is positive but smaller than half a base unit
    const oracleDefinition = new OracleDefinition();
    oracleDefinition.name = KnownOracles.Bridge;
    oracleDefinition.authorities = [oracle.identityKey];

    const feeProperties = await createValidChainObject(FeeProperties, {
      id: "galachain",
      ...currency.tokenClassKey(),
      instance: new BigNumber("0")
    });

    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(oracle)
      .registeredUsers(oracle)
      .savedState(
        oracleDefinition,
        feeProperties,
        currency.tokenClass(),
        currency.tokenInstance(),
        currency.tokenBalance()
      );

    const assertion = await createValidSubmitDTO(OracleBridgeFeeAssertionDto, {
      galaDecimals: 8,
      bridgeToken: currency.tokenClassKey(),
      bridgeTokenIsNonFungible: false,
      estimatedTxFeeUnitsTotal: new BigNumber("0"),
      estimatedPricePerTxFeeUnit: new BigNumber("0"),
      estimatedTotalTxFeeInExternalToken: new BigNumber("0"),
      estimatedTotalTxFeeInGala: new BigNumber("0.000000001"),
      destinationChainId: ChainId.Ethereum,
      timestamp: ctx.txUnixTime,
      signingIdentity: oracle.identityKey
    }).signed(oracle.privateKey);

    // When
    await requestTokenBridgeOutFeeGate(ctx, {
      destinationChainId: ChainId.Ethereum,
      tokenInstance: currency.tokenInstanceKey(),
      quantity: new BigNumber("1"),
      destinationChainTxFee: assertion
    });
    await ctx.stub.flushWrites();

    // Then the positive charge is not discarded; it is rounded up to one base unit
    const receipts = Object.entries(getWrites())
      .filter(([key]) => key.includes(FeeChannelPaymentReceipt.INDEX_KEY))
      .map(([, value]) => JSON.parse(value));

    expect(receipts).toEqual([expect.objectContaining({ quantity: "0.00000001" })]);
  });

  it("rejects a bridge fee that exceeds the caller's maximum acceptable fee", async () => {
    // Given a bridge oracle, a funded caller, and a positive gas fee quote
    const oracleDefinition = new OracleDefinition();
    oracleDefinition.name = KnownOracles.Bridge;
    oracleDefinition.authorities = [oracle.identityKey];

    const feeProperties = await createValidChainObject(FeeProperties, {
      id: "galachain",
      ...currency.tokenClassKey(),
      instance: new BigNumber("0")
    });

    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(oracle)
      .registeredUsers(oracle)
      .savedState(
        oracleDefinition,
        feeProperties,
        currency.tokenClass(),
        currency.tokenInstance(),
        currency.tokenBalance()
      );

    const assertion = await createValidSubmitDTO(OracleBridgeFeeAssertionDto, {
      galaDecimals: 8,
      bridgeToken: currency.tokenClassKey(),
      bridgeTokenIsNonFungible: false,
      estimatedTxFeeUnitsTotal: new BigNumber("0"),
      estimatedPricePerTxFeeUnit: new BigNumber("0"),
      estimatedTotalTxFeeInExternalToken: new BigNumber("0"),
      estimatedTotalTxFeeInGala: new BigNumber("0.000000001"),
      destinationChainId: ChainId.Ethereum,
      timestamp: ctx.txUnixTime,
      signingIdentity: oracle.identityKey
    }).signed(oracle.privateKey);

    // When the caller caps the acceptable fee below the calculated gas fee
    const runGate = requestTokenBridgeOutFeeGate(ctx, {
      destinationChainId: ChainId.Ethereum,
      tokenInstance: currency.tokenInstanceKey(),
      quantity: new BigNumber("1"),
      destinationChainTxFee: assertion,
      maxAcceptableFee: new BigNumber("0")
    });

    // Then the gate rejects before any balance is debited or record written
    await expect(runGate).rejects.toThrow(ValidationFailedError);
    expect(getWrites()).toEqual({});
  });

  it("caps the multiplied gas fee at the Custom definition's maximum", async () => {
    // Given a bridge oracle, a funded caller, and a Custom bridge fee tier whose
    // multiplier would raise the gas fee above the tier's configured maximum
    const oracleDefinition = new OracleDefinition();
    oracleDefinition.name = KnownOracles.Bridge;
    oracleDefinition.authorities = [oracle.identityKey];

    const feeProperties = await createValidChainObject(FeeProperties, {
      id: "galachain",
      ...currency.tokenClassKey(),
      instance: new BigNumber("0")
    });

    const customBridgeFee = await createValidChainObject(FeeCodeDefinition, {
      feeCode: FeeGateCodes.BridgeTokenOut,
      feeThresholdUses: new BigNumber("0"),
      feeThresholdTimePeriod: 0,
      baseQuantity: new BigNumber("0"),
      maxQuantity: new BigNumber("5"),
      feeAccelerationRateType: FeeAccelerationRateType.Custom,
      feeAccelerationRate: new BigNumber("1000")
    });

    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(oracle)
      .registeredUsers(oracle)
      .savedState(
        oracleDefinition,
        feeProperties,
        customBridgeFee,
        currency.tokenClass(),
        currency.tokenInstance(),
        currency.tokenBalance()
      );

    const assertion = await createValidSubmitDTO(OracleBridgeFeeAssertionDto, {
      galaDecimals: 8,
      bridgeToken: currency.tokenClassKey(),
      bridgeTokenIsNonFungible: false,
      estimatedTxFeeUnitsTotal: new BigNumber("0"),
      estimatedPricePerTxFeeUnit: new BigNumber("0"),
      estimatedTotalTxFeeInExternalToken: new BigNumber("0"),
      estimatedTotalTxFeeInGala: new BigNumber("1"),
      destinationChainId: ChainId.Ethereum,
      timestamp: ctx.txUnixTime,
      signingIdentity: oracle.identityKey
    }).signed(oracle.privateKey);

    // When the multiplier (1000) would otherwise charge 1000 GALA for the gas fee
    await requestTokenBridgeOutFeeGate(ctx, {
      destinationChainId: ChainId.Ethereum,
      tokenInstance: currency.tokenInstanceKey(),
      quantity: new BigNumber("1"),
      destinationChainTxFee: assertion
    });
    await ctx.stub.flushWrites();

    // Then the charge is capped at the definition's maximum of 5
    const receipts = Object.entries(getWrites())
      .filter(([key]) => key.includes(FeeChannelPaymentReceipt.INDEX_KEY))
      .map(([, value]) => JSON.parse(value));

    expect(receipts).toEqual([expect.objectContaining({ quantity: "5" })]);
  });

  it("rejects an unsigned assertion that claims a service identity authority", async () => {
    // Given a service alias listed as an authority and an unsigned assertion that
    // claims it through the origin-chaincode (service) identity rather than a signature
    const serviceAlias = "service|basic-asset";
    const { ctx, getWrites } = setup([serviceAlias]);

    const assertion = await createValidSubmitDTO(OracleBridgeFeeAssertionDto, {
      galaDecimals: 8,
      bridgeToken: currency.tokenClassKey(),
      bridgeTokenIsNonFungible: false,
      estimatedTxFeeUnitsTotal: new BigNumber("0"),
      estimatedPricePerTxFeeUnit: new BigNumber("0"),
      estimatedTotalTxFeeInExternalToken: new BigNumber("0"),
      estimatedTotalTxFeeInGala: new BigNumber("0"),
      destinationChainId: ChainId.Ethereum,
      timestamp: ctx.txUnixTime,
      signingIdentity: serviceAlias
    });
    assertion.signerAddress = asValidUserRef(serviceAlias);

    // When
    const runGate = requestTokenBridgeOutFeeGate(ctx, {
      destinationChainId: ChainId.Ethereum,
      tokenInstance: currency.tokenInstanceKey(),
      quantity: new BigNumber("1"),
      destinationChainTxFee: assertion
    });

    // Then the unsigned assertion is rejected and nothing is written
    await expect(runGate).rejects.toThrow(UnauthorizedError);
    expect(getWrites()).toEqual({});
  });

  it("rejects an assertion past its signed expiration deadline", async () => {
    // Given a fresh assertion whose signed dtoExpiresAt deadline has already passed
    const { getWrites, runGate } = await run(
      [oracle.identityKey],
      oracle.identityKey,
      oracle.privateKey,
      undefined,
      1
    );

    // When & Then
    await expect(runGate).rejects.toThrow(ExpiredError);
    expect(getWrites()).toEqual({});
  });

  it("rejects an exchange rate that does not price the fee currency", async () => {
    // Given a bridge oracle, a configured fee currency, and a quote whose embedded
    // exchange rate prices an unrelated pair rather than the fee currency
    const oracleDefinition = new OracleDefinition();
    oracleDefinition.name = KnownOracles.Bridge;
    oracleDefinition.authorities = [oracle.identityKey];

    const feeProperties = await createValidChainObject(FeeProperties, {
      id: "galachain",
      ...currency.tokenClassKey(),
      instance: new BigNumber("0")
    });

    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(oracle)
      .registeredUsers(oracle)
      .savedState(oracleDefinition, feeProperties);

    const galaExchangeRate = await createValidSubmitDTO(OraclePriceAssertionDto, {
      oracle: KnownOracles.Bridge,
      identity: oracle.identityKey,
      externalBaseToken: { name: "Bitcoin", symbol: "BTC" } as ExternalToken,
      externalQuoteToken: { name: "Ethereum", symbol: "ETH" } as ExternalToken,
      exchangeRate: new BigNumber("20"),
      timestamp: ctx.txUnixTime
    });

    const assertion = await createValidSubmitDTO(OracleBridgeFeeAssertionDto, {
      galaExchangeRate,
      galaDecimals: 8,
      bridgeToken: currency.tokenClassKey(),
      bridgeTokenIsNonFungible: false,
      estimatedTxFeeUnitsTotal: new BigNumber("0"),
      estimatedPricePerTxFeeUnit: new BigNumber("0"),
      estimatedTotalTxFeeInExternalToken: new BigNumber("0"),
      estimatedTotalTxFeeInGala: new BigNumber("0"),
      destinationChainId: ChainId.Ethereum,
      timestamp: ctx.txUnixTime,
      signingIdentity: oracle.identityKey
    }).signed(oracle.privateKey);

    // When
    const runGate = requestTokenBridgeOutFeeGate(ctx, {
      destinationChainId: ChainId.Ethereum,
      tokenInstance: currency.tokenInstanceKey(),
      quantity: new BigNumber("1"),
      destinationChainTxFee: assertion
    });

    // Then the quote is rejected before any record is written
    await expect(runGate).rejects.toThrow(ValidationFailedError);
    expect(getWrites()).toEqual({});
  });

  it("rejects a cross-rate that uses the fee currency only as its intermediary", async () => {
    // Given a configured fee currency used only as the cross-rate token between two
    // unrelated external tokens
    const oracleDefinition = new OracleDefinition();
    oracleDefinition.name = KnownOracles.Bridge;
    oracleDefinition.authorities = [oracle.identityKey];

    const feeProperties = await createValidChainObject(FeeProperties, {
      id: "galachain",
      ...currency.tokenClassKey(),
      instance: new BigNumber("0")
    });

    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(oracle)
      .registeredUsers(oracle)
      .savedState(oracleDefinition, feeProperties);

    const priceIn = (symbol: string, rate: string) =>
      plainToInstance(OraclePriceAssertionDto, {
        oracle: KnownOracles.Bridge,
        identity: oracle.identityKey,
        externalBaseToken: { name: symbol, symbol },
        quoteToken: currency.tokenInstanceKey(),
        exchangeRate: new BigNumber(rate),
        timestamp: ctx.txUnixTime
      });
    const crossRate = plainToInstance(OraclePriceCrossRateAssertionDto, {
      oracle: KnownOracles.Bridge,
      identity: oracle.identityKey,
      baseTokenCrossRate: priceIn("BTC", "20"),
      quoteTokenCrossRate: priceIn("ETH", "10"),
      crossRateToken: currency.tokenInstanceKey(),
      timestamp: ctx.txUnixTime
    });
    crossRate.crossRate = crossRate.calculateCrossRate();
    await crossRate.validateOrReject();

    const assertion = await createValidSubmitDTO(OracleBridgeFeeAssertionDto, {
      galaExchangeCrossRate: crossRate,
      galaDecimals: 8,
      bridgeToken: currency.tokenClassKey(),
      bridgeTokenIsNonFungible: false,
      estimatedTxFeeUnitsTotal: new BigNumber("0"),
      estimatedPricePerTxFeeUnit: new BigNumber("0"),
      estimatedTotalTxFeeInExternalToken: new BigNumber("0"),
      estimatedTotalTxFeeInGala: new BigNumber("0"),
      destinationChainId: ChainId.Ethereum,
      timestamp: ctx.txUnixTime,
      signingIdentity: oracle.identityKey
    }).signed(oracle.privateKey);

    // When
    const runGate = requestTokenBridgeOutFeeGate(ctx, {
      destinationChainId: ChainId.Ethereum,
      tokenInstance: currency.tokenInstanceKey(),
      quantity: new BigNumber("1"),
      destinationChainTxFee: assertion
    });

    // Then
    await expect(runGate).rejects.toThrow("does not reference the fee currency");
    expect(getWrites()).toEqual({});
  });

  it("accepts an exchange rate that prices the fee currency", async () => {
    // Given a bridge oracle, a configured fee currency, and a quote whose embedded
    // exchange rate prices the fee currency against an external token
    const oracleDefinition = new OracleDefinition();
    oracleDefinition.name = KnownOracles.Bridge;
    oracleDefinition.authorities = [oracle.identityKey];

    const feeProperties = await createValidChainObject(FeeProperties, {
      id: "galachain",
      ...currency.tokenClassKey(),
      instance: new BigNumber("0")
    });

    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(oracle)
      .registeredUsers(oracle)
      .savedState(oracleDefinition, feeProperties);

    const galaExchangeRate = await createValidSubmitDTO(OraclePriceAssertionDto, {
      oracle: KnownOracles.Bridge,
      identity: oracle.identityKey,
      baseToken: currency.tokenInstanceKey(),
      externalQuoteToken: { name: "Ethereum", symbol: "ETH" } as ExternalToken,
      exchangeRate: new BigNumber("20"),
      timestamp: ctx.txUnixTime
    });

    const assertion = await createValidSubmitDTO(OracleBridgeFeeAssertionDto, {
      galaExchangeRate,
      galaDecimals: 8,
      bridgeToken: currency.tokenClassKey(),
      bridgeTokenIsNonFungible: false,
      estimatedTxFeeUnitsTotal: new BigNumber("0"),
      estimatedPricePerTxFeeUnit: new BigNumber("0"),
      estimatedTotalTxFeeInExternalToken: new BigNumber("0"),
      estimatedTotalTxFeeInGala: new BigNumber("0"),
      destinationChainId: ChainId.Ethereum,
      timestamp: ctx.txUnixTime,
      signingIdentity: oracle.identityKey
    }).signed(oracle.privateKey);

    // When
    await requestTokenBridgeOutFeeGate(ctx, {
      destinationChainId: ChainId.Ethereum,
      tokenInstance: currency.tokenInstanceKey(),
      quantity: new BigNumber("1"),
      destinationChainTxFee: assertion
    });
    await ctx.stub.flushWrites();

    // Then the assertion is saved
    expect(storedFeeAssertions(getWrites())).toEqual([
      expect.objectContaining({ signingIdentity: oracle.identityKey })
    ]);
  });
});

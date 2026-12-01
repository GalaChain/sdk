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
import BigNumber from "bignumber.js";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

import { generateSchema } from "../utils/generate-schema";
import { OracleDefinition } from "./OracleDefinition";
import { ExternalToken, OraclePriceAssertion } from "./OraclePriceAssertion";
import { OraclePriceCrossRateAssertion } from "./OraclePriceCrossRateAssertion";
import { TokenClassKey } from "./TokenClass";
import { TokenInstanceKey } from "./TokenInstance";
import { createValidChainObject } from "./createValidChainObject";
import { createValidDTO, createValidSubmitDTO } from "./dtos";
import {
  DeleteOracleAssertionsDto,
  FetchOracleAssertionsDto,
  FetchOracleDefinitionsDto,
  OracleBridgeFeeAssertionDto,
  OracleDefinitionDto,
  OraclePriceAssertionDto,
  OraclePriceCrossRateAssertionDto
} from "./oracle";

describe("oracle.ts", () => {
  const mockOracle = "mock-oracle";
  const mockOracleIdentity = "client|mock-oracle";

  const galaTokenInstanceKey = plainToInstance(TokenInstanceKey, {
    collection: "GALA",
    category: "Unit",
    type: "none",
    additionalKey: "none",
    instance: new BigNumber("0")
  });

  const usdDetails = plainToInstance(ExternalToken, {
    name: "USD",
    symbol: "usd"
  });

  const tonDetails = plainToInstance(ExternalToken, {
    name: "Toncoin",
    symbol: "ton"
  });

  test("cross rate calculations", async () => {
    const mockTonUsdQuote = {
      "the-open-network": {
        usd: 5.5
      }
    };

    const mockGalaUsdQuote = {
      gala: {
        usd: 0.025
      }
    };

    const tonUsdPriceAssertion = await createValidSubmitDTO(OraclePriceAssertionDto, {
      oracle: mockOracle,
      identity: mockOracleIdentity,
      externalBaseToken: tonDetails,
      externalQuoteToken: usdDetails,
      exchangeRate: new BigNumber(mockTonUsdQuote["the-open-network"].usd),
      timestamp: 0
    });

    const galaUsdPriceAssertion = await createValidSubmitDTO(OraclePriceAssertionDto, {
      oracle: mockOracle,
      identity: mockOracleIdentity,
      baseToken: galaTokenInstanceKey,
      externalQuoteToken: usdDetails,
      exchangeRate: new BigNumber(mockGalaUsdQuote.gala.usd),
      timestamp: 0
    });

    const mockAssertionDto = await createValidSubmitDTO(OraclePriceCrossRateAssertionDto, {
      oracle: mockOracle,
      identity: mockOracleIdentity,
      baseTokenCrossRate: tonUsdPriceAssertion,
      quoteTokenCrossRate: galaUsdPriceAssertion,
      externalCrossRateToken: usdDetails,
      crossRate: new BigNumber("220")
    });

    const voidResult = mockAssertionDto.validateCrossRate();

    expect(voidResult).toBeUndefined();

    const crossRateFields = {
      oracle: mockOracle,
      identity: mockOracleIdentity,
      baseTokenCrossRate: tonUsdPriceAssertion,
      quoteTokenCrossRate: galaUsdPriceAssertion,
      crossRate: new BigNumber("220")
    };
    await expect(createValidSubmitDTO(OraclePriceCrossRateAssertionDto, crossRateFields)).rejects.toThrow(
      /exactly one of crossRateToken/
    );
    await expect(
      createValidSubmitDTO(OraclePriceCrossRateAssertionDto, {
        ...crossRateFields,
        crossRateToken: galaTokenInstanceKey,
        externalCrossRateToken: usdDetails
      })
    ).rejects.toThrow(/exactly one of crossRateToken/);

    const bridgeWithBothRates = plainToInstance(OracleBridgeFeeAssertionDto, {
      galaExchangeRate: galaUsdPriceAssertion,
      galaExchangeCrossRate: mockAssertionDto,
      galaDecimals: 8
    });
    const bridgeErrors = await validate(bridgeWithBothRates);
    expect(
      bridgeErrors.some(
        (error) =>
          error.property === "galaDecimals" && error.constraints?.atMostOneBridgeExchangeRate !== undefined
      )
    ).toBe(true);

    mockAssertionDto.crossRate = new BigNumber("42");

    expect(mockAssertionDto.validateCrossRate).toThrow();

    await expect(
      createValidSubmitDTO(OraclePriceCrossRateAssertionDto, {
        oracle: mockOracle,
        identity: mockOracleIdentity,
        baseTokenCrossRate: tonUsdPriceAssertion,
        quoteTokenCrossRate: galaUsdPriceAssertion,
        externalCrossRateToken: usdDetails,
        crossRate: new BigNumber("42")
      })
    ).rejects.toThrow(/cross rate does not match/);

    const crossRateOnly = new OracleBridgeFeeAssertionDto();
    const badCrossRate = new OraclePriceCrossRateAssertionDto();
    Object.assign(badCrossRate, mockAssertionDto);
    badCrossRate.crossRate = new BigNumber("42");
    crossRateOnly.galaExchangeCrossRate = badCrossRate;
    const crossRateErrors = await validate(crossRateOnly);
    expect(crossRateErrors.some((error) => error.property === "galaExchangeCrossRate")).toBe(true);
  });

  test.each([
    ["3", "3", "recurring reciprocal"],
    ["2", "2", "terminating reciprocal"],
    ["1000000000000000000000", "1000000000000000000000", "large equal rates"]
  ])("equal rates %p and %p yield a cross rate of one (%s)", async (baseRate, quoteRate) => {
    // Given
    const baseTokenCrossRate = await createValidSubmitDTO(OraclePriceAssertionDto, {
      oracle: mockOracle,
      identity: mockOracleIdentity,
      externalBaseToken: tonDetails,
      externalQuoteToken: usdDetails,
      exchangeRate: new BigNumber(baseRate),
      timestamp: 0
    });

    const quoteTokenCrossRate = await createValidSubmitDTO(OraclePriceAssertionDto, {
      oracle: mockOracle,
      identity: mockOracleIdentity,
      baseToken: galaTokenInstanceKey,
      externalQuoteToken: usdDetails,
      exchangeRate: new BigNumber(quoteRate),
      timestamp: 0
    });

    // When & Then
    await expect(
      createValidSubmitDTO(OraclePriceCrossRateAssertionDto, {
        oracle: mockOracle,
        identity: mockOracleIdentity,
        baseTokenCrossRate,
        quoteTokenCrossRate,
        externalCrossRateToken: usdDetails,
        crossRate: new BigNumber("1")
      })
    ).resolves.toBeInstanceOf(OraclePriceCrossRateAssertionDto);
  });

  test("cross-rate external token matching accepts a shared symbol with a different name", async () => {
    // Given: two external denominations that share the "usd" symbol but describe different assets
    const officialUsd = plainToInstance(ExternalToken, {
      name: "US Dollar",
      symbol: "usd"
    });
    const wrappedUsd = plainToInstance(ExternalToken, {
      name: "Wrapped USD Stablecoin",
      symbol: "usd"
    });

    const baseTokenCrossRate = await createValidSubmitDTO(OraclePriceAssertionDto, {
      oracle: mockOracle,
      identity: mockOracleIdentity,
      externalBaseToken: tonDetails,
      externalQuoteToken: officialUsd,
      exchangeRate: new BigNumber("5.5"),
      timestamp: 0
    });

    const quoteTokenCrossRate = await createValidSubmitDTO(OraclePriceAssertionDto, {
      oracle: mockOracle,
      identity: mockOracleIdentity,
      baseToken: galaTokenInstanceKey,
      externalQuoteToken: wrappedUsd,
      exchangeRate: new BigNumber("0.025"),
      timestamp: 0
    });

    // When & Then: validation only compares the symbol, so the differently-named quote tokens pass
    await expect(
      createValidSubmitDTO(OraclePriceCrossRateAssertionDto, {
        oracle: mockOracle,
        identity: mockOracleIdentity,
        baseTokenCrossRate,
        quoteTokenCrossRate,
        externalCrossRateToken: officialUsd,
        crossRate: new BigNumber("220")
      })
    ).resolves.toBeInstanceOf(OraclePriceCrossRateAssertionDto);
  });

  test("FetchOracleDefinitionsDto accepts optional name filter", async () => {
    await expect(createValidDTO(FetchOracleDefinitionsDto, {})).resolves.toBeInstanceOf(
      FetchOracleDefinitionsDto
    );
    await expect(
      createValidDTO(FetchOracleDefinitionsDto, { name: "price-oracle-1", bookmark: "", limit: 10 })
    ).resolves.toMatchObject({ name: "price-oracle-1", bookmark: "", limit: 10 });
  });

  test("FetchOracleAssertionsDto accepts optional oracle and identity filters", async () => {
    await expect(createValidDTO(FetchOracleAssertionsDto, {})).resolves.toBeInstanceOf(
      FetchOracleAssertionsDto
    );
    await expect(
      createValidDTO(FetchOracleAssertionsDto, {
        oracle: mockOracle,
        identity: mockOracleIdentity,
        txid: "abc",
        bookmark: "next",
        limit: 25
      })
    ).resolves.toMatchObject({
      oracle: mockOracle,
      identity: mockOracleIdentity,
      txid: "abc",
      bookmark: "next",
      limit: 25
    });
  });

  test("exchange rate must be positive and gala decimals must be an integer", async () => {
    await expect(
      createValidSubmitDTO(OraclePriceAssertionDto, {
        oracle: mockOracle,
        identity: mockOracleIdentity,
        externalBaseToken: tonDetails,
        externalQuoteToken: usdDetails,
        exchangeRate: new BigNumber("0"),
        timestamp: 0
      })
    ).rejects.toThrow(/positive/);

    const fractional = plainToInstance(OracleBridgeFeeAssertionDto, { galaDecimals: 1.5 });
    const fractionalErrors = await validate(fractional);
    expect(
      fractionalErrors.some(
        (error) => error.property === "galaDecimals" && error.constraints?.isInt !== undefined
      )
    ).toBe(true);

    const whole = plainToInstance(OracleBridgeFeeAssertionDto, { galaDecimals: 8 });
    const wholeErrors = await validate(whole);
    expect(
      wholeErrors.some((error) => error.property === "galaDecimals" && error.constraints?.isInt !== undefined)
    ).toBe(false);
  });

  test("price assertion requires exactly one token on each side", async () => {
    const shared = {
      oracle: mockOracle,
      identity: mockOracleIdentity,
      exchangeRate: new BigNumber("1"),
      timestamp: 0
    };

    await expect(
      createValidSubmitDTO(OraclePriceAssertionDto, {
        ...shared,
        externalBaseToken: usdDetails,
        externalQuoteToken: usdDetails
      })
    ).resolves.toBeInstanceOf(OraclePriceAssertionDto);

    await expect(
      createValidSubmitDTO(OraclePriceAssertionDto, {
        ...shared,
        baseToken: galaTokenInstanceKey,
        externalBaseToken: usdDetails,
        externalQuoteToken: usdDetails
      })
    ).rejects.toThrow(/exactly one of baseToken/);

    await expect(
      createValidSubmitDTO(OraclePriceAssertionDto, {
        ...shared,
        externalQuoteToken: usdDetails
      })
    ).rejects.toThrow(/exactly one of baseToken/);
  });

  test("price assertion token selectors reject arrays in place of a single object", async () => {
    // Given
    const shared = {
      oracle: mockOracle,
      identity: mockOracleIdentity,
      exchangeRate: new BigNumber("1"),
      timestamp: 0
    };

    // When & Then
    await expect(
      createValidSubmitDTO(OraclePriceAssertionDto, {
        ...shared,
        baseToken: [] as unknown as TokenInstanceKey,
        externalQuoteToken: usdDetails
      })
    ).rejects.toThrow(/baseToken/);

    await expect(
      createValidSubmitDTO(OraclePriceAssertionDto, {
        ...shared,
        baseToken: [galaTokenInstanceKey] as unknown as TokenInstanceKey,
        externalQuoteToken: usdDetails
      })
    ).rejects.toThrow(/baseToken/);

    await expect(
      createValidSubmitDTO(OraclePriceAssertionDto, {
        ...shared,
        baseToken: galaTokenInstanceKey,
        externalQuoteToken: [usdDetails] as unknown as ExternalToken
      })
    ).rejects.toThrow(/externalQuoteToken/);

    await expect(
      createValidChainObject(OraclePriceAssertion, {
        ...shared,
        txid: "tx-1",
        baseToken: [] as unknown as TokenInstanceKey,
        externalQuoteToken: usdDetails
      })
    ).rejects.toThrow(/baseToken/);
  });

  test("price assertion token identifiers must be strings", async () => {
    const shared = {
      oracle: mockOracle,
      identity: mockOracleIdentity,
      exchangeRate: new BigNumber("1"),
      timestamp: 0
    };

    await expect(
      createValidSubmitDTO(OraclePriceAssertionDto, {
        ...shared,
        baseToken: {
          ...galaTokenInstanceKey,
          collection: 123 as unknown as string
        } as TokenInstanceKey,
        externalQuoteToken: usdDetails
      })
    ).rejects.toThrow(/collection/);

    const malformedExternal = plainToInstance(ExternalToken, {
      name: {} as unknown as string,
      symbol: "USD"
    });
    await expect(
      createValidChainObject(OraclePriceAssertion, {
        ...shared,
        txid: "tx-1",
        externalBaseToken: malformedExternal,
        externalQuoteToken: usdDetails
      })
    ).rejects.toThrow(/name/);
  });

  test("oracle name, oracle and identity fields must be strings", async () => {
    // Given
    const assertionFields = {
      oracle: mockOracle,
      identity: mockOracleIdentity,
      externalBaseToken: tonDetails,
      externalQuoteToken: usdDetails,
      exchangeRate: new BigNumber("1"),
      timestamp: 0
    };

    // When & Then: OracleDefinitionDto.name
    await expect(
      createValidSubmitDTO(OracleDefinitionDto, { name: 123 as unknown as string })
    ).rejects.toThrow(/name/);

    // OraclePriceAssertionDto.oracle / identity
    await expect(
      createValidSubmitDTO(OraclePriceAssertionDto, {
        ...assertionFields,
        oracle: 123 as unknown as string
      })
    ).rejects.toThrow(/oracle/);
    await expect(
      createValidSubmitDTO(OraclePriceAssertionDto, {
        ...assertionFields,
        identity: 123 as unknown as string
      })
    ).rejects.toThrow(/identity/);

    // stored OraclePriceAssertion model
    await expect(
      createValidChainObject(OraclePriceAssertion, {
        ...assertionFields,
        txid: "tx-1",
        oracle: 123 as unknown as string
      })
    ).rejects.toThrow(/oracle/);
    await expect(
      createValidChainObject(OraclePriceAssertion, {
        ...assertionFields,
        txid: "tx-1",
        identity: 123 as unknown as string
      })
    ).rejects.toThrow(/identity/);

    const baseTokenCrossRate = await createValidSubmitDTO(OraclePriceAssertionDto, assertionFields);
    const quoteTokenCrossRate = await createValidSubmitDTO(OraclePriceAssertionDto, {
      oracle: mockOracle,
      identity: mockOracleIdentity,
      baseToken: galaTokenInstanceKey,
      externalQuoteToken: usdDetails,
      exchangeRate: new BigNumber("0.025"),
      timestamp: 0
    });
    const crossRateFields = {
      oracle: mockOracle,
      identity: mockOracleIdentity,
      baseTokenCrossRate,
      quoteTokenCrossRate,
      externalCrossRateToken: usdDetails,
      crossRate: new BigNumber("220")
    };

    // OraclePriceCrossRateAssertionDto.oracle / identity
    await expect(
      createValidSubmitDTO(OraclePriceCrossRateAssertionDto, {
        ...crossRateFields,
        oracle: 123 as unknown as string
      })
    ).rejects.toThrow(/oracle/);
    await expect(
      createValidSubmitDTO(OraclePriceCrossRateAssertionDto, {
        ...crossRateFields,
        identity: 123 as unknown as string
      })
    ).rejects.toThrow(/identity/);

    const storedBaseTokenCrossRate = await createValidChainObject(OraclePriceAssertion, {
      ...assertionFields,
      txid: "tx-1"
    });
    const storedQuoteTokenCrossRate = await createValidChainObject(OraclePriceAssertion, {
      oracle: mockOracle,
      identity: mockOracleIdentity,
      txid: "tx-1",
      baseToken: galaTokenInstanceKey,
      externalQuoteToken: usdDetails,
      exchangeRate: new BigNumber("0.025"),
      timestamp: 0
    });

    // stored OraclePriceCrossRateAssertion model
    await expect(
      createValidChainObject(OraclePriceCrossRateAssertion, {
        oracle: 123 as unknown as string,
        identity: mockOracleIdentity,
        txid: "tx-1",
        baseTokenCrossRate: storedBaseTokenCrossRate,
        quoteTokenCrossRate: storedQuoteTokenCrossRate
      })
    ).rejects.toThrow(/oracle/);
    await expect(
      createValidChainObject(OraclePriceCrossRateAssertion, {
        oracle: mockOracle,
        identity: 123 as unknown as string,
        txid: "tx-1",
        baseTokenCrossRate: storedBaseTokenCrossRate,
        quoteTokenCrossRate: storedQuoteTokenCrossRate
      })
    ).rejects.toThrow(/identity/);
  });

  test("oracle authorities reject an empty list and invalid entries", async () => {
    await expect(
      createValidSubmitDTO(OracleDefinitionDto, {
        name: mockOracle,
        authorities: ["client|oracle"]
      })
    ).resolves.toBeInstanceOf(OracleDefinitionDto);

    const omitted = await createValidSubmitDTO(OracleDefinitionDto, { name: mockOracle });
    expect(omitted.authorities).toBeUndefined();

    await expect(
      createValidSubmitDTO(OracleDefinitionDto, {
        name: mockOracle,
        authorities: []
      })
    ).rejects.toThrow(/authorities/);

    await expect(
      createValidSubmitDTO(OracleDefinitionDto, {
        name: mockOracle,
        authorities: [""]
      })
    ).rejects.toThrow(/authorities/);

    await expect(
      createValidSubmitDTO(OracleDefinitionDto, {
        name: mockOracle,
        authorities: [1] as unknown as string[]
      })
    ).rejects.toThrow(/authorities/);
  });

  test.each([["   "], ["foo"], ["0x0000000000000000000000000000000000000001"]])(
    "oracle authorities reject %p as it is not a user alias",
    async (authority) => {
      // When & Then
      await expect(
        createValidSubmitDTO(OracleDefinitionDto, {
          name: mockOracle,
          authorities: ["client|oracle", authority]
        })
      ).rejects.toThrow(/authorities/);
    }
  );

  test("oracle definition rejects authorities that are not user aliases", async () => {
    // Given
    const definition = plainToInstance(OracleDefinition, {
      name: mockOracle,
      authorities: ["client|oracle", "EthereumBridge", " "]
    });

    // When
    const errors = await validate(definition);

    // Then
    expect(errors.map((e) => e.property)).toEqual(["authorities"]);
  });

  test("DeleteOracleAssertionsDto documents that deletion authorization is not enforced by the DTO", () => {
    // Given
    const schema = generateSchema(DeleteOracleAssertionsDto);

    // When
    const description = schema.description;

    // Then
    expect(description).toContain("no oracle-authority or per-assertion ownership check");
  });

  test.each([
    "estimatedTxFeeUnitsTotal",
    "estimatedPricePerTxFeeUnit",
    "estimatedTotalTxFeeInExternalToken",
    "estimatedTotalTxFeeInGala"
  ])("bridge fee assertion rejects a negative %s", async (field) => {
    // Given
    const bridgeToken = plainToInstance(TokenClassKey, {
      collection: "GALA",
      category: "Unit",
      type: "none",
      additionalKey: "none"
    });
    const validFields = {
      galaDecimals: 8,
      destinationChainId: 1,
      bridgeToken,
      bridgeTokenIsNonFungible: false,
      estimatedTxFeeUnitsTotal: new BigNumber("0"),
      estimatedPricePerTxFeeUnit: new BigNumber("0"),
      estimatedTotalTxFeeInExternalToken: new BigNumber("0"),
      estimatedTotalTxFeeInGala: new BigNumber("0"),
      timestamp: 0,
      signingIdentity: mockOracleIdentity
    };

    // When & Then
    await expect(
      createValidSubmitDTO(OracleBridgeFeeAssertionDto, { ...validFields, [field]: new BigNumber("-1") })
    ).rejects.toThrow(/non-negative/);

    await expect(createValidSubmitDTO(OracleBridgeFeeAssertionDto, validFields)).resolves.toBeInstanceOf(
      OracleBridgeFeeAssertionDto
    );
  });

  test("bridge fee and cross-rate nested fields reject arrays in place of a single object", async () => {
    // Given
    const bridgeToken = plainToInstance(TokenClassKey, {
      collection: "GALA",
      category: "Unit",
      type: "none",
      additionalKey: "none"
    });
    const bridgeFields = {
      galaDecimals: 8,
      destinationChainId: 1,
      bridgeToken,
      bridgeTokenIsNonFungible: false,
      estimatedTxFeeUnitsTotal: new BigNumber("0"),
      estimatedPricePerTxFeeUnit: new BigNumber("0"),
      estimatedTotalTxFeeInExternalToken: new BigNumber("0"),
      estimatedTotalTxFeeInGala: new BigNumber("0"),
      timestamp: 0,
      signingIdentity: mockOracleIdentity
    };
    const priceAssertion = await createValidSubmitDTO(OraclePriceAssertionDto, {
      oracle: mockOracle,
      identity: mockOracleIdentity,
      baseToken: galaTokenInstanceKey,
      externalQuoteToken: usdDetails,
      exchangeRate: new BigNumber("1"),
      timestamp: 0
    });
    const crossRateFields = {
      oracle: mockOracle,
      identity: mockOracleIdentity,
      baseTokenCrossRate: priceAssertion,
      quoteTokenCrossRate: priceAssertion,
      externalCrossRateToken: usdDetails,
      crossRate: new BigNumber("1")
    };

    // When & Then
    await expect(
      createValidSubmitDTO(OracleBridgeFeeAssertionDto, {
        ...bridgeFields,
        bridgeToken: [] as unknown as TokenClassKey
      })
    ).rejects.toThrow(/bridgeToken/);

    await expect(
      createValidSubmitDTO(OracleBridgeFeeAssertionDto, {
        ...bridgeFields,
        galaExchangeRate: [priceAssertion] as unknown as OraclePriceAssertionDto
      })
    ).rejects.toThrow(/galaExchangeRate/);

    await expect(
      createValidSubmitDTO(OracleBridgeFeeAssertionDto, {
        ...bridgeFields,
        galaExchangeCrossRate: [] as unknown as OraclePriceCrossRateAssertionDto
      })
    ).rejects.toThrow(/galaExchangeCrossRate/);

    await expect(
      createValidSubmitDTO(OraclePriceCrossRateAssertionDto, {
        ...crossRateFields,
        baseTokenCrossRate: [] as unknown as OraclePriceAssertionDto
      })
    ).rejects.toThrow(/baseTokenCrossRate/);

    await expect(
      createValidSubmitDTO(OraclePriceCrossRateAssertionDto, {
        ...crossRateFields,
        quoteTokenCrossRate: [priceAssertion] as unknown as OraclePriceAssertionDto
      })
    ).rejects.toThrow(/quoteTokenCrossRate/);
  });
});

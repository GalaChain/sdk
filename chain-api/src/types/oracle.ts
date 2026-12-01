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
import { Exclude, Type } from "class-transformer";
import {
  ArrayNotEmpty,
  ArrayUnique,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Max,
  Min,
  Validate,
  ValidateNested,
  ValidationArguments,
  ValidatorConstraint,
  ValidatorConstraintInterface
} from "class-validator";
import { JSONSchema } from "class-validator-jsonschema";

import { ValidationFailedError } from "../utils";
import { BigNumberIsNotNegative, BigNumberProperty, IsUserAlias } from "../validators";
import { AtMostOneBridgeExchangeRateConstraint } from "./OracleBridgeFeeAssertion";
import { OracleDefinition } from "./OracleDefinition";
import {
  ExactlyOneBaseTokenConstraint,
  ExactlyOneQuoteTokenConstraint,
  ExternalToken,
  OraclePriceAssertion,
  PositiveFiniteRate
} from "./OraclePriceAssertion";
import { OraclePriceCrossRateAssertion } from "./OraclePriceCrossRateAssertion";
import { TokenClassKey } from "./TokenClass";
import { TokenInstanceKey } from "./TokenInstance";
import { ChainCallDTO, SubmitCallDTO } from "./dtos";

@JSONSchema({
  description: "Save an Oracle definition on chain"
})
export class OracleDefinitionDto extends SubmitCallDTO {
  @JSONSchema({
    description: "Name of the oracle. Unique chain key."
  })
  @IsString()
  @IsNotEmpty()
  public name: string;

  @JSONSchema({
    description:
      "Oracle Authorities. On-Chain identities that speak for this Oracle. " +
      "When omitted, the caller is saved as the authority."
  })
  @IsOptional()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsUserAlias({ each: true })
  public authorities?: string[];
}

@JSONSchema({
  description: "Fetch Oracle definitions"
})
export class FetchOracleDefinitionsDto extends ChainCallDTO {
  @JSONSchema({
    description: "(optional). Provide a name key to fetch a specific oracle definition"
  })
  @IsOptional()
  @IsString()
  name?: string | undefined;

  @JSONSchema({
    description: "(optional). Bookmark for paginated results"
  })
  @IsOptional()
  @IsString()
  bookmark?: string | undefined;

  @JSONSchema({
    description: "Page size. Must be an integer from 1 to 10000."
  })
  @IsOptional()
  @Min(1)
  @Max(10 * 1000)
  @IsInt()
  limit?: number | undefined;
}

@JSONSchema({
  description: "Fetch Oracle Assertions with pagination"
})
export class FetchOracleAssertionsDto extends ChainCallDTO {
  public static readonly DEFAULT_LIMIT = 1000;
  public static readonly MAX_LIMIT = 10 * 1000;

  @JSONSchema({
    description: "(optional). Provide a oracle name key to fetch a specific oracle definition"
  })
  @IsOptional()
  @IsString()
  oracle?: string | undefined;

  @JSONSchema({
    description: "(optional). Filter by identity"
  })
  @IsOptional()
  @IsString()
  identity?: string | undefined;

  @JSONSchema({
    description: "(optional). Filter by a specific txid"
  })
  @IsOptional()
  @IsString()
  txid?: string | undefined;

  @JSONSchema({
    description: "(optional). Bookmark for paginated results"
  })
  @IsOptional()
  @IsString()
  bookmark?: string | undefined;

  @JSONSchema({
    description:
      `Page size. Must be an integer from 1 to ${FetchOracleAssertionsDto.MAX_LIMIT}. ` +
      `Defaults to ${FetchOracleAssertionsDto.DEFAULT_LIMIT} when omitted.`
  })
  @IsOptional()
  @Min(1)
  @Max(FetchOracleAssertionsDto.MAX_LIMIT)
  @IsInt()
  limit?: number | undefined;
}

@JSONSchema({
  description: "Paginated response DTO for Oracle definition chain objects."
})
export class FetchOracleDefinitionsResponse extends ChainCallDTO {
  public static DEFAULT_LIMIT = 1000;

  @ValidateNested({ each: true })
  @Type(() => OracleDefinition)
  results: OracleDefinition[];

  @IsOptional()
  @IsString()
  bookmark?: string | undefined;
}

@JSONSchema({
  description: "Price data for exchanging two tokens/currenices signed by an Authoritative Oracle"
})
export class OraclePriceAssertionDto extends SubmitCallDTO {
  @JSONSchema({
    description: "Name of the oracle defined on chain."
  })
  @IsString()
  @IsNotEmpty()
  public oracle: string;

  @JSONSchema({
    description: "Signing identity making the assertion contained within the DTO."
  })
  @IsString()
  @IsNotEmpty()
  public identity: string;

  @JSONSchema({
    description:
      "First currency in the described currency pair. Unit of exchange. " +
      "Optional, but required if externalBaseToken is not provided."
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => TokenInstanceKey)
  baseToken?: TokenInstanceKey;

  @JSONSchema({
    description:
      "External token representing the first currency in the described currency pair. " +
      "Unit of exchange. Optional, but required if baseToken is not provided."
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => ExternalToken)
  externalBaseToken?: ExternalToken;

  @JSONSchema({
    description:
      "Second token/currency in the pair. Token/Currency in which the baseToken is quoted. " +
      "Optional, but required if externalQuoteToken is not provided."
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => TokenInstanceKey)
  quoteToken?: TokenInstanceKey;

  @JSONSchema({
    description:
      "Second token/currency in the pair. Token/Currency in which the baseToken is quoted. Optional, but required if quoteToken is not provided."
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => ExternalToken)
  externalQuoteToken?: ExternalToken;

  @JSONSchema({
    description: "How much of the quoteToken is needed to purchase one unit of the baseToken."
  })
  @PositiveFiniteRate()
  @Validate(ExactlyOneBaseTokenConstraint)
  @Validate(ExactlyOneQuoteTokenConstraint)
  @BigNumberProperty()
  exchangeRate: BigNumber;

  @JSONSchema({
    description: "(Optional) Source of price data. Name of Third Party data source."
  })
  @IsOptional()
  @IsNotEmpty()
  source?: string;

  @JSONSchema({
    description: "(Optional) URL referencing source data."
  })
  @IsOptional()
  @IsNotEmpty()
  sourceUrl?: string;

  @JSONSchema({
    description:
      "Unix epoch timestamp in milliseconds (ms) for the date/time at which this price / exchange rate was calculated or estimated."
  })
  @IsNumber()
  timestamp: number;
}

@JSONSchema({
  description: "Paginated response DTO for OraclePriceAssertions"
})
export class FetchOraclePriceAssertionsResponse extends ChainCallDTO {
  public static DEFAULT_LIMIT = 1000;

  @ValidateNested({ each: true })
  @Type(() => OraclePriceAssertion)
  results: OraclePriceAssertion[];

  @IsOptional()
  @IsString()
  bookmark?: string | undefined;
}

@ValidatorConstraint({ name: "crossRateMatchesQuote", async: false })
class CrossRateMatchesQuoteConstraint implements ValidatorConstraintInterface {
  validate(_value: unknown, args: ValidationArguments): boolean {
    const assertion = args.object as OraclePriceCrossRateAssertionDto;
    try {
      assertion.validateCrossRateTokenKeys();
      assertion.validateCrossRate();
      return true;
    } catch {
      return false;
    }
  }

  defaultMessage(): string {
    return "cross rate does not match the quoted token pair";
  }
}

@ValidatorConstraint({ name: "exactlyOneCrossRateToken", async: false })
class ExactlyOneCrossRateTokenConstraint implements ValidatorConstraintInterface {
  validate(_value: unknown, args: ValidationArguments): boolean {
    const assertion = args.object as OraclePriceCrossRateAssertionDto;
    return (assertion.crossRateToken !== undefined) !== (assertion.externalCrossRateToken !== undefined);
  }

  defaultMessage(): string {
    return "exactly one of crossRateToken or externalCrossRateToken is required";
  }
}

@JSONSchema({
  description: "Cross Rate Exchange price assertion. E.g. compare $GALA to $ETH via price in $USD for each."
})
export class OraclePriceCrossRateAssertionDto extends SubmitCallDTO {
  @JSONSchema({
    description: "Name of the oracle defined on chain."
  })
  @IsString()
  @IsNotEmpty()
  public oracle: string;

  @JSONSchema({
    description: "Signing identity making the assertion contained within the DTO."
  })
  @IsString()
  @IsNotEmpty()
  public identity: string;

  @JSONSchema({
    description: "Cross rate for First currency in the described currency pair. Unit of exchange."
  })
  @IsObject()
  @ValidateNested()
  @Type(() => OraclePriceAssertionDto)
  baseTokenCrossRate: OraclePriceAssertionDto;

  @JSONSchema({
    description:
      "Cross rate for Second token/currency in the pair. Token/Currency in which the baseToken is quoted."
  })
  @IsObject()
  @ValidateNested()
  @Type(() => OraclePriceAssertionDto)
  quoteTokenCrossRate: OraclePriceAssertionDto;

  @JSONSchema({
    description:
      "Comparative token used to price both the base and quote tokens in order to " +
      "calculate an exchange cross-rate. Optional, but required if externalCrossRateToken is " +
      "not provided."
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => TokenInstanceKey)
  crossRateToken?: TokenInstanceKey;

  @JSONSchema({
    description:
      "Comparative token used to price both the base and quote tokens in order to " +
      "calculate an exchange cross-rate. Optional, but required if crossRateToken is not provided."
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => ExternalToken)
  externalCrossRateToken?: ExternalToken;

  @JSONSchema({
    description: "Cross rate for baseToken and quoteToken, calculated from the crossRateToken exchange rates."
  })
  @Validate(CrossRateMatchesQuoteConstraint)
  @Validate(ExactlyOneCrossRateTokenConstraint)
  @PositiveFiniteRate()
  @BigNumberProperty()
  crossRate: BigNumber;

  @JSONSchema({
    description: "(Optional) Source of price data. Name of Third Party data source."
  })
  @IsOptional()
  @IsNotEmpty()
  source?: string;

  @JSONSchema({
    description:
      "Unix epoch timestamp in milliseconds (ms) for the date/time at which this cross-rate was calculated or estimated."
  })
  @IsOptional()
  @IsNumber()
  timestamp?: number;

  @Exclude()
  public validateCrossRateTokenKeys() {
    const crossRateToken: TokenInstanceKey | undefined = this.crossRateToken;
    const baseTokenCrossRateToken: TokenInstanceKey | undefined = this.baseTokenCrossRate.quoteToken;
    const quoteTokenCrossRateToken: TokenInstanceKey | undefined = this.quoteTokenCrossRate.quoteToken;

    const externalCrossRateToken: ExternalToken | undefined = this.externalCrossRateToken;
    const baseTokenExternalCrossRateToken: ExternalToken | undefined =
      this.baseTokenCrossRate.externalQuoteToken;
    const quoteTokenExternalCrossRateToken: ExternalToken | undefined =
      this.quoteTokenCrossRate.externalQuoteToken;

    if (crossRateToken === undefined && externalCrossRateToken === undefined) {
      throw new ValidationFailedError(
        `Neither crossRateToken nor externalCrossRateToken defined on OraclePriceCrossRateAssertionDto, both undefined`
      );
    } else if (
      crossRateToken !== undefined &&
      (baseTokenCrossRateToken === undefined ||
        quoteTokenCrossRateToken === undefined ||
        crossRateToken.toStringKey() !== baseTokenCrossRateToken?.toStringKey() ||
        crossRateToken.toStringKey() !== quoteTokenCrossRateToken?.toStringKey())
    ) {
      throw new ValidationFailedError(
        `Cross rate validation failed: ` +
          `baseToken cross-quoted in ${baseTokenCrossRateToken?.toStringKey()} but ` +
          `quoteToken cross-quoted in ${quoteTokenCrossRateToken?.toStringKey()}`
      );
    } else if (
      // ExternalToken carries no canonical chain/asset identifier, so this only compares
      // the symbol string. Two external assets sharing a ticker are accepted as the same
      // denomination even when their names differ.
      externalCrossRateToken !== undefined &&
      (baseTokenExternalCrossRateToken === undefined ||
        quoteTokenExternalCrossRateToken === undefined ||
        externalCrossRateToken.symbol !== baseTokenExternalCrossRateToken.symbol ||
        externalCrossRateToken.symbol !== quoteTokenExternalCrossRateToken.symbol)
    ) {
      throw new ValidationFailedError(
        `Cross rate validation failed: ` +
          `baseToken cross-quoted in ${baseTokenExternalCrossRateToken?.symbol} but ` +
          `quoteToken cross-quoted in ${quoteTokenExternalCrossRateToken?.symbol}`
      );
    }
  }

  /**
   * @description
   *
   * Calculate the cross-rate using the instantiated instance's
   * base and quote token exchange rates.
   *
   * Requires valid cross-rate token keys: For our purposes we expect the
   * base exchange rate and the quote exchange rate to use a common
   * quote token to faciliate the cross-rate calculation.
   *
   * @remarks
   *
   * The quote token exchange rate is inverted to yield a cross-rate
   * exchange of "$n of quote token per 1 base token."
   *
   * @example
   *
   * Quote GALA in TON using hypothetical exchange rates:
   *
   * GALA is quoted in USD at $0.025 USD per GALA (quoteTokenCrossRate).
   *
   * TON is quoted in USD at $5.50 USD per TON. (baseTokenCrossRate).
   *
   * The GALA cross-rate is inverted, yielding 40 GALA per 1 USD.
   *
   * Multiply USD/TON x GALA/USD to yield a cross-rate of 220 GALA per 1 TON.
   *
   */
  // Final precision and rounding policy applied to both the calculated and the
  // asserted cross-rate so they are compared on equal footing.
  public static CROSS_RATE_DECIMAL_PLACES = 20;
  public static CROSS_RATE_ROUNDING_MODE = BigNumber.ROUND_HALF_UP;

  @Exclude()
  public calculateCrossRate() {
    this.validateCrossRateTokenKeys();

    const quoteTokenCrossRate = this.quoteTokenCrossRate.exchangeRate;
    const baseTokenCrossRate = this.baseTokenCrossRate.exchangeRate;

    const calculatedCrossRate = baseTokenCrossRate
      .dividedBy(quoteTokenCrossRate)
      .decimalPlaces(
        OraclePriceCrossRateAssertionDto.CROSS_RATE_DECIMAL_PLACES,
        OraclePriceCrossRateAssertionDto.CROSS_RATE_ROUNDING_MODE
      );

    return calculatedCrossRate;
  }

  @Exclude()
  public validateCrossRate() {
    const calculatedCrossRate = this.calculateCrossRate();

    const assertedCrossRate = this.crossRate.decimalPlaces(
      OraclePriceCrossRateAssertionDto.CROSS_RATE_DECIMAL_PLACES,
      OraclePriceCrossRateAssertionDto.CROSS_RATE_ROUNDING_MODE
    );

    if (!assertedCrossRate.isEqualTo(calculatedCrossRate)) {
      throw new ValidationFailedError(
        `Asserted cross rate (${this.crossRate.toNumber()} is not equal to ` +
          `the calculated cross rate: ${calculatedCrossRate.toNumber()})`
      );
    }
  }
}

export class FetchOraclePriceCrossRateAssertionsResponse extends ChainCallDTO {
  public static DEFAULT_LIMIT = 1000;

  @ValidateNested({ each: true })
  @Type(() => OraclePriceCrossRateAssertion)
  results: OraclePriceCrossRateAssertion[];

  @IsOptional()
  @IsString()
  bookmark?: string;
}

@JSONSchema({
  description:
    "Delete the given Oracle price assertions by chain key, up to " +
    "DeleteOracleAssertionsDto.MAX_LIMIT keys per call. This DTO only limits the number of " +
    "keys; it carries no oracle-authority or per-assertion ownership check. Any contract " +
    "method that exposes this delete must enforce the required authorization itself before " +
    "deleting a row."
})
export class DeleteOracleAssertionsDto extends SubmitCallDTO {
  public static MAX_LIMIT = 1000;

  @ArrayNotEmpty()
  chainKeys: string[];
}

export class DeleteOracleDefinitionDto extends SubmitCallDTO {
  @IsNotEmpty()
  name: string;
}

/**
 * Response with signed bridging fee data.
 *
 * `estimatedTotalTxFeeInGala` is the authoritative amount charged for the bridge-out
 * transaction. The gas-unit count, unit price, and external-token total reported alongside
 * it are informational values supplied by the trusted oracle; they are not reconciled
 * against `estimatedTotalTxFeeInGala` or against each other. A zero `estimatedTotalTxFeeInGala`
 * is a valid assertion and results in a free bridge transaction.
 */
@JSONSchema({
  description:
    "Response with signed bridging fee data. `estimatedTotalTxFeeInGala` is the " +
    "authoritative amount charged for the bridge-out transaction. The gas-unit count, unit " +
    "price, and external-token total reported alongside it are informational values " +
    "supplied by the trusted oracle; they are not reconciled against " +
    "`estimatedTotalTxFeeInGala` or against each other. A zero `estimatedTotalTxFeeInGala` " +
    "is a valid assertion and results in a free bridge transaction."
})
export class OracleBridgeFeeAssertionDto extends SubmitCallDTO {
  @JSONSchema({
    description: "Exchange Rate Price Assertion used to calculate Gas Fee"
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => OraclePriceAssertionDto)
  public galaExchangeRate?: OraclePriceAssertionDto;

  @JSONSchema({
    description: "Cross-Rate Exchange Rate used to calculate Gas Fee"
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => OraclePriceCrossRateAssertionDto)
  public galaExchangeCrossRate?: OraclePriceCrossRateAssertionDto;

  @JSONSchema({
    description:
      "Rounding decimals used for estimatedTotalTxFeeInGala. " +
      "Expected to match $GALA TokenClass.decimals."
  })
  @Validate(AtMostOneBridgeExchangeRateConstraint)
  @IsInt()
  @Min(0)
  @Max(32)
  public galaDecimals: number;

  @JSONSchema({
    description: "Destination chain this quote prices."
  })
  @IsInt()
  public destinationChainId: number;

  @JSONSchema({
    description:
      "The token requested to bridge. Token Class used to query the estimated " + "transaction fee units."
  })
  @IsObject()
  @ValidateNested()
  @Type(() => TokenClassKey)
  public bridgeToken: TokenClassKey;

  @JSONSchema({
    description:
      "Set to true if the query to the bridge validator for the bridge-request token " +
      "included ?nft=true. Otherwise false."
  })
  @IsBoolean()
  public bridgeTokenIsNonFungible: boolean;

  @JSONSchema({
    description:
      "Estimated number of gas units required for the transaction. Informational: reported " +
      "by the trusted oracle and not reconciled against estimatedTotalTxFeeInGala, the " +
      "authoritative charged amount."
  })
  @BigNumberIsNotNegative()
  @BigNumberProperty()
  public estimatedTxFeeUnitsTotal: BigNumber;

  @JSONSchema({
    description:
      "Estimated price per unit of gas, as retrieved approximately at the time of " +
      "assertion. Informational: reported by the trusted oracle and not reconciled against " +
      "estimatedTotalTxFeeInGala, the authoritative charged amount."
  })
  @BigNumberIsNotNegative()
  @BigNumberProperty()
  public estimatedPricePerTxFeeUnit: BigNumber;

  @JSONSchema({
    description:
      "The sum total of the estimated transaction fee " +
      "denominated in the destinaton chain's native currency, token, or unit. " +
      "The denomination used is identified in the `externalToken` property. " +
      "The unit, currency, and/or token used to denominate the " +
      "`estimatedTotalTxFeeInExternalToken` property is specified in the " +
      "galaExchangeRate.externalQuoteToken property. " +
      "This total is calculated by multiplying the `estimatedTxFeeUnitsTotal` " +
      "times the `estimatedPricePerTxFeeUnit`, and then, if necessary, converting " +
      "the result to the `galaExchangeRate.externalQuoteToken unit denomination.` " +
      "Informational: reported by the trusted oracle and not reconciled against " +
      "estimatedTotalTxFeeInGala, the authoritative charged amount."
  })
  @BigNumberIsNotNegative()
  @BigNumberProperty()
  public estimatedTotalTxFeeInExternalToken: BigNumber;

  /**
   * Conversion of the estimated transaction fee calculated for the destination chain,
   * converted to $GALA, for payment on GalaChain.
   *
   * This is the authoritative amount charged for the bridge-out transaction. The
   * gas-unit, unit-price, and external-token fields on this assertion are informational
   * values reported by the trusted oracle and are not reconciled against this total. A
   * value of zero is allowed and results in a free bridge transaction.
   */
  @JSONSchema({
    description:
      "Conversion of the estimated transaction fee calculated for the " +
      "destination chain, converted to $GALA, for payment on GalaChain. This is the " +
      "authoritative amount charged for the bridge-out transaction. The gas-unit, " +
      "unit-price, and external-token fields on this assertion are informational values " +
      "reported by the trusted oracle and are not reconciled against this total. A value " +
      "of zero is allowed and results in a free bridge transaction."
  })
  @BigNumberIsNotNegative()
  @BigNumberProperty()
  public estimatedTotalTxFeeInGala: BigNumber;

  @JSONSchema({
    description:
      "Unix epoch timestamp in milliseconds (ms) for the date/time at which this assertion " +
      "was calculated and/or estimated."
  })
  @IsNumber()
  timestamp: number;

  @JSONSchema({
    description:
      "Oracle identity: the alias or eth address of the key that signed this assertion. " +
      "Must match the authenticated signer, and that signer must be a listed oracle authority."
  })
  @IsNotEmpty()
  signingIdentity: string;
}

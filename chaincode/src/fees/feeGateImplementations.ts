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
  BatchFillTokenSwapDto,
  BatchMintTokenDto,
  BurnTokensDto,
  ChainCallDTO,
  ChainError,
  ChainObject,
  ChainsWithBridgeFeeSupport,
  CreateNftCollectionDto,
  ErrorCode,
  ExpiredError,
  FeeAccelerationRateType,
  FeeCodeDefinition,
  FeeGateCodes,
  FillTokenSwapDto,
  GrantNftCollectionAuthorizationDto,
  MintTokenDto,
  MintTokenWithAllowanceDto,
  OracleBridgeFeeAssertion,
  OracleBridgeFeeAssertionDto,
  OracleDefinition,
  OraclePriceAssertion,
  OraclePriceCrossRateAssertion,
  PaymentRequiredError,
  RequestTokenBridgeOutDto,
  SetTokenInstanceMetadataDto,
  TerminateTokenSwapDto,
  TokenClassKey,
  TokenInstance,
  TokenInstanceKey,
  TokenMintConfiguration,
  TransferTokenDto,
  UnauthorizedError,
  UserAlias,
  ValidationFailedError,
  createValidChainObject
} from "@gala-chain/api";
import BigNumber from "bignumber.js";
import { plainToInstance } from "class-transformer";

import { authenticate } from "../contracts";
import { fetchTokenMintConfiguration } from "../mint";
import { KnownOracles } from "../oracle";
import { resolveUserAlias } from "../services/resolveUserAlias";
import { GalaChainContext } from "../types";
import { getObjectByKey, getObjectsByPartialCompositeKey, putChainObject } from "../utils";
import { burnToMintProcessing } from "./extendedFeeGateProcessing";
import {
  assertFeeWithinMaxAcceptable,
  galaFeeGate,
  isFeeExempt,
  writeUsageAndCalculateFeeAmount
} from "./galaFeeGate";
import {
  assertFeeTokenPrecision,
  fetchGalaFeeProperties,
  fetchGalaFeeTokenDecimals
} from "./galaFeeProperties";
import { payFeeFromCrossChannelAuthorization } from "./payFeeFromCrossChannelAuthorization";
import { payFeeImmediatelyFromBalance } from "./payFeeImmediatelyFromBalance";

const defaultAssertionExpirationLimit = 15 * 60 * 1000;

const parsedAssertionExpirationLimit: number = parseInt(process?.env?.ORACLE_ASSERTION_EXPIRATION ?? "", 10);

// Fall back to the default when the configured expiration limit is missing,
// non-numeric, or not a positive duration, so the freshness window stays sane.
const assertionExpirationLimit: number =
  isFinite(parsedAssertionExpirationLimit) && parsedAssertionExpirationLimit > 0
    ? parsedAssertionExpirationLimit
    : defaultAssertionExpirationLimit;

// Reject assertions dated further ahead than this small clock-skew allowance, so a
// mistaken future-dated quote cannot stay fresh past the intended expiration window.
const assertionFutureSkewLimit = 60 * 1000;

export async function batchFillTokenSwapFeeGate(ctx: GalaChainContext, dto: BatchFillTokenSwapDto) {
  return galaFeeGate(ctx, {
    feeCode: FeeGateCodes.BatchFillTokenSwap,
    maxAcceptableFee: dto.maxAcceptableFee
  });
}

export async function batchMintTokenFeeGate(ctx: GalaChainContext, dto: BatchMintTokenDto) {
  const feeCode = FeeGateCodes.BatchMintToken;
  const batchPayments: PaymentRequiredError[] = [];
  const isExempt = await isFeeExempt(ctx, ctx.callingUser, feeCode);

  let totalFee = new BigNumber("0");
  let selectedDefinition: FeeCodeDefinition | undefined;

  for (const mintDto of dto.mintDtos) {
    const owner = mintDto.owner ? await resolveUserAlias(ctx, mintDto.owner) : ctx.callingUser;
    const tokenClass = mintDto.tokenClass;
    const quantity = mintDto.quantity;

    await mintPreProcessing(ctx, { tokenClass, owner, quantity, feeCode }).catch((e) => {
      if (e instanceof ChainError && e.code === ErrorCode.PAYMENT_REQUIRED) {
        batchPayments.push(e);
      } else {
        throw e;
      }
    });

    if (isExempt) {
      continue;
    }

    const additionalFeeInGala = await resolveMintAdditionalFee(ctx, tokenClass);

    const { feeAmount, selectedDefinition: itemDefinition } = await writeUsageAndCalculateFeeAmount(ctx, {
      feeCode,
      additionalFee: additionalFeeInGala
    });

    totalFee = totalFee.plus(feeAmount);
    selectedDefinition = itemDefinition ?? selectedDefinition;
  }

  // Sum every mint's fee before paying any of it, so a batch that exceeds the caller's
  // maxAcceptableFee is rejected before the first GALA is charged, matching the one
  // signature covering the whole batch request.
  assertFeeWithinMaxAcceptable(feeCode, totalFee, dto.maxAcceptableFee);

  if (totalFee.isGreaterThan("0")) {
    const feeTokenDecimals = await fetchGalaFeeTokenDecimals(ctx);
    if (feeTokenDecimals !== undefined) {
      assertFeeTokenPrecision(`Assessed fee for fee code ${feeCode}`, totalFee, feeTokenDecimals);
    }

    const isCrossChannelFee = selectedDefinition?.isCrossChannel ?? false;
    const payment = isCrossChannelFee
      ? payFeeFromCrossChannelAuthorization(ctx, { quantity: totalFee, feeCode })
      : payFeeImmediatelyFromBalance(ctx, { quantity: totalFee, feeCode });

    await payment.catch((e) => {
      if (e instanceof ChainError && e.code === ErrorCode.PAYMENT_REQUIRED) {
        batchPayments.push(e);
      } else {
        throw e;
      }
    });
  }

  if (batchPayments.length > 0) {
    throw new PaymentRequiredError(
      `batchMintToken failed with ${batchPayments.length} payment required errors`,
      { payments: batchPayments }
    );
  }
}

export async function burnTokensFeeGate(ctx: GalaChainContext, dto: BurnTokensDto) {
  return galaFeeGate(ctx, {
    feeCode: FeeGateCodes.BurnTokens,
    maxAcceptableFee: dto.maxAcceptableFee
    // v1 fees requires only callingUser identities pay fees
    // activeUser: dto.owner ?? ctx.callingUser
  });
}

export async function terminateTokenSwapFeeGate(ctx: GalaChainContext, dto: TerminateTokenSwapDto) {
  return galaFeeGate(ctx, {
    feeCode: FeeGateCodes.TerminateTokenSwap,
    maxAcceptableFee: dto.maxAcceptableFee
  });
}

export async function mintTokenFeeGate(ctx: GalaChainContext, dto: MintTokenDto) {
  const feeCode = FeeGateCodes.MintToken;
  const owner = dto.owner ? await resolveUserAlias(ctx, dto.owner) : ctx.callingUser;

  await combinedMintFees(ctx, {
    feeCode,
    tokenClass: dto.tokenClass,
    owner,
    quantity: dto.quantity,
    maxAcceptableFee: dto.maxAcceptableFee
  });
}

export async function mintTokenWithAllowanceFeeGate(
  ctx: GalaChainContext,
  params: MintTokenWithAllowanceDto
) {
  const owner = params.owner ? await resolveUserAlias(ctx, params.owner) : ctx.callingUser;
  const feeCode = FeeGateCodes.MintTokenWithAllowance;

  await combinedMintFees(ctx, {
    feeCode,
    tokenClass: params.tokenClass,
    owner,
    quantity: params.quantity,
    maxAcceptableFee: params.maxAcceptableFee
  });
}

export function assertOracleQuoteMatchesTransfer(
  quote: OracleBridgeFeeAssertionDto,
  transfer: { destinationChainId: number; tokenInstance: TokenInstanceKey }
): void {
  const quoted = quote.bridgeToken;
  const requested = transfer.tokenInstance;
  const sameClass =
    quoted.collection === requested.collection &&
    quoted.category === requested.category &&
    quoted.type === requested.type &&
    quoted.additionalKey === requested.additionalKey;

  if (!sameClass) {
    throw new ValidationFailedError("Oracle quote is for a different token");
  }

  const requestedIsNonFungible = !TokenInstance.isFungible(requested.instance);
  if (quote.bridgeTokenIsNonFungible !== requestedIsNonFungible) {
    throw new ValidationFailedError("Oracle quote does not match whether the token is non-fungible");
  }

  if (quote.destinationChainId !== transfer.destinationChainId) {
    throw new ValidationFailedError("Oracle quote is for a different destination chain");
  }
}

interface TokenClassIdentity {
  collection: string;
  category: string;
  type: string;
  additionalKey: string;
}

function sameTokenClass(leg: TokenClassIdentity | undefined, feeCurrency: TokenClassIdentity): boolean {
  return (
    leg !== undefined &&
    leg.collection === feeCurrency.collection &&
    leg.category === feeCurrency.category &&
    leg.type === feeCurrency.type &&
    leg.additionalKey === feeCurrency.additionalKey
  );
}

// Collect the GalaChain token endpoints of the conversion a bridge quote's embedded
// exchange rate or cross-rate describes, so the quoted conversion can be bound to the
// fee currency it claims to price. In a cross-rate, both component rates are quoted
// in the cross-rate token, which only links the endpoints; a quote that uses the fee
// currency only as that intermediary does not price it.
function bridgeRateTokenLegs(quote: OracleBridgeFeeAssertionDto): (TokenInstanceKey | undefined)[] {
  const legs: (TokenInstanceKey | undefined)[] = [];

  const rate = quote.galaExchangeRate;
  if (rate !== undefined) {
    legs.push(rate.baseToken, rate.quoteToken);
  }

  const crossRate = quote.galaExchangeCrossRate;
  if (crossRate !== undefined) {
    legs.push(crossRate.baseTokenCrossRate?.baseToken, crossRate.quoteTokenCrossRate?.baseToken);
  }

  return legs;
}

// Bind a bridge quote's embedded exchange-rate evidence to the intended
// external-fee-to-GALA conversion: when a rate or cross-rate is provided, it must
// price the fee currency, so unrelated pair evidence cannot ride along under an
// otherwise valid quote. When no fee currency is configured no GALA fee is
// charged, so there is no conversion target to bind the rate to.
export async function assertBridgeRateMatchesFeeCurrency(
  ctx: GalaChainContext,
  quote: OracleBridgeFeeAssertionDto
): Promise<void> {
  if (quote.galaExchangeRate === undefined && quote.galaExchangeCrossRate === undefined) {
    return;
  }

  const feeProperties = await fetchGalaFeeProperties(ctx);
  if (feeProperties instanceof ChainError && feeProperties.code === ErrorCode.NOT_FOUND) {
    return;
  } else if (feeProperties instanceof Error) {
    throw feeProperties;
  }

  const legs = bridgeRateTokenLegs(quote);
  const pricesFeeCurrency = legs.some((leg) => sameTokenClass(leg, feeProperties));

  if (!pricesFeeCurrency) {
    throw new ValidationFailedError(
      `Bridge Token Out Fee Gate requires the Oracle Assertion exchange rate to price the ` +
        `fee currency, so the quoted conversion describes the intended external-fee-to-GALA ` +
        `exchange. The provided exchange rate does not reference the fee currency ` +
        `${feeProperties.collection}|${feeProperties.category}|${feeProperties.type}|${feeProperties.additionalKey}. `
    );
  }
}

export interface RequestTokenBridgeOutFeeGateParams {
  destinationChainId: number;
  tokenInstance: TokenInstanceKey;
  quantity: BigNumber;
  destinationChainTxFee?: OracleBridgeFeeAssertionDto;
  maxAcceptableFee?: BigNumber | undefined;
}

export async function requestTokenBridgeOutFeeGate(
  ctx: GalaChainContext,
  dto: RequestTokenBridgeOutFeeGateParams
) {
  const { destinationChainId } = dto;

  // Dynamic, gas based fees are intended for bridging outside of GalaChain
  // Different external chain may have differing methods of calculating transaction fees
  // Supported chains are currently defined in @gala-chain/api
  if (!ChainsWithBridgeFeeSupport.includes(destinationChainId)) {
    return;
  }

  // Apply the fee exemption policy before any dynamic bridge metering or payment,
  // keeping exemption behavior consistent whether or not a bridge oracle is
  // configured. An exempt caller accrues no usage and pays neither the usage nor
  // the oracle-quoted gas component.
  if (await isFeeExempt(ctx, ctx.callingUser, FeeGateCodes.BridgeTokenOut)) {
    return;
  }

  const oracleKey = ChainObject.getCompositeKeyFromParts(OracleDefinition.INDEX_KEY, [KnownOracles.Bridge]);

  const oracleDefinitionLookup: OracleDefinition | ChainError = await getObjectByKey(
    ctx,
    OracleDefinition,
    oracleKey
  ).catch((e) => e);

  if (oracleDefinitionLookup instanceof ChainError && oracleDefinitionLookup.code === ErrorCode.NOT_FOUND) {
    // if the oracle is not defined, we don't charge a dynamic, gas based fee
    return galaFeeGate(ctx, {
      feeCode: FeeGateCodes.BridgeTokenOut,
      maxAcceptableFee: dto.maxAcceptableFee
    });
  } else if (oracleDefinitionLookup instanceof Error) {
    throw oracleDefinitionLookup;
  }

  const oracleDefinition: OracleDefinition = oracleDefinitionLookup;

  const oracleAssertion: OracleBridgeFeeAssertionDto | undefined = dto.destinationChainTxFee;

  if (oracleAssertion === undefined) {
    throw new ValidationFailedError(
      `Bridge Token Out Fee Gate requires a valid Oracle Assertion providing the ` +
        `estimated transaction fee for the destination chain. Provide a signed ` +
        `OracleBridgeFeeAssertionDto in the destinationChainTxFee property. `
    );
  }

  await oracleAssertion.validateOrReject().catch((e) => {
    throw new ValidationFailedError(
      `Bridge Token Out Fee Gate requires a valid Oracle Assertion providing the ` +
        `estimated transaction fee for the destination chain. Provided ` +
        `oracleAssertion DTO validation failed: ${e.message}`
    );
  });

  const assertionTimestamp: number = oracleAssertion.timestamp;

  const assertionExpirationTime: number = new Date(
    new Date(ctx.txUnixTime).getTime() - assertionExpirationLimit
  ).getTime();

  if (assertionTimestamp <= assertionExpirationTime) {
    throw new ValidationFailedError(
      `BridgeTokenOut to destination chain ${destinationChainId} requires ` +
        `an Oracle to calculate an appropriate transaction fee. ` +
        `Received expired assertion with timestamp: ${assertionTimestamp}. ` +
        `Conifigured ORACLE_ASSERTION_EXPIRATION: ${assertionExpirationLimit}, ` +
        `Calculated expiration time: ${assertionExpirationTime}. `
    );
  }

  const assertionFutureLimit: number = ctx.txUnixTime + assertionFutureSkewLimit;

  if (assertionTimestamp > assertionFutureLimit) {
    throw new ValidationFailedError(
      `BridgeTokenOut to destination chain ${destinationChainId} requires ` +
        `an Oracle assertion that is not dated in the future. ` +
        `Received assertion with timestamp: ${assertionTimestamp}, ` +
        `transaction time: ${ctx.txUnixTime}, ` +
        `allowed future skew: ${assertionFutureSkewLimit}. `
    );
  }

  // Enforce the assertion's own signed expiration deadline, which the fee gate
  // authenticates directly and so is not checked by the calling transaction.
  if (oracleAssertion.dtoExpiresAt !== undefined && oracleAssertion.dtoExpiresAt < ctx.txUnixTime) {
    throw new ExpiredError(
      `BridgeTokenOut to destination chain ${destinationChainId} received an Oracle Assertion ` +
        `that expired at ${new Date(oracleAssertion.dtoExpiresAt).toISOString()}. `
    );
  }

  // Require the assertion to carry its own cryptographic signature, so the
  // unsigned service-origin authentication mode cannot admit a service identity
  // that happens to be a listed oracle authority without a signature over the quote.
  if (oracleAssertion.signature === undefined && oracleAssertion.multisig === undefined) {
    throw new UnauthorizedError(
      `BridgeTokenOut to destination chain ${destinationChainId} requires an Oracle Assertion ` +
        `signed by a Bridge oracle authority. The provided OracleBridgeFeeAssertionDto must ` +
        `include a signature over the quoted transaction fee. `
    );
  }

  const identity = await authenticate(ctx, oracleAssertion, undefined);

  // The recovered signer must be a listed authority, and signingIdentity must be that signer's alias or eth address.
  const claimedIdentity = oracleAssertion.signingIdentity;
  const signerIds = [identity.alias, identity.ethAddress].filter((id): id is string => !!id);
  const signerIsAuthority = signerIds.some((id) => oracleDefinition.authorities.includes(id));
  const claimMatchesSigner = signerIds.includes(claimedIdentity);

  if (!signerIsAuthority || !claimMatchesSigner) {
    throw new UnauthorizedError(
      `BridgeTokenOut to destination chain ${destinationChainId} requires an assertion signed ` +
        `by a Bridge oracle authority, with signingIdentity matching the signer. ` +
        `Signer alias: ${identity.alias}, ethAddress: ${identity.ethAddress}, ` +
        `claimed signingIdentity: ${claimedIdentity}. ` +
        `Authorities: ${oracleDefinition.authorities.join(", ")}`
    );
  }

  assertOracleQuoteMatchesTransfer(oracleAssertion, dto);

  await assertBridgeRateMatchesFeeCurrency(ctx, oracleAssertion);

  const gasFeeQuantity: BigNumber = oracleAssertion.estimatedTotalTxFeeInGala;

  // standard GalaChain usage based fees optionally defined with FeeCodeDefinition(s)
  const { feeAmount, feeCodeDefinitions, selectedDefinition, cumulativeUses } =
    await writeUsageAndCalculateFeeAmount(ctx, {
      feeCode: FeeGateCodes.BridgeTokenOut,
      allowCustomAccelerationRateType: true
    });

  const individualUsageFee = feeAmount;

  const bridgeSpecificFeeDefinitions: FeeCodeDefinition[] = feeCodeDefinitions.filter((d) => {
    return (
      d.feeAccelerationRateType === FeeAccelerationRateType.Custom &&
      cumulativeUses.isGreaterThanOrEqualTo(d.feeThresholdUses)
    );
  });

  const txFeeAccelerationDefinition = bridgeSpecificFeeDefinitions.pop();

  const destinationChainTxFeeMultiplier: BigNumber =
    txFeeAccelerationDefinition !== undefined
      ? txFeeAccelerationDefinition.feeAccelerationRate
      : new BigNumber("1");

  // Quantize the gas fee conservatively by rounding away from zero, so a small but
  // positive product below half a base unit is charged the minimum base unit rather
  // than being discarded to zero.
  let paddedGasFeeQuantity = gasFeeQuantity
    .times(destinationChainTxFeeMultiplier)
    .decimalPlaces(FeeCodeDefinition.DECIMAL_PRECISION, BigNumber.ROUND_UP);

  // Keep the multiplied gas fee within the Custom definition's configured maximum, so a
  // positive maxQuantity bounds the charge the same way it does for the generic tiers.
  // A maxQuantity of zero means the component has no upper bound.
  const gasFeeCap = txFeeAccelerationDefinition?.maxQuantity;
  if (gasFeeCap !== undefined && gasFeeCap.isFinite() && gasFeeCap.isGreaterThan(0)) {
    // A cap stored before definitions were limited to the fee grid can be finer than the
    // padded fee; round it down to the grid so the capped fee stays representable.
    paddedGasFeeQuantity = BigNumber.minimum(
      paddedGasFeeQuantity,
      gasFeeCap.decimalPlaces(FeeCodeDefinition.DECIMAL_PRECISION, BigNumber.ROUND_DOWN)
    );
  }

  const combinedFeeTotal = paddedGasFeeQuantity.plus(individualUsageFee);

  assertFeeWithinMaxAcceptable(FeeGateCodes.BridgeTokenOut, combinedFeeTotal, dto.maxAcceptableFee);

  if (combinedFeeTotal.isGreaterThan(0)) {
    // Reject an assessed fee that carries more decimal places than the payment token supports,
    // before either payment path runs, so the cross-channel debit and the receipts settle the
    // one validated amount.
    const feeTokenDecimals = await fetchGalaFeeTokenDecimals(ctx);
    if (feeTokenDecimals !== undefined) {
      assertFeeTokenPrecision(
        `Assessed fee for fee code ${FeeGateCodes.BridgeTokenOut}`,
        combinedFeeTotal,
        feeTokenDecimals
      );
    }

    // Route by the tier the user actually reached: the selected usage tier when one
    // applies, otherwise the bridge-specific multiplier tier driving the padded gas fee.
    const routingDefinition = selectedDefinition ?? txFeeAccelerationDefinition;
    const isCrossChannelFee = routingDefinition?.isCrossChannel ?? false;

    if (isCrossChannelFee) {
      await payFeeFromCrossChannelAuthorization(ctx, {
        quantity: combinedFeeTotal,
        feeCode: FeeGateCodes.BridgeTokenOut
      });
    } else {
      await payFeeImmediatelyFromBalance(ctx, {
        quantity: combinedFeeTotal,
        feeCode: FeeGateCodes.BridgeTokenOut
      });
    }
  }

  const {
    galaExchangeRate,
    galaExchangeCrossRate,
    galaDecimals,
    bridgeToken,
    bridgeTokenIsNonFungible,
    estimatedTxFeeUnitsTotal,
    estimatedPricePerTxFeeUnit,
    estimatedTotalTxFeeInExternalToken,
    estimatedTotalTxFeeInGala,
    timestamp
  } = oracleAssertion;

  const txid = ctx.stub.getTxID();

  const bridgeFeeAssertionRecord = plainToInstance(OracleBridgeFeeAssertion, {
    oracle: KnownOracles.Bridge,
    signingIdentity: identity.alias,
    txid,
    galaDecimals,
    bridgeToken,
    bridgeTokenIsNonFungible,
    estimatedTxFeeUnitsTotal,
    estimatedPricePerTxFeeUnit,
    estimatedTotalTxFeeInExternalToken,
    estimatedTotalTxFeeInGala,
    timestamp
  });

  if (galaExchangeRate !== undefined) {
    bridgeFeeAssertionRecord.galaExchangeRate = await createValidChainObject(OraclePriceAssertion, {
      ...galaExchangeRate,
      txid
    });
  } else if (galaExchangeCrossRate !== undefined) {
    const baseTokenCrossRate: OraclePriceAssertion = await createValidChainObject(OraclePriceAssertion, {
      ...galaExchangeCrossRate.baseTokenCrossRate,
      txid
    });

    const quoteTokenCrossRate: OraclePriceAssertion = await createValidChainObject(OraclePriceAssertion, {
      ...galaExchangeCrossRate.quoteTokenCrossRate,
      txid
    });

    bridgeFeeAssertionRecord.galaExchangeCrossRate = await createValidChainObject(
      OraclePriceCrossRateAssertion,
      {
        ...galaExchangeCrossRate,
        baseTokenCrossRate,
        quoteTokenCrossRate,
        txid
      }
    );
  }

  await putChainObject(ctx, bridgeFeeAssertionRecord);
}

export async function transferTokenFeeGate(ctx: GalaChainContext, dto: TransferTokenDto) {
  return galaFeeGate(ctx, {
    feeCode: FeeGateCodes.TransferToken,
    maxAcceptableFee: dto.maxAcceptableFee
    // v1 fees requires only callingUser identities pay fees
    // uncomment below to require benefiting / initiating user to pay,
    // regardless of who executes the method
    // activeUser: dto.from ?? ctx.callingUser
  });
}

export async function galaSwapRequestFeeGate(ctx: GalaChainContext, dto: ChainCallDTO) {
  return galaFeeGate(ctx, {
    feeCode: FeeGateCodes.SwapTokenRequest,
    maxAcceptableFee: dto.maxAcceptableFee
  });
}

export async function galaSwapFillFeeGate(ctx: GalaChainContext, dto: FillTokenSwapDto) {
  return galaFeeGate(ctx, {
    feeCode: FeeGateCodes.SwapTokenFill,
    maxAcceptableFee: dto.maxAcceptableFee
  });
}

export async function galaSwapBatchFillFeeGate(ctx: GalaChainContext, dto: BatchFillTokenSwapDto) {
  const feeCode = FeeGateCodes.SwapTokenFill;

  if (await isFeeExempt(ctx, ctx.callingUser, feeCode)) {
    return;
  }

  let totalFee = new BigNumber("0");
  let selectedDefinition: FeeCodeDefinition | undefined;

  for (let i = 0; i < dto.swapDtos.length; i++) {
    const result = await writeUsageAndCalculateFeeAmount(ctx, { feeCode });
    totalFee = totalFee.plus(result.feeAmount);
    selectedDefinition = result.selectedDefinition ?? selectedDefinition;
  }

  assertFeeWithinMaxAcceptable(feeCode, totalFee, dto.maxAcceptableFee);

  if (totalFee.isGreaterThan("0")) {
    // Reject an assessed fee that carries more decimal places than the payment token supports,
    // before any payment path runs, matching the single-fill fee gate.
    const feeTokenDecimals = await fetchGalaFeeTokenDecimals(ctx);
    if (feeTokenDecimals !== undefined) {
      assertFeeTokenPrecision(`Assessed fee for fee code ${feeCode}`, totalFee, feeTokenDecimals);
    }

    const isCrossChannelFee = selectedDefinition?.isCrossChannel ?? false;

    if (isCrossChannelFee) {
      await payFeeFromCrossChannelAuthorization(ctx, { quantity: totalFee, feeCode });
    } else {
      await payFeeImmediatelyFromBalance(ctx, { quantity: totalFee, feeCode });
    }
  }
}

export async function nftCollectionAuthorizationFeeGate(
  ctx: GalaChainContext,
  dto: GrantNftCollectionAuthorizationDto
) {
  return galaFeeGate(ctx, {
    feeCode: FeeGateCodes.NftCollectionAuthorization,
    maxAcceptableFee: dto.maxAcceptableFee
  });
}

export async function createNftCollectionFeeGate(ctx: GalaChainContext, dto: CreateNftCollectionDto) {
  return galaFeeGate(ctx, {
    feeCode: FeeGateCodes.CreateNftCollection,
    maxAcceptableFee: dto.maxAcceptableFee
  });
}

export async function setTokenInstanceMetadataFeeGate(
  ctx: GalaChainContext,
  dto: SetTokenInstanceMetadataDto
) {
  const feeCode = FeeGateCodes.SetTokenInstanceMetadata;
  const entryCount = (dto.attributes?.length ?? 0) + (dto.customFields?.length ?? 0);

  // the fee scales with document size: each attribute and custom field adds one base fee
  // unit on top of the standard per-use charge, so total = tierFee + baseQuantity * entryCount.
  // The base unit is the lowest-threshold FeeCodeDefinition's baseQuantity, leaving
  // threshold-based acceleration to apply to the per-use portion only.
  let additionalFee: BigNumber | undefined;

  if (entryCount > 0) {
    const feeCodeDefinitions = await getObjectsByPartialCompositeKey(
      ctx,
      FeeCodeDefinition.INDEX_KEY,
      [feeCode],
      FeeCodeDefinition
    );

    feeCodeDefinitions.sort((a: FeeCodeDefinition, b: FeeCodeDefinition) => {
      return a.feeThresholdUses.minus(b.feeThresholdUses).toNumber();
    });

    const baseQuantity: BigNumber | undefined = feeCodeDefinitions[0]?.baseQuantity;

    if (baseQuantity !== undefined) {
      additionalFee = baseQuantity.multipliedBy(entryCount);
    }
  }

  return galaFeeGate(ctx, { feeCode, additionalFee, maxAcceptableFee: dto.maxAcceptableFee });
}

export async function simpleFeeGate(ctx: GalaChainContext, dto: ChainCallDTO) {
  // example quick implementation fee gate
  // no need to write FeeCodeDefinitions or lookup FeeCodeDefinition objects to calc amount
  // tradeoff is its not flexible to update or modify, and won't record usage
  const hardcodedPromotionalFee = new BigNumber("1");

  assertFeeWithinMaxAcceptable(FeeGateCodes.SimpleFee, hardcodedPromotionalFee, dto.maxAcceptableFee);

  await payFeeImmediatelyFromBalance(ctx, {
    feeCode: FeeGateCodes.SimpleFee,
    quantity: hardcodedPromotionalFee
  });
}

export interface IMintPreProcessing {
  tokenClass: TokenClassKey;
  owner: UserAlias;
  quantity: BigNumber;
  feeCode?: FeeGateCodes | undefined;
}

export async function mintPreProcessing(ctx: GalaChainContext, data: IMintPreProcessing) {
  const { tokenClass } = data;
  const { collection, category, type, additionalKey } = tokenClass;

  const mintConfiguration: TokenMintConfiguration | undefined = await fetchTokenMintConfiguration(ctx, {
    collection,
    category,
    type,
    additionalKey
  });

  if (!mintConfiguration) {
    return;
  }

  if (mintConfiguration.preMintBurn !== undefined) {
    await burnToMintProcessing(ctx, {
      ...data,
      burnConfiguration: mintConfiguration.preMintBurn,
      tokens: []
    });
  }
}

export interface ICombinedMintFees {
  feeCode: FeeGateCodes;
  tokenClass: TokenClassKey;
  quantity: BigNumber;
  owner: UserAlias;
  maxAcceptableFee?: BigNumber | undefined;
}

async function resolveMintAdditionalFee(
  ctx: GalaChainContext,
  tokenClass: TokenClassKey
): Promise<BigNumber | undefined> {
  const { collection, category, type, additionalKey } = tokenClass;
  const mintConfiguration: TokenMintConfiguration | undefined = await fetchTokenMintConfiguration(ctx, {
    collection,
    category,
    type,
    additionalKey
  });

  return mintConfiguration?.additionalFee?.flatFee;
}

export async function combinedMintFees(ctx: GalaChainContext, data: ICombinedMintFees): Promise<void> {
  const paymentErrors: PaymentRequiredError[] = [];

  await mintPreProcessing(ctx, data).catch((e) => {
    if (e instanceof ChainError && e.code === ErrorCode.PAYMENT_REQUIRED) {
      paymentErrors.push(e);
    } else {
      throw e;
    }
  });

  const additionalFeeInGala = await resolveMintAdditionalFee(ctx, data.tokenClass);

  await galaFeeGate(ctx, {
    feeCode: data.feeCode,
    // v1 fees requires only callingUser identities pay fees
    // uncomment below to require benefiting / initiating user to pay,
    // regardless of who executes the method
    // activeUser: dto.owner ?? ctx.callingUser,
    additionalFee: additionalFeeInGala,
    maxAcceptableFee: data.maxAcceptableFee
  }).catch((e) => {
    if (e instanceof ChainError && e.code === ErrorCode.PAYMENT_REQUIRED) {
      paymentErrors.push(e);
    } else {
      throw e;
    }
  });

  if (paymentErrors.length > 0) {
    throw new PaymentRequiredError(`Payment required: ${paymentErrors.length} fee payments to resolve`, {
      payments: paymentErrors
    });
  }
}

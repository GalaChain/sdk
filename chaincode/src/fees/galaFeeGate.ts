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
  ChainError,
  ChainObject,
  ErrorCode,
  FeeAccelerationRateType,
  FeeCodeDefinition,
  FeeExemption,
  FeeThresholdUses,
  ValidationFailedError
} from "@gala-chain/api";
import BigNumber from "bignumber.js";
import { plainToInstance } from "class-transformer";

import { GalaChainContext } from "../types";
import { getObjectByKey, getObjectsByPartialCompositeKey, putChainObject } from "../utils";
import { assertFeeTokenPrecision, fetchGalaFeeTokenDecimals } from "./galaFeeProperties";
import { payFeeFromCrossChannelAuthorization } from "./payFeeFromCrossChannelAuthorization";
import { payFeeImmediatelyFromBalance } from "./payFeeImmediatelyFromBalance";

export interface GalaFeeGateParams {
  feeCode: string;
  activeUser?: string | undefined;
  additionalFee?: BigNumber | undefined;
  // Custom fee acceleration tiers require a gate implementation that calculates them
  // directly (for example the bridge fee gate). Generic callers leave this unset so that
  // a Custom-only schedule is rejected instead of silently charging zero.
  allowCustomAccelerationRateType?: boolean | undefined;
  // Caller-approved maximum total fee for this operation. When set, the gate rejects the
  // transaction if the calculated fee exceeds it, so a schedule change cannot charge more
  // than the caller agreed to. Left unset accepts whatever the current schedule calculates.
  maxAcceptableFee?: BigNumber | undefined;
}

/**
 * Rejects a calculated fee that exceeds the caller-approved maximum, before any balance is
 * debited. A caller that omits `maxAcceptableFee` accepts the fee calculated from the
 * current schedule.
 */
export function assertFeeWithinMaxAcceptable(
  feeCode: string,
  feeAmount: BigNumber,
  maxAcceptableFee: BigNumber | undefined
): void {
  if (maxAcceptableFee !== undefined && feeAmount.isGreaterThan(maxAcceptableFee)) {
    throw new ValidationFailedError(
      `Calculated fee of ${feeAmount.toFixed()} for fee code ${feeCode} exceeds the maximum ` +
        `acceptable fee of ${maxAcceptableFee.toFixed()} specified for this operation.`
    );
  }
}

/**
 * Checks whether the given user is exempt from paying the provided fee code.
 * An exemption with no `limitedTo` list covers every fee code; otherwise it
 * only covers the listed codes.
 */
export async function isFeeExempt(ctx: GalaChainContext, user: string, feeCode: string): Promise<boolean> {
  const exemption: FeeExemption | ChainError = await getObjectByKey(
    ctx,
    FeeExemption,
    FeeExemption.getCompositeKeyFromParts(FeeExemption.INDEX_KEY, [user])
  ).catch((e) => ChainError.from(e));

  if (exemption instanceof ChainError && exemption.code !== ErrorCode.NOT_FOUND) {
    throw exemption;
  }

  if (exemption instanceof FeeExemption) {
    if (exemption.limitedTo === undefined || exemption.limitedTo?.includes(feeCode)) {
      return true;
    }
  }

  return false;
}

/**
 * A standardized, pre-defined Fee Gate designed to work with `FeeUsageThreshold`,
 * `FeeCodeDefinition`, and `FeeCodeDefintion.FeeAccelerationRateType` schemes to
 * increase fees for heavy, abusive, or denial-of-service level usage by individual
 * identities. Fees will increase by the defined acceleration rate as users hit
 * increasingly high usage thresholds defined by authoritative channel operators.
 *
 * @param ctx
 * @param data
 * @returns
 */
export async function galaFeeGate(ctx: GalaChainContext, data: GalaFeeGateParams) {
  const user = data.activeUser ?? ctx.callingUser;

  if (await isFeeExempt(ctx, user, data.feeCode)) {
    // user is exempt from this fee, end any further fee gate processing
    return;
  }

  const { feeAmount, selectedDefinition } = await writeUsageAndCalculateFeeAmount(ctx, data);

  assertFeeWithinMaxAcceptable(data.feeCode, feeAmount, data.maxAcceptableFee);

  if (feeAmount.isGreaterThan("0")) {
    // Reject an assessed fee that carries more decimal places than the payment token supports,
    // before any payment path runs. The immediate payment, cross-channel pending-balance debit,
    // receipts and usage accounting then all settle the one validated amount instead of each
    // path quantizing it differently.
    const feeTokenDecimals = await fetchGalaFeeTokenDecimals(ctx);
    if (feeTokenDecimals !== undefined) {
      assertFeeTokenPrecision(`Assessed fee for fee code ${data.feeCode}`, feeAmount, feeTokenDecimals);
    }

    const isCrossChannelFee = selectedDefinition?.isCrossChannel ?? false;

    if (isCrossChannelFee) {
      await payFeeFromCrossChannelAuthorization(ctx, { quantity: feeAmount, feeCode: data.feeCode });
    } else {
      await payFeeImmediatelyFromBalance(ctx, { quantity: feeAmount, feeCode: data.feeCode });
    }
  }
}

export interface FeeAmountAndUses {
  feeAmount: BigNumber;
  feeCodeDefinitions: FeeCodeDefinition[];
  selectedDefinition: FeeCodeDefinition | undefined;
  cumulativeUses: BigNumber;
}

export async function writeUsageAndCalculateFeeAmount(
  ctx: GalaChainContext,
  data: GalaFeeGateParams
): Promise<FeeAmountAndUses> {
  const user = data.activeUser ?? ctx.callingUser;
  const { feeCode } = data;

  const feeCodeDefinitions = await getObjectsByPartialCompositeKey(
    ctx,
    FeeCodeDefinition.INDEX_KEY,
    [feeCode],
    FeeCodeDefinition
  );

  feeCodeDefinitions.sort((a: FeeCodeDefinition, b: FeeCodeDefinition) => {
    return a.feeThresholdUses.minus(b.feeThresholdUses).toNumber();
  });

  const useThresholdChainKey = ChainObject.getCompositeKeyFromParts(FeeThresholdUses.INDEX_KEY, [
    feeCode,
    user
  ]);

  // Only a missing record is a legitimate first use. A read or parse failure is not proof of
  // absence, so propagate it instead of overwriting existing usage with a fresh zero record.
  const existingUseThreshold: FeeThresholdUses | ChainError = await getObjectByKey(
    ctx,
    FeeThresholdUses,
    useThresholdChainKey
  ).catch((e) => ChainError.from(e));

  if (existingUseThreshold instanceof ChainError && existingUseThreshold.code !== ErrorCode.NOT_FOUND) {
    throw existingUseThreshold;
  }

  const userFeeThresholdUses =
    (existingUseThreshold instanceof FeeThresholdUses ? existingUseThreshold : undefined) ??
    plainToInstance(FeeThresholdUses, {
      feeCode,
      user,
      cumulativeUses: new BigNumber("0"),
      cumulativeFeeQuantity: new BigNumber("0")
    });

  const { feeAmount, cumulativeUses, selectedDefinition } = incrementCumulativeUsesAndCalculateFee(
    feeCodeDefinitions,
    userFeeThresholdUses,
    data.allowCustomAccelerationRateType ?? false
  );

  const additionalFee: BigNumber = data.additionalFee ?? new BigNumber("0");
  const usageFeePlusAnyAdditionalFees = feeAmount.plus(additionalFee);

  const currentCumulativeFees = userFeeThresholdUses.cumulativeFeeQuantity.plus(
    usageFeePlusAnyAdditionalFees
  );

  userFeeThresholdUses.cumulativeUses = cumulativeUses;
  userFeeThresholdUses.cumulativeFeeQuantity = currentCumulativeFees;

  await putChainObject(ctx, userFeeThresholdUses);

  return { feeAmount: usageFeePlusAnyAdditionalFees, feeCodeDefinitions, selectedDefinition, cumulativeUses };
}

export interface cumulativeUsesAndFeeAmount {
  feeAmount: BigNumber;
  cumulativeUses: BigNumber;
  selectedDefinition: FeeCodeDefinition | undefined;
}

export function incrementCumulativeUsesAndCalculateFee(
  feeCodeDefinitions: FeeCodeDefinition[],
  userFeeThresholdUses: FeeThresholdUses,
  allowCustomAccelerationRateType = false
): cumulativeUsesAndFeeAmount {
  // for now, billing is more straightforward when this is issued once per use
  // future developments may see a need for multiple billings per transaction,
  // like a batch operation. Initial implementation requires the batch method to
  // call this once per use.
  // This 1) allows defining multiple FeeCodeDefinition objects for fees that increase as
  // usage threshold increases while 2) preventing the need to calculate "buckets" of
  // varying amounts for fees collected below
  const usageQuantity = new BigNumber("1");
  const cumulativeUses = userFeeThresholdUses.cumulativeUses.plus(usageQuantity);

  const { feeAmount, selectedDefinition } = calculateFeeAmountBasedOnAccelerationRateType(
    feeCodeDefinitions,
    cumulativeUses,
    allowCustomAccelerationRateType
  );

  return { feeAmount, cumulativeUses, selectedDefinition };
}

interface FeeAmountAndSelectedDefinition {
  feeAmount: BigNumber;
  selectedDefinition: FeeCodeDefinition | undefined;
}

function calculateFeeAmountBasedOnAccelerationRateType(
  feeCodeDefinitions: FeeCodeDefinition[],
  cumulativeUses: BigNumber,
  allowCustomAccelerationRateType = false
): FeeAmountAndSelectedDefinition {
  let feeAmount = new BigNumber("0");
  let maxQuantity: BigNumber | undefined;
  let selectedDefinition: FeeCodeDefinition | undefined;
  let skippedCustomTier: FeeCodeDefinition | undefined;

  for (let i = feeCodeDefinitions.length - 1; i >= 0; i--) {
    if (cumulativeUses.isLessThan(feeCodeDefinitions[i].feeThresholdUses)) {
      continue;
    }

    const billableCode: FeeCodeDefinition = feeCodeDefinitions[i];
    const chargeableUses = cumulativeUses.minus(billableCode.feeThresholdUses);

    switch (billableCode.feeAccelerationRateType) {
      case FeeAccelerationRateType.CuratorDefined:
      case FeeAccelerationRateType.Additive:
        feeAmount = billableCode.baseQuantity.plus(
          chargeableUses.multipliedBy(billableCode.feeAccelerationRate)
        ); // baseQuantity + (chargeableUses * feeAccelerationRate)
        break;
      case FeeAccelerationRateType.Multiplicative:
        // The use at the threshold is the first chargeable use, so each use costs one step more than
        // the previous one, starting from baseQuantity * feeAccelerationRate.
        feeAmount = billableCode.baseQuantity.multipliedBy(
          chargeableUses.plus(1).multipliedBy(billableCode.feeAccelerationRate)
        ); // baseQuantity * ((chargeableUses + 1) * feeAccelerationRate)
        feeAmount = feeAtThresholdOrBase(chargeableUses, billableCode.baseQuantity, feeAmount);
        break;
      case FeeAccelerationRateType.Exponential:
        if (billableCode.baseQuantity.isZero()) {
          // A zero base keeps the exponential fee at zero for any rate or use count. Handle it
          // here so a 0 * Infinity result is not produced and later mistaken for a non-finite
          // fee that gets charged the cap.
          feeAmount = new BigNumber("0");
        } else {
          // baseQuantity * feeAccelerationRate^chargeableUses, computed with BigNumber arithmetic
          // so a rate configured just above one keeps its configured growth instead of being
          // flattened to one by a native-number conversion.
          feeAmount = exponentialFee(
            billableCode.baseQuantity,
            billableCode.feeAccelerationRate,
            chargeableUses
          );
        }
        break;
      case FeeAccelerationRateType.Logarithmic: {
        // log(0) is not a fee. At the threshold, log the acceleration rate itself.
        const logArgument = chargeableUses.isZero()
          ? billableCode.feeAccelerationRate
          : chargeableUses.multipliedBy(billableCode.feeAccelerationRate);
        // Compute the logarithm without first converting the argument to a native number, whose
        // range is narrower than the argument's. A large but finite argument therefore yields its
        // real, modest logarithm instead of overflowing to a non-finite value that gets capped.
        const logValue = logArgument.isGreaterThan(0) ? naturalLogarithm(logArgument) : new BigNumber(0);
        feeAmount = BigNumber.maximum(billableCode.baseQuantity, billableCode.baseQuantity.plus(logValue));
        feeAmount = feeAtThresholdOrBase(chargeableUses, billableCode.baseQuantity, feeAmount);
        break;
      }
      case FeeAccelerationRateType.Custom:
        // Expect Custom FeeCodeDefinition rate accelerations to be calculated elsewhere. Keep
        // falling through to a lower non-Custom tier as before; only remember the first Custom
        // tier reached so that, if no such lower tier applies, the generic gate rejects the
        // Custom-only schedule instead of silently charging zero.
        if (!allowCustomAccelerationRateType && skippedCustomTier === undefined) {
          skippedCustomTier = billableCode;
        }
        continue;
      default:
        //feeAmount = feeAmount.plus(billableCode.baseQuantity);
        feeAmount = billableCode.baseQuantity.plus(
          chargeableUses.multipliedBy(billableCode.feeAccelerationRate)
        );
        break;
    }

    maxQuantity = billableCode.maxQuantity;
    selectedDefinition = billableCode;
    break;
  }

  if (selectedDefinition === undefined && skippedCustomTier !== undefined) {
    throw new ValidationFailedError(
      `FeeCodeDefinition for feeCode ${skippedCustomTier.feeCode} at threshold ` +
        `${skippedCustomTier.feeThresholdUses.toFixed()} uses Custom fee acceleration, which this ` +
        `fee gate does not calculate, and no lower tier applies. Custom fee acceleration requires a ` +
        `gate implementation that calculates it directly.`
    );
  }

  // Quantize the cap down to the supported fee precision. A cap configured with finer
  // precision would otherwise become the payable amount when it clamps the fee, leaving a
  // value that carries more decimals than the fee token supports and is rejected later.
  const positiveCap =
    maxQuantity?.isFinite() && maxQuantity.isGreaterThan(0)
      ? maxQuantity.decimalPlaces(FeeCodeDefinition.DECIMAL_PRECISION, BigNumber.ROUND_DOWN)
      : undefined;

  if (!feeAmount.isFinite()) {
    if (positiveCap === undefined) {
      throw new ValidationFailedError("Calculated fee is not a usable amount.");
    }
    feeAmount = positiveCap;
  } else if (feeAmount.isNegative()) {
    throw new ValidationFailedError("Calculated fee is not a usable amount.");
  } else if (positiveCap !== undefined) {
    feeAmount = BigNumber.minimum(feeAmount, positiveCap);
  }

  feeAmount = feeAmount.decimalPlaces(FeeCodeDefinition.DECIMAL_PRECISION);

  if (positiveCap !== undefined) {
    feeAmount = BigNumber.minimum(feeAmount, positiveCap);
  }

  return { feeAmount, selectedDefinition };
}

// Working precision for the repeated-squaring exponentiation below. The acceleration rate can
// differ from one only in a far decimal place (for example 1.00000000000000001). Converting it to
// a native number, as Math.pow requires, rounds that difference away and flattens the configured
// growth to nothing. Multiplying BigNumbers kept at 50 decimal places keeps a rate that close to
// one distinct from one and compounds its growth. 50 places is far more than the 8 decimals the
// fee is finally rounded to, so the retained precision never limits the result; truncating toward
// zero at each step keeps the running value from overcharging.
const EXPONENTIAL_WORKING_DECIMALS = 50;

// Largest integer exponent (chargeable use count) the exponentiation accepts. A larger count is
// treated as a non-finite result so the loop stays bounded; the existing cap handling then charges
// maxQuantity or rejects the fee, matching the uncapped-overflow behavior.
const EXPONENTIAL_MAX_EXPONENT = new BigNumber("1e9");

// Once the fee being built grows past this, it is already larger than any payable amount, so it
// is treated as a non-finite result instead of accumulating an ever-longer BigNumber. The cap
// handling then charges maxQuantity or rejects the fee. The bound applies to the fee itself, not
// to the rate's power alone, so a large rate applied to a small base keeps its exact value.
const EXPONENTIAL_MAX_FEE = new BigNumber("1e18");

function exponentialFee(baseQuantity: BigNumber, rate: BigNumber, exponent: BigNumber): BigNumber {
  // exponent (chargeableUses) is a non-negative integer, so baseQuantity * rate^exponent is
  // computed by repeated squaring over BigNumbers rather than native Math.pow.
  if (exponent.isGreaterThan(EXPONENTIAL_MAX_EXPONENT)) {
    return new BigNumber(Infinity);
  }

  // With a rate of at least one, a power that would already push the fee past the bound only
  // grows further, so stop there. A rate below one only shrinks the fee.
  const overflowed = (value: BigNumber): boolean =>
    !value.isFinite() || value.multipliedBy(baseQuantity).isGreaterThan(EXPONENTIAL_MAX_FEE);

  let result = new BigNumber("1");
  let base = rate;
  let remaining = exponent;

  while (remaining.isGreaterThan(0)) {
    if (!remaining.modulo(2).isZero()) {
      result = result.multipliedBy(base).decimalPlaces(EXPONENTIAL_WORKING_DECIMALS, BigNumber.ROUND_DOWN);
      if (overflowed(result)) {
        return new BigNumber(Infinity);
      }
    }

    remaining = remaining.dividedToIntegerBy(2);

    if (remaining.isGreaterThan(0)) {
      base = base.multipliedBy(base).decimalPlaces(EXPONENTIAL_WORKING_DECIMALS, BigNumber.ROUND_DOWN);
      if (overflowed(base)) {
        return new BigNumber(Infinity);
      }
    }
  }

  return baseQuantity.multipliedBy(result);
}

// Logarithms are computed in BigNumber at this many decimal places, far past the 8 decimals the
// fee is rounded to, so a value near a rounding boundary rounds the same way as the exact result.
const LogNumber = BigNumber.clone({ DECIMAL_PLACES: 60 });
const LOG_SERIES_EPSILON = new LogNumber("1e-60");

// ln(r) = 2 * atanh((r - 1) / (r + 1)) = 2 * (z + z^3/3 + z^5/5 + ...), which converges quickly
// for r close to one.
function lnNearOne(r: BigNumber.Value): BigNumber {
  const value = new LogNumber(r);
  const z = value.minus(1).dividedBy(value.plus(1));
  const zSquared = z.multipliedBy(z);
  let term = z;
  let sum = new LogNumber(0);
  for (let k = 0; term.abs().isGreaterThan(LOG_SERIES_EPSILON); k += 1) {
    sum = sum.plus(term.dividedBy(2 * k + 1));
    term = term.multipliedBy(zSquared).decimalPlaces(60, BigNumber.ROUND_DOWN);
  }
  return sum.multipliedBy(2);
}

const LN2 = lnNearOne(2);
const LN10 = LN2.multipliedBy(3).plus(lnNearOne("1.25"));

function naturalLogarithm(value: BigNumber): BigNumber {
  // ln(m * 10^e) = ln(m) + e * ln(10), and ln(m) = ln(m / 2^k) + k * ln(2) with m / 2^k close
  // to one, so the series above converges for any positive value.
  const exponent = value.e ?? 0;
  let mantissa = new LogNumber(value).shiftedBy(-exponent);
  let halvings = 0;
  while (mantissa.isGreaterThan("1.5")) {
    mantissa = mantissa.dividedBy(2);
    halvings += 1;
  }
  const result = lnNearOne(mantissa).plus(LN2.multipliedBy(halvings)).plus(LN10.multipliedBy(exponent));
  return new BigNumber(result);
}

function feeAtThresholdOrBase(
  chargeableUses: BigNumber,
  baseQuantity: BigNumber,
  feeAmount: BigNumber
): BigNumber {
  if (
    chargeableUses.isZero() &&
    baseQuantity.isGreaterThan(0) &&
    (!feeAmount.isFinite() || !feeAmount.isGreaterThan(0))
  ) {
    return baseQuantity;
  }

  return feeAmount;
}

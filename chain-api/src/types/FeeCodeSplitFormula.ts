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
import { BigNumber } from "bignumber.js";
import { Exclude, Type, plainToInstance } from "class-transformer";
import {
  ArrayMinSize,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateNested,
  ValidationArguments,
  ValidationOptions,
  registerDecorator
} from "class-validator";
import { JSONSchema } from "class-validator-jsonschema";

import { ChainKey } from "../utils";
import { ValidationFailedError } from "../utils";
import { BigNumberIsPositive, IsBigNumber, IsUserAlias } from "../validators";
import { ChainObject } from "./ChainObject";
import { UserAlias } from "./UserAlias";

@JSONSchema({
  description: "Define an address/identity to which a percentage of Fees should be transferred."
})
export class FeeCodeTransferPercentage extends ChainObject {
  @JSONSchema({
    description:
      "User identity / GalaChain address representing the address to which this " +
      "portion of the fee should be transferred."
  })
  @IsUserAlias()
  transferToUser: UserAlias;

  @JSONSchema({
    description:
      "A number between 0 and 1 that represents the percentage / proportion " +
      "of the total fee which should be transferred to the accompany user identity / address. " +
      "e.g 0.1 for '10%'. "
  })
  @IsNumber()
  @Min(0)
  @Max(1)
  transferPercentage: number;
}

// Sums of binary fractions such as ten shares of 0.1 are not exactly 1.
const PERCENTAGE_TOLERANCE = 1e-8;

function sumsToOne(burnPercentage: number, transferPercentages: FeeCodeTransferPercentage[]): boolean {
  const total = transferPercentages.reduce(
    (sum, t) => sum + Number(t?.transferPercentage),
    Number(burnPercentage)
  );
  return Math.abs(total - 1) <= PERCENTAGE_TOLERANCE;
}

// Validates burnPercentage and transferPercentages together as part of ordinary class-validator
// validation, so the aggregate-percentage rule holds for any caller that validates the object
// generically instead of separately calling validatePercentages(). Registered on the scalar
// burnPercentage field so it does not add a type reference to the generated transferPercentages
// array schema.
function PercentagesAddUpToOne(transferPercentagesProperty: string, validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string): void {
    registerDecorator({
      name: "percentagesAddUpToOne",
      target: object.constructor,
      propertyName,
      constraints: [transferPercentagesProperty],
      options: validationOptions,
      validator: {
        validate(value: unknown, args: ValidationArguments) {
          const [relatedPropertyName] = args.constraints;
          const transferPercentages = (args.object as Record<string, unknown>)[relatedPropertyName];
          if (!Array.isArray(transferPercentages)) {
            return true;
          }
          return sumsToOne(Number(value), transferPercentages as FeeCodeTransferPercentage[]);
        },
        defaultMessage(args: ValidationArguments) {
          const [relatedPropertyName] = args.constraints;
          const transferPercentages = ((args.object as Record<string, unknown>)[relatedPropertyName] ??
            []) as FeeCodeTransferPercentage[];
          const transferPercentagesStr = transferPercentages.map((t) => t?.transferPercentage).join(",");
          return (
            `${args.property} and ${relatedPropertyName} must add up to exactly 1.0. ` +
            `Received ${args.property} ${args.value} and ${relatedPropertyName} ${transferPercentagesStr}`
          );
        }
      }
    });
  };
}

export class FeeCodeTransferQuantity extends ChainObject {
  @IsNotEmpty()
  transferToUser: UserAlias;

  @IsNumber()
  @Min(0)
  @Max(1)
  transferPercentage: number;

  @IsBigNumber()
  @BigNumberIsPositive()
  transferQuantity: BigNumber;
}

export class FeeCodeSplitFormula extends ChainObject {
  public static INDEX_KEY = "GCFS";

  @ChainKey({ position: 0 })
  @IsString()
  @IsNotEmpty()
  public feeCode: string;

  @IsNumber()
  @Min(0)
  @Max(1)
  @PercentagesAddUpToOne("transferPercentages")
  public burnPercentage: number;

  @ArrayMinSize(0)
  @ValidateNested({ each: true })
  @Type(() => FeeCodeTransferPercentage)
  public transferPercentages: FeeCodeTransferPercentage[];

  @JSONSchema({
    description:
      "Present only in the response to DefineFeeSplitFormula when no FeeCodeDefinition exists yet " +
      "for feeCode. This formula will only apply when a fee is charged with exactly this feeCode; " +
      "a fee without a matching formula burns in full. Not persisted on chain."
  })
  @IsOptional()
  @IsString()
  public warning?: string;

  @Exclude()
  public calculateAmounts(
    totalFeeQuantity: BigNumber,
    tokenDecimals: number
  ): [BigNumber, FeeCodeTransferQuantity[]] {
    const burnPercentage = this.burnPercentage;
    const transferPercentages: FeeCodeTransferPercentage[] = this.transferPercentages;
    const transferQuantities: FeeCodeTransferQuantity[] = [];

    // Reject a fee that carries more decimal places than the payment token supports.
    // Silently rounding it here would make the distributed amounts sum to less than the
    // assessed quantity recorded by the caller.
    const feeDecimalPlaces = totalFeeQuantity.decimalPlaces() ?? 0;
    if (feeDecimalPlaces > tokenDecimals) {
      throw new ValidationFailedError(
        `FeeCodeSplitFormula cannot split a fee quantity with more decimal places than the ` +
          `payment token supports. Received ${totalFeeQuantity.toFixed()} with ` +
          `${feeDecimalPlaces} decimal places for a token with ${tokenDecimals} decimals.`
      );
    }

    // Largest-remainder apportionment: give burn and every recipient their floored share of
    // the total token units first, then hand out the leftover units one at a time to the
    // shares with the largest fractional remainder. This keeps the split proportional to the
    // configured percentages regardless of recipient order, instead of letting whichever share
    // is processed first keep its rounding gain at the expense of whichever is processed last.
    const smallestUnit = new BigNumber(10).pow(-tokenDecimals);
    const totalUnits = totalFeeQuantity.decimalPlaces(tokenDecimals).dividedBy(smallestUnit);

    // The declared percentages are only required to sum to 1 within PERCENTAGE_TOLERANCE, so
    // scale them to an exact unit sum here. Without this, a declared total that is merely close
    // to 1 would carry its residual drift into every recipient's share instead of just absorbing
    // it as floating-point noise. The scaling is done in BigNumber so percentages that already
    // sum to exactly 1 stay exact (their binary-float sum would otherwise inflate every share
    // above the fee).
    const declaredPercentages = [burnPercentage, ...transferPercentages.map((t) => t.transferPercentage)];
    const totalDeclaredPercentage = declaredPercentages.reduce(
      (sum, percentage) => sum.plus(percentage),
      new BigNumber(0)
    );

    const shares = declaredPercentages.map((percentage) => {
      const exactUnits = totalUnits.times(percentage).dividedBy(totalDeclaredPercentage);
      const flooredUnits = exactUnits.decimalPlaces(0, BigNumber.ROUND_DOWN);
      return { units: flooredUnits, remainder: exactUnits.minus(flooredUnits) };
    });

    let leftoverUnits = totalUnits.minus(
      shares.reduce((sum, share) => sum.plus(share.units), new BigNumber(0))
    );

    const distributionOrder = shares
      .map((_, index) => index)
      .sort((a, b) => shares[b].remainder.comparedTo(shares[a].remainder) || a - b);

    for (const index of distributionOrder) {
      if (!leftoverUnits.isGreaterThan(0)) {
        break;
      }
      shares[index].units = shares[index].units.plus(1);
      leftoverUnits = leftoverUnits.minus(1);
    }

    const [burnShare, ...transferShares] = shares;

    for (let i = 0; i < transferPercentages.length; i++) {
      const transferQuantity = transferShares[i].units.times(smallestUnit);

      // A zero or rounded-to-zero share has no funds to move. Omitting it keeps every
      // dispatched record positive, matching FeeCodeTransferQuantity's invariant, and avoids
      // triggering a no-op transfer against the recipient.
      if (transferQuantity.isZero()) {
        continue;
      }

      transferQuantities.push(
        plainToInstance(FeeCodeTransferQuantity, {
          transferToUser: transferPercentages[i].transferToUser,
          transferPercentage: transferPercentages[i].transferPercentage,
          transferQuantity
        })
      );
    }

    const burnQuantity = burnShare.units.times(smallestUnit);

    return [burnQuantity, transferQuantities];
  }

  @Exclude()
  public async validatePercentages(): Promise<FeeCodeSplitFormula> {
    if (!sumsToOne(this.burnPercentage, this.transferPercentages)) {
      const transferPercentages = this.transferPercentages.map((t) => t.transferPercentage);
      const percentageTotal = transferPercentages.reduce((sum, p) => sum + p, this.burnPercentage);
      throw new ValidationFailedError(
        `FeeCodeSplitFormula's burnPercentage and transferPercentages must add up to exactly 1.0. ` +
          `Calculated ${percentageTotal} from burnPercentage ${this.burnPercentage} and ` +
          `transferPercentages ${transferPercentages.join(",")}`
      );
    }

    return this;
  }
}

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

/**
 * extendedFeeGateProcessing.ts
 *
 * Additional code that can be incorporated into either
 * entrance or exit fee gates.
 */
import {
  BurnToMintConfiguration,
  FeeGateCodes,
  PaymentRequiredError,
  TokenClass,
  TokenClassKey,
  TokenInstance,
  TokenInstanceKey,
  UserAlias,
  createValidDTO
} from "@gala-chain/api";
import BigNumber from "bignumber.js";

import { burnTokens } from "../burns";
import { GalaChainContext } from "../types";
import { getObjectByKey } from "../utils";
import { userExemptFromFees } from "./userExemptFromFees";

export interface IBurnToMintProcessing {
  tokenClass: TokenClassKey;
  tokens: TokenInstanceKey[];
  owner: UserAlias;
  quantity: BigNumber;
  feeCode?: FeeGateCodes | undefined;
  burnConfiguration: BurnToMintConfiguration;
}

export function percentageOfQuantity(
  quantity: BigNumber,
  percentage: BigNumber.Value,
  decimals: number
): BigNumber {
  const share = quantity.times(percentage).decimalPlaces(decimals, BigNumber.ROUND_DOWN);
  const rate = new BigNumber(percentage);
  if (!quantity.isGreaterThan(0) || !rate.isGreaterThan(0) || share.isGreaterThan(0)) {
    return share;
  }

  const unit = new BigNumber(1).shiftedBy(-decimals);
  return BigNumber.minimum(quantity, unit);
}

/**
 * @description
 *
 * Supplemental or extended processing for a mint operation.
 * Burn some percentage of the mint quantity in conjunction
 * with the mint. Can be used as either
 * a pre-mint or a post-mint operation.
 *
 * @param ctx
 * @param data
 * @returns
 */
export async function burnToMintProcessing(
  ctx: GalaChainContext,
  data: IBurnToMintProcessing
): Promise<BigNumber> {
  const { tokenClass, tokens, owner, quantity, feeCode, burnConfiguration } = data;
  const { collection, category, type, additionalKey } = tokenClass;

  const burnPercentage = burnConfiguration.burnPercentage;

  if (feeCode) {
    const exemption = await userExemptFromFees(ctx, { user: owner, feeCode: feeCode });

    if (exemption) {
      return new BigNumber(0);
    }
  }

  const tokenClassEntry: TokenClass = await getObjectByKey(
    ctx,
    TokenClass,
    TokenClass.getCompositeKeyFromParts(TokenClass.INDEX_KEY, [collection, category, type, additionalKey])
  );

  const mintQuantityToBurn = percentageOfQuantity(quantity, burnPercentage, tokenClassEntry.decimals);

  // Only support burn-on-mint postprocessing for fungibles, initially.
  // One could implement this for NFTs by slicing a trailing subset of the
  // array of TokenInstanceKeys equal in length to the percentage and
  // burning those individual instances,
  // if one were so inclined.
  if (tokenClassEntry.isNonFungible) {
    ctx.logger.info(
      `burnToMintProcessing called for NFT token with tokens array of length ${tokens.length}. ` +
        `feeCode ${feeCode} and TokenMintConfiguration for TokenClass ` +
        `${[collection, category, type, additionalKey].join("|")} defined, however ` +
        `burnToMintProcessing does not yet support NFT post-mint or pre-mint burns.`
    );

    return new BigNumber(0);
  } else {
    const instance = TokenInstance.FUNGIBLE_TOKEN_INSTANCE;

    const token: TokenInstanceKey = await createValidDTO(TokenInstanceKey, {
      collection,
      category,
      type,
      additionalKey,
      instance
    });

    // Only bypass the burn allowance check when the mint recipient is the
    // calling user, who consents to burning their own balance. Burning a
    // different recipient's balance requires that recipient's Burn authority.
    const selfOwned = owner === ctx.callingUser;

    await burnTokens(ctx, {
      owner,
      toBurn: [{ tokenInstanceKey: token, quantity: mintQuantityToBurn }],
      preValidated: selfOwned
    }).catch((e) => {
      throw new PaymentRequiredError(
        `burnToMintProcessing failure for ${token.toStringKey()}: ${e.message}`,
        { paymentToken: token, paymentQuantity: mintQuantityToBurn }
      );
    });

    return mintQuantityToBurn;
  }
}

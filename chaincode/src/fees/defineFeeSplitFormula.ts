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
import { FeeCodeDefinition, FeeCodeSplitFormula, FeeCodeSplitFormulaDto, UserAlias } from "@gala-chain/api";
import { plainToClass as plainToInstance } from "class-transformer";

import { resolveUserAlias } from "../services";
import { GalaChainContext } from "../types";
import { putChainObject } from "../utils";

export async function defineFeeSplitFormula(
  ctx: GalaChainContext,
  dto: FeeCodeSplitFormulaDto
): Promise<FeeCodeSplitFormula> {
  const { feeCode, burnPercentage, transferPercentages } = dto;

  // Resolve each recipient to the alias used by normal balance operations, so a
  // settled share lands on the same identity the recipient authenticates and
  // queries under instead of a divergent, unreachable key.
  const resolvedTransferPercentages: { transferToUser: UserAlias; transferPercentage: number }[] = [];
  for (const transfer of transferPercentages) {
    resolvedTransferPercentages.push({
      transferToUser: await resolveUserAlias(ctx, transfer.transferToUser),
      transferPercentage: transfer.transferPercentage
    });
  }

  const splitFormula = plainToInstance(FeeCodeSplitFormula, {
    feeCode,
    burnPercentage,
    transferPercentages: resolvedTransferPercentages
  });

  await splitFormula.validate();

  await splitFormula.validatePercentages();

  // todo: consider an additional security validation that:
  //   a) look up Fee currency token class ($GALA),
  //   b) if found, verify calling user is a token authority
  //   c) if not found, proceed without a token authority check.
  // this may or may not be too restrictive. Using this logic could add an extra security check in the
  // assets channel, while still giving cross-channel fee curators freedom to define their own fee terms.

  await putChainObject(ctx, splitFormula);

  // Fabric rejects writes in a transaction that ran a paginated query, so check for
  // a definition with a plain range read and stop at the first match.
  const definitions = ctx.stub.getCachedStateByPartialCompositeKey(FeeCodeDefinition.INDEX_KEY, [feeCode]);
  let hasDefinition = false;
  for await (const definition of definitions) {
    hasDefinition = definition !== undefined;
    break;
  }

  if (!hasDefinition) {
    const warning =
      `No FeeCodeDefinition exists yet for feeCode ${feeCode}. This split formula will only apply ` +
      `when a fee is charged with exactly this feeCode; a fee without a matching formula burns in full.`;
    ctx.logger.warn(warning);
    splitFormula.warning = warning;
  }

  return splitFormula;
}

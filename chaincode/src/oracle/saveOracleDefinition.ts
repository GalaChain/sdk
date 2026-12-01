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
  ErrorCode,
  OracleDefinition,
  UnauthorizedError,
  ValidationFailedError,
  isValidSystemUser
} from "@gala-chain/api";
import { plainToInstance } from "class-transformer";

import { PublicKeyService } from "../services/PublicKeyService";
import { resolveUserAlias } from "../services/resolveUserAlias";
import { GalaChainContext } from "../types";
import { getObjectByKey, putChainObject } from "../utils";

export interface IOracleDefinition {
  name: string;
  authorities?: string[];
}

const curatorOrgMsp = process.env.CURATOR_ORG_MSP ?? "CuratorOrg";

export async function saveOracleDefinition(
  ctx: GalaChainContext,
  data: IOracleDefinition
): Promise<OracleDefinition> {
  const existingOracle = await getObjectByKey(
    ctx,
    OracleDefinition,
    OracleDefinition.getCompositeKeyFromParts(OracleDefinition.INDEX_KEY, [data.name])
  ).catch((e) => {
    const chainError = ChainError.from(e);
    if (chainError.matches(ErrorCode.NOT_FOUND)) {
      return undefined;
    } else {
      throw chainError;
    }
  });

  if (ctx.clientIdentity.getMSPID() !== curatorOrgMsp) {
    if (!existingOracle || !existingOracle.authorities.includes(ctx.callingUser)) {
      throw new UnauthorizedError(
        `CallingUser ${ctx.callingUser} is not authorized to create or update ` +
          `Oracle ${data.name}. ` +
          `${existingOracle ? "Authorities: " + existingOracle.authorities.join(", ") : ""}`
      );
    }
  }

  if (data.authorities === undefined) {
    data.authorities = [ctx.callingUser];
  }

  if (
    !Array.isArray(data.authorities) ||
    data.authorities.length === 0 ||
    data.authorities.some((authority) => typeof authority !== "string" || authority.length === 0)
  ) {
    throw new ValidationFailedError("authorities must be an array of non-empty strings");
  }

  data.authorities = await Promise.all(
    data.authorities.map(async (authority) => {
      const alias = await resolveUserAlias(ctx, authority);

      if (isValidSystemUser(alias)) {
        throw new ValidationFailedError(
          `Oracle authority cannot be the reserved system alias: ${alias}. ` +
            `No identity can authenticate as this alias, so it can never sign an assertion.`,
          { authority: alias }
        );
      }

      if (alias.startsWith("eth|") || alias.startsWith("service|")) {
        return alias;
      }

      const [publicKey, profile] = await Promise.all([
        PublicKeyService.getPublicKey(ctx, alias),
        PublicKeyService.getUserProfile(ctx, alias)
      ]);
      if (publicKey === undefined && profile?.alias !== alias) {
        throw new ValidationFailedError(`Oracle authority is not registered: ${alias}`, {
          authority: alias
        });
      }
      return alias;
    })
  );

  const oracle = plainToInstance(OracleDefinition, {
    name: data.name,
    authorities: data.authorities
  });

  await putChainObject(ctx, oracle);

  return oracle;
}

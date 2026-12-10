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
import { ChainCallDTO, ForbiddenError, RuntimeError, UnauthorizedError, UserRole } from "@gala-chain/api";

import { GalaChainContext } from "../types";

export class MissingRoleError extends UnauthorizedError {
  constructor(callingUser: string, callingUserRoles: string[] | undefined, allowedRoles: string[]) {
    const message =
      `User ${callingUser} does not have one of required roles: ` +
      `${allowedRoles.join(", ")} (has: ${callingUserRoles?.join(", ") || "no roles"})`;
    super(message, { callingUser, callingUserRoles, allowedRoles });
  }
}

export class OrganizationNotAllowedError extends ForbiddenError {
  constructor(userMsp: string, allowedOrgsMSPs: string[]) {
    const message =
      `Members of organization ${userMsp} do not have sufficient permissions.` +
      ` Required one of [${allowedOrgsMSPs?.join(", ")}].`;
    super(message, { userMsp, allowedOrgsMSPs });
  }
}

export class ChaincodeNotAllowedError extends ForbiddenError {
  constructor(chaincode: string, allowedChaincodes: string[]) {
    const message =
      `Chaincode ${chaincode} is not allowed to access this method. ` +
      `Required one of [${allowedChaincodes.join(", ")}].`;
    super(message, { chaincode, allowedChaincodes });
  }
}

// Parse the role-based access flag strictly so a malformed value fails on load
// instead of silently selecting organization-based authorization. Peers that
// read a different value would otherwise authorize the same proposal differently.
export function parseUseRoleBasedAuth(): boolean {
  const value = process.env.USE_RBAC?.trim();
  if (value === undefined || value === "" || value === "false") {
    return false;
  }
  if (value === "true") {
    return true;
  }
  throw new RuntimeError(
    `Unsupported USE_RBAC value ${value}. Expected true or false, or leave it unset to disable role-based access.`,
    { useRbac: value }
  );
}

export const useRoleBasedAuth = parseUseRoleBasedAuth();

export const curatorOrgMsp = process.env.CURATOR_ORG_MSP?.trim() ?? "CuratorOrg";

const registarOrgsFromEnv = process.env.REGISTRAR_ORG_MSPS?.split(",").map((o) => o.trim());
export const registrarOrgMsps = registarOrgsFromEnv ?? [curatorOrgMsp];

export const requireCuratorAuth = useRoleBasedAuth
  ? { allowedRoles: [UserRole.CURATOR] }
  : { allowedOrgs: [curatorOrgMsp] };

export const requireRegistrarAuth = useRoleBasedAuth
  ? { allowedRoles: [UserRole.REGISTRAR] }
  : { allowedOrgs: registrarOrgMsps };

export function ensureOrganizationIsAllowed(ctx: GalaChainContext, allowedOrgsMSPs: string[] | undefined) {
  const userMsp: string = ctx.clientIdentity.getMSPID();
  const isAllowed = (allowedOrgsMSPs || []).some((o) => o === userMsp);

  if (!isAllowed) {
    throw new OrganizationNotAllowedError(userMsp, allowedOrgsMSPs ?? []);
  }
}

export function ensureCorrectMethodIsUsed(ctx: GalaChainContext, dto: ChainCallDTO | undefined) {
  const signed = !!dto?.signature || (dto?.multisig?.length ?? 0) > 0;

  if (!signed && !ctx.isMultisig && !dto?.dtoOperation) {
    return;
  }

  const { fullOperationId } = ctx.operationCtx;

  // A dry run is unsigned by construction, so there is no signed operation to bind. Keep the
  // simulated multisig metadata without requiring an operation name a real signed call would carry.
  if ((ctx.isMultisig || signed) && !dto?.dtoOperation && !ctx.isDryRun) {
    const msg = ctx.isMultisig
      ? `DTO operation is not provided. Please provide the operation name that is used for multisig. Expected: ${fullOperationId}`
      : `DTO operation is not provided. Signed requests must include dtoOperation. Expected: ${fullOperationId}`;
    throw new UnauthorizedError(msg);
  }

  if (!dto?.dtoOperation) {
    return;
  }

  if (dto.dtoOperation !== fullOperationId) {
    const msg = `The dto was signed to call ${dto.dtoOperation} operation, but the current operation is ${fullOperationId}.`;
    throw new UnauthorizedError(msg);
  }
}

export async function ensureRoleIsAllowed(ctx: GalaChainContext, allowedRoles: string[]) {
  const hasRole = allowedRoles.some((role) => ctx.callingUserRoles?.includes(role));
  if (!hasRole) {
    const callingUser = await (async () => ctx.callingUser)().catch(() => "anonymous");
    throw new MissingRoleError(callingUser, ctx.callingUserRoles, allowedRoles);
  }
}

export function ensureChaincodeIsAllowed(chaincode: string, allowedChaincodes: string[]) {
  if (!allowedChaincodes.includes(chaincode)) {
    throw new ChaincodeNotAllowedError(chaincode, allowedChaincodes);
  }
}

export interface AuthorizeOptions {
  allowedOrgs?: string[];
  allowedRoles?: string[];
  allowedOriginChaincodes?: string[];
  quorum?: number;
}

export async function authorize(
  ctx: GalaChainContext,
  options: AuthorizeOptions,
  dto: ChainCallDTO | undefined
) {
  return ctx.otel.send(
    "auth.authorize",
    {
      "gala.auth.has_allowed_orgs": !!options.allowedOrgs?.length,
      "gala.auth.has_allowed_roles": !!options.allowedRoles?.length,
      "gala.auth.has_allowed_origin_chaincodes": !!options.allowedOriginChaincodes?.length
    },
    async () => {
      // Origin-chaincode authorization applies only to a service identity resolved from the signed
      // proposal. An unsigned call has no caller, so it continues to the ordinary checks below.
      if (
        options.allowedOriginChaincodes?.length &&
        ctx.hasCallingUser &&
        ctx.callingUser.startsWith("service|")
      ) {
        const callingChaincode = ctx.callingUser.slice(8);
        ensureChaincodeIsAllowed(callingChaincode, options.allowedOriginChaincodes);
        return;
      }

      ensureCorrectMethodIsUsed(ctx, dto);

      if (options.allowedOrgs) {
        ensureOrganizationIsAllowed(ctx, options.allowedOrgs);
      }

      if (options.allowedRoles) {
        await ensureRoleIsAllowed(ctx, options.allowedRoles);
      }
    }
  );
}

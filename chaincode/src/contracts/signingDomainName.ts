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
  ChainCallDTO,
  DEV_SIGNING_DOMAIN,
  MAINNET_SIGNING_DOMAIN,
  RuntimeError,
  STAGE_SIGNING_DOMAIN,
  UnauthorizedError
} from "@gala-chain/api";

export function expectedSigningDomainName(): string {
  const network = process.env.GC_NETWORK?.trim();
  if (network === "MNT") {
    return MAINNET_SIGNING_DOMAIN;
  }
  if (network === "STG") {
    return STAGE_SIGNING_DOMAIN;
  }
  if (network === undefined || network === "" || network === "DEV") {
    return DEV_SIGNING_DOMAIN;
  }
  throw new RuntimeError(
    `Unsupported GC_NETWORK value ${network}. Expected one of MNT, STG, DEV, or leave it unset for development.`,
    { network }
  );
}

function isEip712(dto: ChainCallDTO): boolean {
  return (
    dto.domain !== undefined &&
    dto.domain !== null &&
    typeof dto.domain === "object" &&
    !Array.isArray(dto.domain) &&
    dto.types !== undefined &&
    dto.types !== null &&
    typeof dto.types === "object" &&
    !Array.isArray(dto.types)
  );
}

function nameOrNone(name: unknown): string {
  return typeof name === "string" && name.length > 0 ? name : "none";
}

/**
 * Every signature must name this deployment's signing domain. An EIP-712 signature names
 * it in domain.name, and domain.chainId stays the Ethereum network the wallet is connected
 * to. Any other signature names it in the signed domainName field. Mainnet also accepts
 * a signature without domainName, so payloads signed before the field existed keep working.
 */
export function assertSigningDomainName(dto: ChainCallDTO): void {
  const expected = expectedSigningDomainName();
  const typedData = isEip712(dto);

  if (typedData) {
    const name = (dto.domain as Record<string, unknown>).name;
    if (name !== expected) {
      const received = nameOrNone(name);
      throw new UnauthorizedError(
        `EIP-712 domain name must be ${expected} for this deployment. Received ${received}.`,
        { expected, received }
      );
    }
  }

  const domainName = dto.domainName;
  if (domainName === undefined && (typedData || expected === MAINNET_SIGNING_DOMAIN)) {
    return;
  }
  if (domainName !== expected) {
    const received = nameOrNone(domainName);
    throw new UnauthorizedError(
      `Signed domainName must be ${expected} for this deployment. Received ${received}. ` +
        "Clients add it when signing with GC_NETWORK set to this deployment's network.",
      { expected, received }
    );
  }
}

/**
 * A new-key proof is verified without the outer EIP-712 domain, so an outer typed signature
 * naming this deployment does not show that the new key approved it. The proof must name
 * the deployment itself in its signed domainName; as for other signatures, mainnet also
 * accepts a proof without domainName.
 */
export function assertNewKeyProofSigningDomainName(dto: object): void {
  const expected = expectedSigningDomainName();
  const domainName = (dto as { domainName?: unknown }).domainName;
  if (domainName === undefined && expected === MAINNET_SIGNING_DOMAIN) {
    return;
  }
  if (domainName !== expected) {
    const received = nameOrNone(domainName);
    throw new UnauthorizedError(
      `The new-key proof must name ${expected} in its signed domainName. Received ${received}. ` +
        "Create the proof with GC_NETWORK set to this deployment's network.",
      { expected, received }
    );
  }
}

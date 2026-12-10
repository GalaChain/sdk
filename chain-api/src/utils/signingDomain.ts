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

/** Signing domain names. EIP-712 signatures use them as domain.name, other signatures as domainName. */
export const MAINNET_SIGNING_DOMAIN = "GalaChain";
export const STAGE_SIGNING_DOMAIN = "GalaChainStage";
export const DEV_SIGNING_DOMAIN = "GalaChainDev";

function configuredNetwork(): string | undefined {
  if (typeof process === "undefined" || process.env === undefined) {
    return undefined;
  }
  const network = process.env.GC_NETWORK?.trim();
  return network === "" ? undefined : network;
}

/**
 * Domain name a signing process stamps on a DTO that is not signed as EIP-712 typed data.
 * GC_NETWORK=STG gives GalaChainStage and GC_NETWORK=DEV gives GalaChainDev. Mainnet, or
 * no GC_NETWORK, stamps nothing, so mainnet payloads stay as they were. GC_NETWORK=MNT
 * selects the GalaChain mainnet signing domain and is meant only for GalaChain mainnet; any
 * other production deployment must not set it to MNT, because signatures made for one
 * deployment are accepted by every deployment with the same signing domain.
 */
export function signingDomainNameToStamp(): string | undefined {
  const network = configuredNetwork();
  if (network === "STG") {
    return STAGE_SIGNING_DOMAIN;
  }
  if (network === "DEV") {
    return DEV_SIGNING_DOMAIN;
  }
  return undefined;
}

function isTypedDataEnvelope(record: Record<string, unknown>): boolean {
  const isObject = (value: unknown) => value !== null && typeof value === "object" && !Array.isArray(value);
  return isObject(record.domain) && isObject(record.types);
}

function carriesApproval(record: Record<string, unknown>): boolean {
  const nonEmptyString = (value: unknown) => typeof value === "string" && value.length > 0;
  return (
    nonEmptyString(record.signature) ||
    nonEmptyString(record.publicKeySignature) ||
    (Array.isArray(record.multisig) && record.multisig.length > 0)
  );
}

/**
 * Adds the configured domainName to a payload before it is signed, using the same EIP-712
 * envelope check as verification. An EIP-712 payload names its deployment in domain.name,
 * so it gets no domainName, except when preparing a new-key proof: the proof does not cover
 * the outer domain, so it must name the deployment itself. A payload that already carries a
 * signature or proof made without the required domainName is rejected rather than changed,
 * because changing it would leave that approval over different bytes.
 */
export function prepareSigningDomainName(
  record: Record<string, unknown>,
  options: { forNewKeyProof?: boolean } = {}
): void {
  const domainName = signingDomainNameToStamp();
  if (domainName === undefined || record.domainName !== undefined) {
    return;
  }
  if (isTypedDataEnvelope(record) && !options.forNewKeyProof) {
    return;
  }
  if (carriesApproval(record)) {
    throw new Error(
      `GC_NETWORK requires "domainName": "${domainName}", but this payload already carries a ` +
        "signature or new-key proof created without it. Add domainName before creating the first " +
        "signature or proof, then sign again."
    );
  }
  record.domainName = domainName;
}

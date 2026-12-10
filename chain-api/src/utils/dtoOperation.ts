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

export interface DtoOperationParts {
  channel?: string;
  chaincode?: string;
  contract?: string;
}

/**
 * Rejects a channel, chaincode, or contract component that contains one of the
 * characters used to join the parts of an operation name. The target components
 * are joined with "_" and separated from the method with ":", so a component
 * that itself contains one of these characters would make the operation name
 * ambiguous and let distinct targets share the same name. A component left
 * `undefined` is skipped. The same rule is enforced on chain where the operation
 * name is rebuilt, so both sides stay consistent.
 */
export function assertSeparatorFreeOperationParts(parts: DtoOperationParts): void {
  for (const [label, part] of [
    ["channel", parts.channel],
    ["chaincode", parts.chaincode],
    ["contract", parts.contract]
  ] as const) {
    if (part !== undefined && (part.includes("_") || part.includes(":"))) {
      throw new Error(
        `Cannot build an operation name: ${label} "${part}" must not contain "_" or ":". ` +
          "These characters separate the target components of an operation name."
      );
    }
  }
}

/**
 * Rejects a resolved "Contract:Method" name that does not split into exactly one contract and
 * one method. A contract or method containing ":" (or a contract containing "_") would let
 * distinct contract and method pairs, such as "A:B" + "C" and "A" + "B:C", share one
 * operation name.
 */
export function assertCanonicalOperationMethod(methodName: string): void {
  const parts = methodName.split(":");
  if (parts.length !== 2 || parts[0].length === 0 || parts[1].length === 0) {
    throw new Error(
      `Cannot build an operation name: "${methodName}" must be exactly one contract and one method ` +
        'joined by ":", and neither may contain ":".'
    );
  }
  assertSeparatorFreeOperationParts({ contract: parts[0] });
}

export function configuredDtoOperation(
  parts: DtoOperationParts | undefined,
  method: string
): string | undefined {
  const channel = parts?.channel?.trim() ?? "";
  const chaincode = parts?.chaincode?.trim() ?? "";
  const contract = parts?.contract?.trim() ?? "";
  const name = method.trim();
  if (channel.length === 0 || chaincode.length === 0 || contract.length === 0 || name.length === 0) {
    return undefined;
  }
  assertSeparatorFreeOperationParts({ channel, chaincode, contract });
  return `${channel}_${chaincode}_${contract}:${name}`;
}

/**
 * True when a payload already carries cryptographic material: a signature,
 * a multisig set, or a public key proof. Stamping an operation onto such a
 * payload would change the signed message and leave that material covering a
 * different message.
 */
export function hasApproval(value: unknown): boolean {
  if (value === null || typeof value !== "object") {
    return false;
  }
  const record = value as { signature?: unknown; multisig?: unknown; publicKeySignature?: unknown };
  if (typeof record.signature === "string" && record.signature.length > 0) {
    return true;
  }
  if (typeof record.publicKeySignature === "string" && record.publicKeySignature.length > 0) {
    return true;
  }
  return Array.isArray(record.multisig) && record.multisig.length > 0;
}

/**
 * Adds dtoOperation before a payload is signed.
 * A payload that already carries cryptographic material is left unchanged.
 * A payload whose dtoOperation already matches the derived operation is left unchanged.
 * A payload whose dtoOperation conflicts with the derived operation is rejected.
 */
export function withDtoOperation<T>(payload: T, operation: string | undefined): T {
  if (operation === undefined || payload === null || typeof payload !== "object") {
    return payload;
  }
  const record = payload as { dtoOperation?: unknown };
  if (typeof record.dtoOperation === "string" && record.dtoOperation.length > 0) {
    if (record.dtoOperation !== operation) {
      throw new Error(
        `The payload's dtoOperation "${record.dtoOperation}" does not match the requested ` +
          `method's operation "${operation}". A prefilled operation that differs from the ` +
          `target method is not signed. Remove dtoOperation from the payload, or call the ` +
          `method it names.`
      );
    }
    return payload;
  }
  if (hasApproval(payload)) {
    return payload;
  }
  return { ...(payload as object), dtoOperation: operation } as T;
}

/**
 * Stamps dtoOperation onto a payload that is about to be signed, and rejects
 * the request when no operation can be derived. A signed payload without an
 * operation is rejected by the chain, so the caller is stopped locally before
 * the wallet is asked to approve it.
 *
 * A payload that already names an operation, or that already carries
 * cryptographic material, is returned unchanged.
 */
export function requireDtoOperation<T>(payload: T, operation: string | undefined): T {
  const stamped = withDtoOperation(payload, operation);
  if (hasApproval(stamped)) {
    return stamped;
  }
  const record = stamped as { dtoOperation?: unknown } | null;
  if (record !== null && typeof record.dtoOperation === "string" && record.dtoOperation.length > 0) {
    return stamped;
  }
  throw new Error(
    "Cannot sign without an operation. Set channel, chaincode, and contract on the " +
      "client, or set dtoOperation on the payload before signing."
  );
}

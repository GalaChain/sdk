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
import { configuredDtoOperation, requireDtoOperation, signatures } from "@gala-chain/api";
import { instanceToPlain } from "class-transformer";
import { TypedDataEncoder, TypedDataField, ethers } from "ethers";

import { CustomClient, GalaChainProviderOptions } from "../GalaChainClient";
import {
  calculatePersonalSignPrefix,
  recoverPublicKeyFromPersonalSign,
  rethrowSigningError
} from "../helpers";
import { SigningType } from "../types";
import { ethereumToGalaChainAddress, generateEIP712Types, valueForTypedDataSigning } from "../utils";

export class SigningClient extends CustomClient {
  get ethereumAddress(): string {
    return this.wallet.address;
  }

  get galaChainAddress() {
    return ethereumToGalaChainAddress(this.wallet.address);
  }

  async getPublicKey(): Promise<{ publicKey: string; recoveredAddress: string }> {
    return recoverPublicKeyFromPersonalSign((message) => this.wallet.signMessage(message));
  }

  private wallet: ethers.Wallet;

  constructor(privateKey: string, options?: GalaChainProviderOptions) {
    super(options);
    this.wallet = new ethers.Wallet(privateKey);
  }

  public async sign<U extends object>(
    method: string,
    payload: U,
    signingType: SigningType = this.options?.signingType ?? SigningType.SIGN_TYPED_DATA
  ): Promise<U & { signature?: string; multisig?: string[]; prefix?: string }> {
    try {
      const canonical = instanceToPlain(payload) as U;
      const stamped = requireDtoOperation(canonical, configuredDtoOperation(this.operationParts(), method));
      const record = stamped as U & Record<string, unknown>;
      const existing = existingSignatures(record);

      if (existing.length > 0) {
        assertMultisigReady(record);
        return withRestoredTrace(record, await this.appendSignature(record, existing)) as U & {
          signature?: string;
          multisig?: string[];
          prefix?: string;
        };
      }

      const message = omitVerificationMetadata(record);

      if (signingType === SigningType.SIGN_TYPED_DATA) {
        const body = omitTypedData(message);
        const domain = this.eip712Domain();
        const types = generateEIP712Types(method, body);
        const prefix = calculatePersonalSignPrefix(body);
        const prefixedPayload = { ...body, prefix };

        const signature = await this.wallet.signTypedData(
          domain,
          types,
          valueForTypedDataSigning(types, method, prefixedPayload)
        );
        return withRestoredTrace(record, { ...prefixedPayload, signature, types, domain }) as U & {
          signature?: string;
          multisig?: string[];
          prefix?: string;
        };
      } else if (signingType === SigningType.PERSONAL_SIGN) {
        const body = this.withSigningDomainName(omitTypedData(message));
        const personalMessage = signatures.personalSignMessage(body);
        const personalPrefix = calculatePersonalSignPrefix(body);
        const signature = await this.wallet.signMessage(personalMessage);
        return withRestoredTrace(record, { ...body, prefix: personalPrefix, signature }) as U & {
          signature?: string;
          multisig?: string[];
          prefix?: string;
        };
      } else {
        throw new Error("Unsupported signing type");
      }
    } catch (error: unknown) {
      rethrowSigningError(error);
    }
  }

  /**
   * Adds a signature to a payload that other signers already signed. Every signature
   * is checked against the same types, domain and prefix, so they are reused as they are.
   */
  private async appendSignature(
    record: Record<string, unknown>,
    existing: string[]
  ): Promise<Record<string, unknown>> {
    const { types, domain, prefix } = record;
    const body = omitTypedData(omitVerificationMetadata(record));

    if (isRecord(types) && isRecord(domain)) {
      const { EIP712Domain: _eip712Domain, ...messageTypes } = types as Record<string, TypedDataField[]>;
      const primaryType = TypedDataEncoder.getPrimaryType(messageTypes);
      const signature = await this.wallet.signTypedData(
        domain,
        messageTypes,
        valueForTypedDataSigning(messageTypes, primaryType, body)
      );
      return {
        ...body,
        ...(prefix !== undefined ? { prefix } : {}),
        types: messageTypes,
        domain,
        multisig: [...existing, signature]
      };
    }

    if (types === undefined && domain === undefined && typeof prefix === "string") {
      if (prefix !== calculatePersonalSignPrefix(body)) {
        throw new Error(
          "Cannot add a signature: the existing signatures use a prefix a personal sign does not produce"
        );
      }
      const signature = await this.wallet.signMessage(signatures.personalSignMessage(body));
      return { ...body, prefix, multisig: [...existing, signature] };
    }

    throw new Error(
      "Cannot add a signature: the payload must carry the EIP-712 types and domain, " +
        "or the personal sign prefix, used by the existing signatures"
    );
  }
}

function withRestoredTrace<T extends object>(source: Record<string, unknown>, result: T): T {
  return source.trace !== undefined ? ({ ...result, trace: source.trace } as T) : result;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function existingSignatures(payload: object): string[] {
  const record = payload as { signature?: unknown; multisig?: unknown };
  if (Array.isArray(record.multisig) && record.multisig.length > 0) {
    return record.multisig.filter((item): item is string => typeof item === "string" && item.length > 0);
  }
  if (typeof record.signature === "string" && record.signature.length > 0) {
    return [record.signature];
  }
  return [];
}

function assertMultisigReady(payload: object): void {
  const record = payload as {
    signerAddress?: unknown;
    dtoOperation?: unknown;
    dtoExpiresAt?: unknown;
    signerPublicKey?: unknown;
  };
  if (!record.signerAddress) {
    throw new Error("signerAddress is required for multisignature DTOs");
  }
  if (!record.dtoOperation) {
    throw new Error("dtoOperation is required for multisignature DTOs");
  }
  if (!record.dtoExpiresAt) {
    throw new Error("dtoExpiresAt is required for multisignature DTOs");
  }
  if (record.signerPublicKey) {
    throw new Error("signerPublicKey is not allowed for multisignature DTOs");
  }
}

function omitTypedData<T extends object>(payload: T): Omit<T, "domain" | "types"> {
  const {
    domain: _domain,
    types: _types,
    ...message
  } = payload as T & {
    domain?: unknown;
    types?: unknown;
  };
  return message;
}

function omitVerificationMetadata<T extends object>(
  payload: T
): Omit<T, "signature" | "multisig" | "trace" | "prefix"> {
  const {
    signature: _signature,
    multisig: _multisig,
    trace: _trace,
    prefix: _prefix,
    ...message
  } = payload as T & {
    signature?: unknown;
    multisig?: unknown;
    trace?: unknown;
    prefix?: unknown;
  };
  return message;
}

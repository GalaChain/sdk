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
import { configuredDtoOperation, hasApproval } from "@gala-chain/api";

import { ChainClient, ChainUser, UserAlias } from "../generic";

type Signable<T> = {
  signed(privateKey: string, useDer?: boolean): T;
  withOperation(operation: string): T;
  dtoOperation?: string;
};

export interface ChainUserAPI {
  identityKey: UserAlias;
  publicKey: string;
  ethAddress: string;
  sign<T extends { signed(privateKey: string, useDer?: boolean): T }>(dto: T, useDer?: boolean): T;
  signFor<T extends Signable<T>>(method: string, dto: T, useDer?: boolean): T;
  signInPlace<T extends { sign(privateKey: string, useDer?: boolean): void }>(dto: T, useDer?: boolean): T;
}

export function buildChainUserAPI(user: ChainUser): (c: ChainClient) => ChainUserAPI {
  return (client): ChainUserAPI => ({
    identityKey: user.identityKey,
    publicKey: user.publicKey,
    ethAddress: user.ethAddress,
    sign: (dto, useDer) => user.sign(dto, useDer),
    signFor: (method, dto, useDer) => {
      const operation = configuredDtoOperation(client.contractConfig, method);
      const operationAlreadySet = typeof dto.dtoOperation === "string" && dto.dtoOperation.length > 0;
      if (operation !== undefined && operationAlreadySet && dto.dtoOperation !== operation) {
        throw new Error(
          `The payload's dtoOperation "${dto.dtoOperation}" does not match the requested ` +
            `method's operation "${operation}". A prefilled operation that differs from the ` +
            `target method is not signed. Remove dtoOperation from the payload, or call the ` +
            `method it names.`
        );
      }
      if (operation !== undefined && !operationAlreadySet && hasNewKeyProof(dto)) {
        throw new Error(
          `The new-key proof does not cover dtoOperation. Set dtoOperation to ${operation} ` +
            "before creating the new-key proof."
        );
      }
      if (operation === undefined || operationAlreadySet || hasApproval(dto)) {
        return user.sign(dto, useDer);
      }
      return user.sign(dto.withOperation(operation), useDer);
    },
    signInPlace: (dto, useDer) => user.signInPlace(dto, useDer)
  });
}

/**
 * A new-key proof covers the whole payload, so dtoOperation cannot be added once it exists.
 */
function hasNewKeyProof(dto: object): boolean {
  const proof = (dto as { publicKeySignature?: unknown }).publicKeySignature;
  return typeof proof === "string" && proof.length > 0;
}

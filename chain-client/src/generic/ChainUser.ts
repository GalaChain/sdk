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
import { genKeyPair, getEthAddress, getPublicKey, normalizePrivateKey } from "./keys";
import { UserAlias } from "./types";

export class ChainUser {
  readonly #privateKey: string;
  public readonly prefix: string;
  public readonly name: string;
  public readonly identityKey: UserAlias;
  public readonly ethAddress: string;
  public readonly publicKey: string;

  constructor(config: { name?: string; privateKey: string }) {
    // Keep a single canonical 32-byte representation so identity derivation and
    // the signing helpers below use the exact same key bytes.
    this.#privateKey = normalizePrivateKey(config.privateKey).toString("hex");
    this.publicKey = getPublicKey(this.#privateKey);
    this.ethAddress = getEthAddress(this.publicKey);

    if (config.name === undefined) {
      this.prefix = "eth";
      this.name = this.ethAddress;
    } else {
      const name = config.name.startsWith("client|") ? config.name.slice("client|".length) : config.name;
      if (name.length === 0 || name.includes("|")) {
        throw new Error(`Invalid user alias: ${config.name}`);
      }
      this.prefix = "client";
      this.name = name;
    }

    this.identityKey = `${this.prefix}|${this.name}` as UserAlias;
  }

  public static withRandomKeys(name?: string): ChainUser {
    return new ChainUser({ ...genKeyPair(), name });
  }

  public sign<T extends { signed(privateKey: string, useDer?: boolean): T }>(dto: T, useDer = false): T {
    return dto.signed(this.#privateKey, useDer);
  }

  public signInPlace<T extends { sign(privateKey: string, useDer?: boolean): void }>(
    dto: T,
    useDer = false
  ): T {
    dto.sign(this.#privateKey, useDer);
    return dto;
  }

  public signPublicKey<T extends { withPublicKeySignedBy(privateKey: string): T }>(dto: T): T {
    return dto.withPublicKeySignedBy(this.#privateKey);
  }
}

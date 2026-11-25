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
import { Args } from "@oclif/core";

import * as secp from "@noble/secp256k1";
import { stat, unlink, writeFile } from "node:fs/promises";

import BaseCommand from "../../base-command";
import { warnIfWindows } from "../../galachain-utils";

export default class Keygen extends BaseCommand<typeof Keygen> {
  static override description =
    `Generate a Public / Private key signing pair for Chain DTO (Data Transfer Object) signatures. ` +
    `Uses ${"`@noble/secp256k1`"} npm library under-the-hood. ` +
    `Always handle private keys with the utmost care. ` +
    `On Windows, file permissions are not restricted automatically; keep the private key file in a ` +
    `location only the current user can read (for example inside the user profile).`;

  static override examples = ["galachain keygen data/user1"];

  static override args = {
    file: Args.string({
      required: true,
      char: "f",
      description:
        'Output file path for private key. Public key will be written alongside it with ".pub" suffix. '
    })
  };

  public async run(): Promise<void> {
    const { args } = await this.parse(Keygen);

    const privateKey = secp.utils.bytesToHex(secp.utils.randomPrivateKey());
    const publicKey = secp.utils.bytesToHex(secp.getPublicKey(privateKey));

    const file: string = args.file as string;
    const publicKeyFile = `${file}.pub`;

    await this.ensureKeyFileAbsent(file);
    await this.ensureKeyFileAbsent(publicKeyFile);

    this.log(`Writing keys to ${file}`);

    this.log(`public key... ${publicKeyFile}`);
    await writeFile(publicKeyFile, publicKey.toString(), { flag: "wx" });

    this.log(`private key... ${file}`);
    try {
      await writeFile(file, privateKey.toString(), { mode: 0o600, flag: "wx" });
      warnIfWindows();
    } catch (e) {
      await unlink(publicKeyFile).catch(() => undefined);
      if ((e as NodeJS.ErrnoException).code === "EEXIST") {
        this.error(`Refusing to overwrite existing key file: ${file}`, { exit: 1 });
      }
      throw e;
    }
  }

  private async ensureKeyFileAbsent(file: string): Promise<void> {
    try {
      await stat(file);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") {
        return;
      }
      throw e;
    }

    this.error(`Refusing to overwrite existing key file: ${file}`, { exit: 1 });
  }
}

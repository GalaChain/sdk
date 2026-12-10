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
import { Flags } from "@oclif/core";

import { Fablo } from "fablo";
import fs from "fs";
import path from "path";

import BaseCommand from "../../base-command";
import { defaultFabloRoot } from "../../consts";
import { execSyncStdio } from "../../exec-sync";

export default class NetworkPrune extends BaseCommand<typeof NetworkPrune> {
  static override aliases = ["network:prune"];

  static override description = "Removes the network entirely.";

  static override examples = ["galachain network:prune -r=./dir-target-netowrk"];

  static override flags = {
    fabloRoot: Flags.string({
      char: "r",
      description: `Root directory of target network. By default '${defaultFabloRoot}' is used.`,
      default: defaultFabloRoot
    })
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(NetworkPrune);

    const fabloRoot = getFabloRoot(flags.fabloRoot);
    if (fabloRoot === undefined) {
      this.exit();
    }

    const shutdownErrors = await pruneNetwork(fabloRoot);

    if (shutdownErrors.length > 0) {
      this.error(
        `${shutdownErrors.length} shutdown step(s) failed, so the network was not pruned and its files ` +
          "were kept for a retry. See warnings above for details, then run network:prune again.",
        { exit: 1 }
      );
    }
  }
}

class ShutdownIncompleteError extends Error {}

// Fablo prune deletes the generated network files, including the environment the service
// shutdown scripts read. Prune only once every service is down, so a failed shutdown can be
// retried with the same command.
export async function pruneNetwork(fabloRoot: string): Promise<unknown[]> {
  let shutdownErrors: unknown[] = [];

  try {
    await Fablo.directory(fabloRoot)
      .then(() => {
        shutdownErrors = downNetworkServices(fabloRoot);
        if (shutdownErrors.length > 0) {
          throw new ShutdownIncompleteError();
        }
      })
      .execute("prune");
  } catch (e) {
    if (!(e instanceof ShutdownIncompleteError)) {
      throw e;
    }
  }

  return shutdownErrors;
}

export function downNetworkServices(fabloRoot: string): unknown[] {
  const errors: unknown[] = [];

  try {
    // Down ops-api
    execSyncStdio(`cd "${fabloRoot}/ops-api" && ./ops-api.sh down`);
  } catch (e) {
    console.warn(e);
    errors.push(e);
  }
  try {
    // Down browser-api
    execSyncStdio(`cd "${fabloRoot}/browser-api" && ./browser-api-compose.sh down`);
  } catch (e) {
    console.warn(e);
    errors.push(e);
  }

  return errors;
}

function getFabloRoot(fabloDir: string): string | undefined {
  // SECURITY: Allowlist validation to prevent command injection
  // Only alphanumeric, hyphen, underscore, dot, and forward slash allowed
  const allowedPathChars = /^[a-zA-Z0-9._/-]+$/;
  if (!allowedPathChars.test(fabloDir)) {
    console.error(
      `Error: Path "${fabloDir}" contains invalid characters. ` +
        `Only alphanumeric characters, hyphens (-), underscores (_), dots (.), and forward slashes (/) are allowed.`
    );
    return undefined;
  }

  if (fs.existsSync(fabloDir)) {
    return path.resolve(fabloDir);
  } else {
    console.warn(`Directory '${fabloDir}' does not exist.`);
    return undefined;
  }
}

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
import { Fablo } from "fablo";

import { execSyncStdio } from "../../exec-sync";
import { downNetworkServices, pruneNetwork } from "./index";

jest.mock("../../exec-sync");
jest.mock("fablo", () => ({ Fablo: { directory: jest.fn() } }));

const execSyncStdioMock = execSyncStdio as jest.Mock;

describe("downNetworkServices", () => {
  beforeEach(() => {
    execSyncStdioMock.mockReset();
  });

  it("returns no errors when both shutdown steps succeed", () => {
    // Given
    execSyncStdioMock.mockImplementation(() => undefined);

    // When
    const errors = downNetworkServices("/tmp/network-root");

    // Then
    expect(errors).toEqual([]);
    expect(execSyncStdioMock).toHaveBeenCalledTimes(2);
  });

  it("still attempts browser-api shutdown and reports the failure when ops-api shutdown fails", () => {
    // Given
    const opsApiError = new Error("ops-api down failed");
    execSyncStdioMock.mockImplementation((cmd: string) => {
      if (cmd.includes("ops-api")) {
        throw opsApiError;
      }
    });

    // When
    const errors = downNetworkServices("/tmp/network-root");

    // Then
    expect(execSyncStdioMock).toHaveBeenCalledTimes(2);
    expect(errors).toEqual([opsApiError]);
  });

  it("collects errors from both shutdown steps when both fail", () => {
    // Given
    const opsApiError = new Error("ops-api down failed");
    const browserApiError = new Error("browser-api down failed");
    execSyncStdioMock.mockImplementation((cmd: string) => {
      if (cmd.includes("ops-api")) {
        throw opsApiError;
      }
      if (cmd.includes("browser-api")) {
        throw browserApiError;
      }
    });

    // When
    const errors = downNetworkServices("/tmp/network-root");

    // Then
    expect(errors).toEqual([opsApiError, browserApiError]);
  });
});

describe("pruneNetwork", () => {
  const executedCommands: string[] = [];

  beforeEach(() => {
    execSyncStdioMock.mockReset();
    executedCommands.length = 0;
    (Fablo.directory as jest.Mock).mockImplementation(() => {
      let inProgress: Promise<unknown> = Promise.resolve();
      const chain = {
        then(fn: () => unknown) {
          inProgress = inProgress.then(fn);
          return chain;
        },
        execute(command: string) {
          return inProgress.then(() => executedCommands.push(command));
        }
      };
      return chain;
    });
  });

  it("prunes the network once every service is down", async () => {
    // Given
    execSyncStdioMock.mockImplementation(() => undefined);

    // When
    const errors = await pruneNetwork("/tmp/network-root");

    // Then
    expect(errors).toEqual([]);
    expect(executedCommands).toEqual(["prune"]);
  });

  it("keeps the network files when a service shutdown fails, so prune can be retried", async () => {
    // Given
    const opsApiError = new Error("ops-api down failed");
    execSyncStdioMock.mockImplementation((cmd: string) => {
      if (cmd.includes("ops-api")) {
        throw opsApiError;
      }
    });

    // When
    const errors = await pruneNetwork("/tmp/network-root");

    // Then
    expect(errors).toEqual([opsApiError]);
    expect(executedCommands).toEqual([]);
  });
});

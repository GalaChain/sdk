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
import axios from "axios";

import { axiosGetResponse, axiosPostResponse, consts, execSyncMock } from "../../__test__/data";
import Register, { formatDeveloperPublicKeys } from "./index";

jest.setTimeout(10000);

jest.mock("fs", () => {
  const actual = jest.requireActual("fs") as typeof import("fs");
  const nodePath = jest.requireActual("path") as typeof import("path");
  const developerKey =
    "04815c06dda6a0e8e9753a67aa638c2aa02e01f7b1d06b8ae5b7570c49f8d8cb894f6f8fda3beed896d1ea70ab54ad069e19d8fdbf7125f9fc23ee6109e2ac38ec\n";
  const isDeveloperKey = (target: unknown) => String(target).endsWith("gc-dev-key.pub");

  return {
    ...actual,
    readdirSync: jest.fn((target: string, options?: never) => {
      if (String(target).endsWith(`${nodePath.sep}keys`) || String(target).endsWith("/keys")) {
        return ["gc-dev-key.pub"];
      }
      return actual.readdirSync(target, options);
    }),
    lstatSync: jest.fn((target: string, options?: never) => {
      if (isDeveloperKey(target)) {
        return { isFile: () => true, isDirectory: () => false };
      }
      return actual.lstatSync(target, options);
    }),
    readFileSync: jest.fn((target: string, options?: never) => {
      if (isDeveloperKey(target)) {
        return developerKey;
      }
      return actual.readFileSync(target, options);
    })
  };
});

jest.mock("../../exec-sync", () => ({
  execSync(cmd: string) {
    return execSyncMock(cmd);
  },
  execFileSync(command: string, args: string[]) {
    // Reconstruct command string for the mock
    return execSyncMock(`${command} ${args.join(" ")}`);
  }
}));

jest.mock("axios");
axios.post = jest.fn().mockResolvedValue(axiosPostResponse);
axios.get = jest.fn().mockResolvedValue(axiosGetResponse);

let stdOut: string[] = [];
let logSpy: jest.SpyInstance;
let writeSpy: jest.SpyInstance;

beforeEach(() => {
  process.env.DEV_PRIVATE_KEY = consts.developerPrivateKey;
  process.env.CHAINCODE_ADMIN_PUBLIC_KEY = consts.chaincodeAdminPublicKey;

  // Capture both console.log and process.stdout.write
  logSpy = jest.spyOn(console, "log").mockImplementation((v) => {
    stdOut.push(v?.toString() || "");
  });

  writeSpy = jest.spyOn(process.stdout, "write").mockImplementation((v) => {
    stdOut.push(v?.toString() || "");
    return true;
  });
});

afterEach(() => {
  jest.clearAllMocks();
  logSpy.mockRestore();
  writeSpy.mockRestore();

  console.log("[Captured stdOut:]\n", stdOut.join("\n"));
  stdOut = [];

  process.env.DEV_PRIVATE_KEY = undefined;
  process.env.CHAINCODE_ADMIN_PUBLIC_KEY = undefined;
});

it("should register a chaincode", async () => {
  // When
  await Register.run(["--no-prompt"]);

  // Then
  const expectedLines = [
    "Registering chaincode on GalaChain TNT network...",
    `Chaincode name:`,
    consts.chaincodeName,
    `Chaincode admin public key:`,
    consts.chaincodeAdminPublicKey,
    `Developer public keys:`,
    "gc-dev-key.pub:",
    `Chaincode ${consts.chaincodeName} has been registered:`,
    '"network": "TNT"',
    `"chaincode": "${consts.chaincodeName}"`,
    '"status": "CC_TEST_STATUS"'
  ];

  const fullOutput = stdOut.join("\n");

  expectedLines.forEach((line) => {
    expect(fullOutput).toContain(line);
  });
});

it("reports the operation ID when the registration request fails", async () => {
  // Given
  let submittedOperationId = "";
  const originalPost = axios.post;
  axios.post = jest.fn().mockImplementation((_url, body) => {
    submittedOperationId = body.operationId;
    return Promise.reject({ message: "Network Error" });
  });

  try {
    // When
    let thrown: Error | undefined;
    try {
      await Register.run(["--no-prompt"]);
    } catch (error) {
      thrown = error as Error;
    }

    // Then
    expect(submittedOperationId).toBeTruthy();
    expect(thrown?.message).toContain(`(operation ID: ${submittedOperationId})`);
    expect(stdOut.join("\n")).toContain(`Operation ID: ${submittedOperationId}`);
  } finally {
    axios.post = originalPost;
  }
});

describe("formatDeveloperPublicKeys", () => {
  it("shows terminal control characters in a key file name as inert escapes", () => {
    // Given
    const info = [
      {
        fileName: "gc-dev-key\u001b[2K\r\u009b1A\u202egnp.pub",
        address: "eth|0000000000000000000000000000000000000001",
        publicKey: "04abcd"
      }
    ];

    // When
    const output = formatDeveloperPublicKeys(info);

    // Then
    expect(output).toEqual(
      "    gc-dev-key\\u001b[2K\\u000d\\u009b1A\\u202egnp.pub: eth|0000000000000000000000000000000000000001\n      04abcd"
    );
  });
});

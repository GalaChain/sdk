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
import { consts } from "./__test__/data";

let repoDigests: string[] = [];
let imageId: unknown = consts.imageDigest;
let capturedTimeouts: (number | undefined)[] = [];
let capturedCommands: string[][] = [];
let failContractNames = false;

jest.mock("./exec-sync", () => ({
  execFileSync(command: string, args: string[], timeoutMs?: number) {
    capturedTimeouts.push(timeoutMs);
    capturedCommands.push([command, ...args]);
    const cmd = `${command} ${args.join(" ")}`;
    if (cmd.includes("docker inspect")) {
      return JSON.stringify([
        {
          Id: imageId,
          RepoDigests: repoDigests,
          Os: "linux",
          Architecture: "amd64"
        }
      ]);
    }
    if (cmd.includes("get-contract-names")) {
      if (failContractNames) {
        throw new Error("spawnSync docker ETIMEDOUT");
      }
      return JSON.stringify([{ contractName: "TestContract" }]);
    }
    if (cmd.startsWith("docker rm")) {
      return "";
    }
    throw new Error(`Non-mocked command: ${cmd}`);
  }
}));

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { getChaincodeImageInfo } = require("./galachain-utils");

describe("registry digest matching", () => {
  it("matches a familiar Docker Hub digest for a fully qualified tag", () => {
    // Given
    repoDigests = [`example@${consts.imageDigest}`];

    // When
    const info = getChaincodeImageInfo("docker.io/library/example:1");

    // Then
    expect(info.imageDigest).toBe(consts.imageDigest);
  });

  it("matches a fully qualified digest for a familiar tag", () => {
    // Given
    repoDigests = [`docker.io/library/example@${consts.imageDigest}`];

    // When
    const info = getChaincodeImageInfo("example:1");

    // Then
    expect(info.imageDigest).toBe(consts.imageDigest);
  });

  it("keeps matching an exact repository spelling", () => {
    // Given
    repoDigests = [`some/image-name@${consts.imageDigest}`];

    // When
    const info = getChaincodeImageInfo("some/image-name:1d");

    // Then
    expect(info.imageDigest).toBe(consts.imageDigest);
  });

  it("rejects a digest for an unrelated repository", () => {
    // Given
    repoDigests = [`other/image@${consts.imageDigest}`];

    // When & Then
    expect(() => getChaincodeImageInfo("some/image-name:1d")).toThrow(/no single registry digest/);
  });

  it("rejects ambiguous digests for the same repository", () => {
    // Given
    repoDigests = [`example@${consts.imageDigest}`, `docker.io/library/example@${consts.imageDigest}`];

    // When & Then
    expect(() => getChaincodeImageInfo("example:1")).toThrow(/no single registry digest/);
  });

  it("rejects a malformed registry digest", () => {
    // Given
    repoDigests = ["example@sha256:not-a-valid-digest"];

    // When & Then
    expect(() => getChaincodeImageInfo("example:1")).toThrow(/unsupported registry digest/);
  });
});

describe("image inspection timeout", () => {
  beforeEach(() => {
    capturedTimeouts = [];
    repoDigests = [`example@${consts.imageDigest}`];
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("bounds docker inspect and docker run even without an explicit timeout", () => {
    // When
    getChaincodeImageInfo("example:1");

    // Then
    expect(capturedTimeouts).toHaveLength(2);
    expect(capturedTimeouts.every((timeout) => typeof timeout === "number" && timeout > 0)).toBe(true);
  });

  it("gives docker run only the time remaining after docker inspect, not the full timeout again", () => {
    // Given
    const start = 1_000_000;
    const dockerInspectDurationMs = 700;
    const now = jest
      .spyOn(Date, "now")
      .mockReturnValueOnce(start) // deadline computation
      .mockReturnValueOnce(start + dockerInspectDurationMs); // remaining time computation

    // When
    getChaincodeImageInfo("example:1", 1234);

    // Then
    expect(now).toHaveBeenCalledTimes(2);
    expect(capturedTimeouts).toEqual([1234, 1234 - dockerInspectDurationMs]);
  });

  it("fails without calling docker run when docker inspect already used up the deadline", () => {
    // Given
    const start = 1_000_000;
    jest
      .spyOn(Date, "now")
      .mockReturnValueOnce(start) // deadline computation
      .mockReturnValueOnce(start + 1234); // remaining time computation: deadline already passed

    // When & Then
    expect(() => getChaincodeImageInfo("example:1", 1234)).toThrow(/deployment deadline was already reached/);
    expect(capturedTimeouts).toEqual([1234]);
  });
});

describe("contract extraction", () => {
  beforeEach(() => {
    capturedCommands = [];
    repoDigests = [`example@${consts.imageDigest}`];
    imageId = `sha256:${"a".repeat(64)}`;
  });

  afterEach(() => {
    imageId = consts.imageDigest;
    failContractNames = false;
  });

  it("removes the named container when listing contracts fails or times out", () => {
    // Given
    failContractNames = true;

    // When & Then
    expect(() => getChaincodeImageInfo("example:1")).toThrow(/ETIMEDOUT/);
    const run = capturedCommands.find((cmd) => cmd.includes("run")) ?? [];
    const containerName = run[run.indexOf("--name") + 1];
    expect(containerName).toMatch(/^gc-contract-names-/);
    expect(capturedCommands).toContainEqual(["docker", "rm", "--force", containerName]);
  });

  it("runs the inspected image by its immutable ID, not the tag", () => {
    // When
    getChaincodeImageInfo("example:1");

    // Then
    const run = capturedCommands.find((cmd) => cmd.includes("run"));
    expect(run).toContain(`sha256:${"a".repeat(64)}`);
    expect(run).not.toContain("example:1");
  });

  it("fails without running anything when the inspected image has no valid ID", () => {
    // Given
    imageId = undefined;

    // When & Then
    expect(() => getChaincodeImageInfo("example:1")).toThrow(/no valid image ID/);
    expect(capturedCommands.some((cmd) => cmd.includes("run"))).toBe(false);
  });
});

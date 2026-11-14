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
import { execSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";

jest.setTimeout(30000);

it("should expose contract names", async () => {
  // Given
  const cliPath = require.resolve(`../lib/src/cli.js`);

  const expectedContracts = [
    { contractName: "AppleContract" },
    { contractName: "GalaChainToken" },
    { contractName: "PublicKeyContract" }
  ];

  // When
  const response = execSync(`node ${cliPath} get-contract-names 2>&1`, { encoding: "utf8" }).trim();

  // Then
  const lastLine = response.split("\n").pop();
  expect(lastLine).toEqual(JSON.stringify(expectedContracts));

  // Nested lockfile entries can install more than one gRPC version.
  expect(response).toContain("Warning: Conflicting versions of @grpc/grpc-js detected:");
});

it("should write the contract API to a separate output file per invocation", async () => {
  // Given
  const cliPath = require.resolve(`../lib/src/cli.js`);

  // When
  const firstResponse = execSync(`node ${cliPath} get-contract-api 2>&1`, { encoding: "utf8" }).trim();
  const secondResponse = execSync(`node ${cliPath} get-contract-api 2>&1`, { encoding: "utf8" }).trim();
  const firstPath = firstResponse.split("\n").pop() as string;
  const secondPath = secondResponse.split("\n").pop() as string;

  // Then
  expect(firstPath).not.toEqual(secondPath);
  expect(JSON.parse(fs.readFileSync(firstPath, "utf8"))).toEqual(
    JSON.parse(fs.readFileSync(secondPath, "utf8"))
  );
});

it("should write the contract API to a caller-provided output path", async () => {
  // Given
  const cliPath = require.resolve(`../lib/src/cli.js`);
  const outputPath = path.join(os.tmpdir(), `contract-api-caller-selected-${process.pid}.json`);
  fs.rmSync(outputPath, { force: true });

  // When
  execSync(`node ${cliPath} get-contract-api ${outputPath} 2>&1`, { encoding: "utf8" });

  // Then
  const contents = JSON.parse(fs.readFileSync(outputPath, "utf8"));
  expect(Array.isArray(contents)).toEqual(true);

  fs.rmSync(outputPath, { force: true });
});

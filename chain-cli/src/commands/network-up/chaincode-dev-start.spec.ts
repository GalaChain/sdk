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
import { spawn } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";

const scriptPath = path.resolve(__dirname, "../../../network/chaincode-dev-start.sh");

function writeStub(binDir: string, name: string, body: string): void {
  const stubPath = path.join(binDir, name);
  fs.writeFileSync(stubPath, `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("chaincode-dev-start.sh watch mode teardown", () => {
  let tmpRoot: string;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "chaincode-dev-start-"));
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("should stop the background build:watch compiler once the watcher exits", async () => {
    // Given a network dir with stubbed binaries standing in for npm, npx and galachain
    const networkDir = path.join(tmpRoot, "network");
    const chaincodeDir = path.join(networkDir, "cc");
    const binDir = path.join(tmpRoot, "bin");
    fs.mkdirSync(chaincodeDir, { recursive: true });
    fs.mkdirSync(binDir, { recursive: true });

    fs.copyFileSync(scriptPath, path.join(networkDir, "chaincode-dev-start.sh"));
    fs.chmodSync(path.join(networkDir, "chaincode-dev-start.sh"), 0o755);
    fs.writeFileSync(
      path.join(networkDir, "fablo-config.json"),
      JSON.stringify({ chaincodes: [{ name: "test-cc", directory: "cc" }] })
    );

    const pidFile = path.join(tmpRoot, "build-watch.pid");

    // npm stub: "npm run build:watch" records its own pid and then just keeps running
    writeStub(
      binDir,
      "npm",
      `if [ "$1" = "run" ] && [ "$2" = "build:watch" ]; then
  echo $$ > "${pidFile}"
  while true; do sleep 1; done
fi`
    );
    // npx stub: simulates the foreground "nodemon" watcher exiting right away
    writeStub(binDir, "npx", `exit 0`);
    // galachain stub: no-op network prune
    writeStub(binDir, "galachain", `exit 0`);

    // When the watch-mode script runs and its foreground watcher exits
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        "bash",
        [path.join(networkDir, "chaincode-dev-start.sh"), "watch", "test-cc", networkDir],
        {
          cwd: networkDir,
          env: { ...process.env, PATH: `${binDir}:${process.env.PATH}` },
          stdio: "ignore"
        }
      );
      child.on("error", reject);
      child.on("exit", () => resolve());
    });

    // Then the build:watch compiler process started in the background is no longer running
    expect(fs.existsSync(pidFile)).toBe(true);
    const compilerPid = Number(fs.readFileSync(pidFile, "utf-8").trim());
    expect(isAlive(compilerPid)).toBe(false);
  }, 20000);

  it("should exit with the watcher's failure status instead of reporting success", async () => {
    // Given a network dir with stubbed binaries, where the foreground watcher fails
    const networkDir = path.join(tmpRoot, "network");
    const chaincodeDir = path.join(networkDir, "cc");
    const binDir = path.join(tmpRoot, "bin");
    fs.mkdirSync(chaincodeDir, { recursive: true });
    fs.mkdirSync(binDir, { recursive: true });

    fs.copyFileSync(scriptPath, path.join(networkDir, "chaincode-dev-start.sh"));
    fs.chmodSync(path.join(networkDir, "chaincode-dev-start.sh"), 0o755);
    fs.writeFileSync(
      path.join(networkDir, "fablo-config.json"),
      JSON.stringify({ chaincodes: [{ name: "test-cc", directory: "cc" }] })
    );

    // npm stub: "npm run build:watch" just keeps running
    writeStub(
      binDir,
      "npm",
      `if [ "$1" = "run" ] && [ "$2" = "build:watch" ]; then
  while true; do sleep 1; done
fi`
    );
    // npx stub: simulates nodemon failing instead of a clean exit
    writeStub(binDir, "npx", `exit 7`);
    // galachain stub: no-op network prune
    writeStub(binDir, "galachain", `exit 0`);

    // When the watch-mode script runs and its foreground watcher fails
    const exitCode = await new Promise<number | null>((resolve, reject) => {
      const child = spawn(
        "bash",
        [path.join(networkDir, "chaincode-dev-start.sh"), "watch", "test-cc", networkDir],
        {
          cwd: networkDir,
          env: { ...process.env, PATH: `${binDir}:${process.env.PATH}` },
          stdio: "ignore"
        }
      );
      child.on("error", reject);
      child.on("exit", (code) => resolve(code));
    });

    // Then the script reports the watcher's failure instead of a successful exit
    expect(exitCode).toBe(7);
  }, 20000);
});

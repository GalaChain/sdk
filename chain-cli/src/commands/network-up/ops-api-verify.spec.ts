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

const scriptPath = path.resolve(__dirname, "../../../network/ops-api/ops-api.sh");

function writeStub(binDir: string, name: string, body: string): void {
  const stubPath = path.join(binDir, name);
  fs.writeFileSync(stubPath, `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
}

function runVerify(
  binDir: string,
  counterFile: string,
  extraEnv: Record<string, string> = {}
): Promise<{ code: number | null; stdout: string }> {
  return new Promise((resolve, reject) => {
    let stdout = "";
    const child = spawn("bash", [scriptPath, "verify"], {
      env: { ...process.env, PATH: `${binDir}:${process.env.PATH}`, COUNTER_FILE: counterFile, ...extraEnv }
    });
    child.stdout.on("data", (chunk) => (stdout += chunk.toString()));
    child.on("error", reject);
    child.on("exit", (code) => resolve({ code, stdout }));
  });
}

describe("ops-api.sh verify", () => {
  let tmpRoot: string;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ops-api-verify-"));
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("should keep retrying past a malformed introspection body instead of accepting it as ready", async () => {
    // Given a curl stub that returns a non-JSON body twice, then a valid contracts response
    const binDir = path.join(tmpRoot, "bin");
    const counterFile = path.join(tmpRoot, "counter");
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(counterFile, "0");

    writeStub(
      binDir,
      "curl",
      `count=$(( $(cat "$COUNTER_FILE" 2>/dev/null || echo 0) + 1 ))
echo "$count" > "$COUNTER_FILE"
if [ "$count" -le 2 ]; then
  printf 'not-json\\n200'
else
  printf '{"contracts":[{"contractName":"x","contractVersion":"1.0.0"}]}\\n200'
fi`
    );

    // When ops-api.sh verify is run against the stub
    const { code, stdout } = await runVerify(binDir, counterFile);

    // Then it only reports ready once a response with usable contracts is returned
    expect(code).toBe(0);
    expect(stdout).not.toContain("not-json");
    expect(Number(fs.readFileSync(counterFile, "utf-8").trim())).toBeGreaterThan(1);
  }, 20000);

  it("should never report ready when the introspection body always has an empty contracts list", async () => {
    // Given a curl stub that always returns an HTTP 200 body with no contracts, spelled with a space
    const binDir = path.join(tmpRoot, "bin");
    const counterFile = path.join(tmpRoot, "counter");
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(counterFile, "0");

    writeStub(
      binDir,
      "curl",
      `count=$(( $(cat "$COUNTER_FILE" 2>/dev/null || echo 0) + 1 ))
echo "$count" > "$COUNTER_FILE"
printf '{"contracts": []}\\n200'`
    );
    writeStub(binDir, "sleep", `exit 0`);

    // When ops-api.sh verify is run against the stub
    const { code, stdout } = await runVerify(binDir, counterFile);

    // Then it exhausts its attempts and reports failure rather than readiness
    expect(code).not.toBe(0);
    expect(stdout).toContain("failed");
    expect(stdout).not.toContain("success");
  }, 20000);

  it("should never report ready while a contract has no contractVersion", async () => {
    // Given a curl stub that always returns an HTTP 200 body with a contract that has no contractVersion
    const binDir = path.join(tmpRoot, "bin");
    const counterFile = path.join(tmpRoot, "counter");
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(counterFile, "0");

    writeStub(
      binDir,
      "curl",
      `count=$(( $(cat "$COUNTER_FILE" 2>/dev/null || echo 0) + 1 ))
echo "$count" > "$COUNTER_FILE"
printf '{"contracts":[{"contractName":"x"}]}\\n200'`
    );
    writeStub(binDir, "sleep", `exit 0`);

    // When ops-api.sh verify is run against the stub
    const { code, stdout } = await runVerify(binDir, counterFile);

    // Then it exhausts its attempts and reports failure rather than readiness
    expect(code).not.toBe(0);
    expect(stdout).toContain("failed");
    expect(stdout).not.toContain("success");
  }, 20000);

  it("should never report ready while a contract reports the placeholder version", async () => {
    // Given a curl stub that always returns an HTTP 200 body with one ready contract and one placeholder version
    const binDir = path.join(tmpRoot, "bin");
    const counterFile = path.join(tmpRoot, "counter");
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(counterFile, "0");

    writeStub(
      binDir,
      "curl",
      `count=$(( $(cat "$COUNTER_FILE" 2>/dev/null || echo 0) + 1 ))
echo "$count" > "$COUNTER_FILE"
printf '{"contracts":[{"contractName":"x","contractVersion":"1.0.0"},{"contractName":"y","contractVersion":"?.?.?"}]}\\n200'`
    );
    writeStub(binDir, "sleep", `exit 0`);

    // When ops-api.sh verify is run against the stub
    const { code, stdout } = await runVerify(binDir, counterFile);

    // Then it exhausts its attempts and reports failure rather than readiness
    expect(code).not.toBe(0);
    expect(stdout).toContain("failed");
    expect(stdout).not.toContain("success");
  }, 20000);

  it("should bound each readiness request with a total deadline, not just a connect timeout", async () => {
    // Given a curl stub that records its arguments and reports readiness immediately
    const binDir = path.join(tmpRoot, "bin");
    const counterFile = path.join(tmpRoot, "counter");
    const argsFile = path.join(tmpRoot, "args");
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(counterFile, "0");
    fs.writeFileSync(argsFile, "");

    writeStub(
      binDir,
      "curl",
      `echo "$@" >> "$ARGS_FILE"
printf '{"contracts":[{"contractName":"x","contractVersion":"1.0.0"}]}\\n200'`
    );

    // When ops-api.sh verify is run against the stub
    const { code } = await runVerify(binDir, counterFile, { ARGS_FILE: argsFile });

    // Then curl is given a total per-attempt deadline in addition to the connect timeout
    expect(code).toBe(0);
    const recordedArgs = fs.readFileSync(argsFile, "utf-8").trim().split("\n")[0];
    expect(recordedArgs).toContain("--max-time");
  }, 20000);
});

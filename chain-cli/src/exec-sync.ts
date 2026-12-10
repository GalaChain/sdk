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
import { execFileSync as origExecFileSync, execSync as origExecSync } from "child_process";

export function execSync(cmd: string): string {
  return origExecSync(cmd).toString().trim();
}

export function execSyncStdio(cmd: string, env?: NodeJS.ProcessEnv): void {
  origExecSync(cmd, { stdio: "inherit", env });
}

/**
 * Execute a command without shell interpolation (safe from command injection).
 * Arguments are passed directly to the executable. An optional timeoutMs bounds
 * how long the synchronous child process is allowed to run; on timeout the child is
 * killed with SIGKILL, since a child that ignores SIGTERM would keep the call waiting.
 */
export function execFileSync(command: string, args: string[], timeoutMs?: number): string {
  return origExecFileSync(command, args, { timeout: timeoutMs, killSignal: "SIGKILL" }).toString().trim();
}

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
import * as fs from "fs";
import * as path from "path";
import * as ts from "typescript";

// Loads a module's compiled source the way plain Node would: no Jest runtime in scope, and
// requiring Jest packages fails, as it does outside a test run.
function loadOutsideJest(file: string): Record<string, unknown> {
  const source = fs.readFileSync(path.join(__dirname, file), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
  });
  // A callable stand-in for every other dependency; any property or call returns itself.
  const stub: unknown = new Proxy(Function.prototype, { get: () => stub, apply: () => stub });
  const requireOutsideJest = (id: string) => {
    if (id.startsWith("@jest/") || id === "jest") {
      throw new Error(`${id} cannot be loaded outside the Jest runtime`);
    }
    return id === "path" ? path : stub;
  };
  const module = { exports: {} as Record<string, unknown> };
  // Function bodies see only global scope, so the module-scoped Jest object is not visible.
  new Function("require", "module", "exports", outputText)(requireOutsideJest, module, module.exports);
  return module.exports;
}

describe("ContractTestClient outside the Jest runtime", () => {
  it("loads without Jest so the package root can be imported in plain Node", () => {
    // When
    const exports = loadOutsideJest("ContractTestClient.ts");

    // Then
    expect(typeof exports.ContractTestClient).toBe("object");
  });
});

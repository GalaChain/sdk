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

// use role-based access control (RBAC) for tests.
process.env.USE_RBAC = "true";

// Tests run as a development network: signing adds the GalaChainDev signing domain
// to DTOs, and the chaincode under test expects it.
process.env.GC_NETWORK = "DEV";

export default {
  displayName: "chaincode-template",
  testEnvironment: "node",
  transform: {
    "^.+\\.ts$": ["ts-jest", { tsconfig: "<rootDir>/tsconfig.spec.json" }]
  },
  moduleFileExtensions: ["ts", "js"],
  transformIgnorePatterns: ["/node_modules/", ".*/lib/.*"],
  modulePathIgnorePatterns: ["lib", "e2e"]
};

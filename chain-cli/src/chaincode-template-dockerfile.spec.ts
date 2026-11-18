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
import fs from "fs";
import path from "path";

describe("chaincode-template Dockerfile", () => {
  it("copies the real package-lock.json into the production image", () => {
    // Given the production image Dockerfile shipped with the template
    const dockerfilePath = path.resolve(__dirname, "../chaincode-template/Dockerfile");

    // When reading the line that provides package-lock.json
    const contents = fs.readFileSync(dockerfilePath, "utf8");
    const lockfileCopy = contents.split("\n").find((line) => line.includes("./package-lock.json"));

    // Then it must come from package-lock.json, not from a copy of package.json
    expect(lockfileCopy).toBeDefined();
    expect(lockfileCopy).toContain("/package-lock.json ./package-lock.json");
  });
});

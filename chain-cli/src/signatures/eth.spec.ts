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
import signatures from "./eth";

describe("private key", () => {
  const privateKey = "3b19099e96dccf44e1dfc13c89c7e490d902a96b0791faf185e194ae0e71786d";

  it("should normalize private key", () => {
    // When
    const normalized = signatures.normalizePrivateKey(privateKey);

    // Then
    expect(normalized.toString("hex")).toEqual(privateKey);
  });

  it("should accept a base64 private key beginning with the letters 0x", () => {
    // Given
    const hexKey = "d316b58596cb29ff3adf3e181c4f648f6853bb3e00bdd3a0a7cae3c3310b2c32";
    const base64Key = Buffer.from(hexKey, "hex").toString("base64");

    // When
    const normalized = signatures.normalizePrivateKey(base64Key);

    // Then
    expect(base64Key.startsWith("0x")).toBe(true);
    expect(normalized.toString("hex")).toEqual(hexKey);
  });
});

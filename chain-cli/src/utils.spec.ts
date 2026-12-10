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
import fs from "fs/promises";

import {
  assertPrivateKeyFileArg,
  getPathFileName,
  parseJsonFromStringOrFile,
  parseStringOrFileKey,
  readPublicKeyFromFile
} from "./utils";

const privateKeyHex = "45f2db331d77c0154c70be06d7d9fe00fa2b5471872f134d73a6e43c6b7e3d29";

describe("parseJsonFromStringOrFile", () => {
  it("should parse JSON string", async () => {
    // Given
    const jsonString = `{"maxSupply": "50000000000"}`;

    // When
    const parsed = await parseJsonFromStringOrFile(jsonString);

    // Then
    expect(parsed).toEqual({ maxSupply: "50000000000" });
  });

  it("should fail when parse JSON string", async () => {
    // Given
    const jsonString = `{"maxSupply": "50000000000", invalid json file ** }}} }`;

    // When
    try {
      await parseJsonFromStringOrFile(jsonString);
    } catch (e) {
      expect(e.message).toContain("string passed to --data flag failed to parse as valid JSON.");
      expect(e.message).toContain(
        "No valid JSON value found at filepath provided. Provided either a JSON.parse()-able string or file path to a valid JSON object."
      );
    }
  });

  it("should parse JSON file", async () => {
    // Given
    const filePath = "./test.json";
    const jsonString = `{"maxSupply": "50000000000"}`;
    await fs.writeFile(filePath, jsonString);

    // When
    const parsed = await parseJsonFromStringOrFile(filePath);

    // Then
    expect(parsed).toEqual({ maxSupply: "50000000000" });

    await fs.unlink(filePath);
  });

  it("should fail when parse JSON file", async () => {
    // Given
    const filePath = "./test.json";
    const jsonString = `{"maxSupply": "50000000000", invalid json file ** }}} }`;
    await fs.writeFile(filePath, jsonString);

    // When
    try {
      await parseJsonFromStringOrFile(filePath);
    } catch (e) {
      expect(e.message).toContain("string passed to --data flag failed to parse as valid JSON.");
      expect(e.message).toContain(
        "No valid JSON value found at filepath provided. Provided either a JSON.parse()-able string or file path to a valid JSON object."
      );
    }

    await fs.unlink(filePath);
  });

  it("should return a valid falsy JSON value without reading a file", async () => {
    // Given
    const jsonString = "false";

    // When
    const parsed = await parseJsonFromStringOrFile(jsonString);

    // Then
    expect(parsed).toEqual(false);
  });
});

describe("readPublicKeyFromFile", () => {
  it("trims a trailing newline from the file contents", async () => {
    const filePath = "./public-key-trim.pub";
    const key = "04abcd";
    await fs.writeFile(filePath, `${key}\n`);

    await expect(readPublicKeyFromFile(filePath)).resolves.toEqual(key);

    await fs.unlink(filePath);
  });
});

describe("getPathFileName", () => {
  it("should return the file name when given a path with a slash", () => {
    // Given
    const path = "/home/user/documents/file.txt";

    // When
    const result = getPathFileName(path);

    // Then
    expect(result).toEqual("file.txt");
  });

  it("should return the file name when given a path with a backslash", () => {
    // Given
    const path = "C:\\Users\\User\\Documents\\file.txt";

    // When
    const result = getPathFileName(path);

    // Then
    expect(result).toEqual("file.txt");
  });

  it("should return the directory name when the path has a trailing slash", () => {
    expect(getPathFileName("./my-project/")).toEqual("my-project");
    expect(getPathFileName(".\\my-project\\")).toEqual("my-project");
  });
});

describe("assertPrivateKeyFileArg", () => {
  const keyFile = "./private-key-arg.key";

  beforeAll(() => fs.writeFile(keyFile, privateKeyHex));
  afterAll(() => fs.unlink(keyFile));

  it("accepts a path to an existing file", () => {
    // When & Then
    expect(() => assertPrivateKeyFileArg(keyFile)).not.toThrow();
  });

  it.each([
    ["64 hex chars", privateKeyHex],
    ["0x-prefixed hex", `0x${privateKeyHex}`],
    ["61 hex chars", privateKeyHex.slice(3)],
    ["66 hex chars", `00${privateKeyHex}`],
    ["0x-prefixed 66 hex chars", `0x00${privateKeyHex}`],
    ["base64", Buffer.from(privateKeyHex, "hex").toString("base64")],
    ["unpadded base64", Buffer.from(privateKeyHex, "hex").toString("base64").replace(/=$/, "")]
  ])("rejects a raw private key (%s) without printing it", (_, key) => {
    // When & Then
    expect(() => assertPrivateKeyFileArg(key)).toThrow(/Pass a path to a private key file/);
    expect(() => assertPrivateKeyFileArg(key)).not.toThrow(key);
  });

  it.each([
    ["a missing file path", "./missing-key-file"],
    ["0x-prefixed base64", `0x${Buffer.from(privateKeyHex, "hex").toString("base64")}`]
  ])("rejects %s without printing the argument", (_, arg) => {
    // When & Then
    expect(() => assertPrivateKeyFileArg(arg)).toThrow("Private key file not found");
    expect(() => assertPrivateKeyFileArg(arg)).not.toThrow(arg);
  });
});

describe("parseStringOrFileKey", () => {
  it("reads the key from a file", async () => {
    // Given
    const keyFile = "./parse-key-valid.key";
    await fs.writeFile(keyFile, `${privateKeyHex}\n`);

    // When
    const key = await parseStringOrFileKey(keyFile);

    // Then
    expect(key).toEqual(privateKeyHex);
    await fs.unlink(keyFile);
  });

  it("does not print an invalid key", async () => {
    // Given
    const invalid = "!!" + privateKeyHex.slice(2);

    // When
    const error = await parseStringOrFileKey(invalid).catch((e) => e as Error);

    // Then
    expect(error).toEqual(new Error("Failed to parse private key."));
  });

  it("includes the file path when the file does not contain a valid key", async () => {
    // Given
    const keyFile = "./parse-key-invalid.key";
    await fs.writeFile(keyFile, "not a key");

    // When
    const error = await parseStringOrFileKey(keyFile).catch((e) => e as Error);

    // Then
    expect(error).toEqual(new Error(`Failed to parse private key from file: ${keyFile}.`));
    await fs.unlink(keyFile);
  });
});

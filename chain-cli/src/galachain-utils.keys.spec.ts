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
import * as secp from "@noble/secp256k1";
import fs from "fs";
import os from "os";
import path from "path";

import {
  getDeveloperPublicKeyInfo,
  getDeveloperPublicKeys,
  getPrivateKey,
  saveApiConfig,
  writePrivateKeyFile
} from "./galachain-utils";
import signatures from "./signatures";

describe("saveApiConfig contract names", () => {
  it("rejects a missing, empty, or duplicate contract name", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "api-config-"));

    await expect(saveApiConfig(dir, ["[{}]"], ["product-channel"], ["basic"])).rejects.toThrow(
      /non-empty string/
    );
    await expect(
      saveApiConfig(dir, ['[{"contractName":"  "}]'], ["product-channel"], ["basic"])
    ).rejects.toThrow(/non-empty string/);
    await expect(
      saveApiConfig(
        dir,
        ['[{"contractName":"Apple"},{"contractName":"Apple"}]'],
        ["product-channel"],
        ["basic"]
      )
    ).rejects.toThrow(/Duplicate contract name "Apple"/);
  });

  it.each([
    ["contract", ['[{"contractName":"Apple_V2"}]'], ["product-channel"], ["basic"]],
    ["chaincode", ['[{"contractName":"Apple"}]'], ["product-channel"], ["asset_cc"]],
    ["channel", ['[{"contractName":"Apple"}]'], ["product_channel"], ["basic"]]
  ])(
    "rejects a %s name that signed operation names cannot contain",
    async (label, contracts, channel, chaincode) => {
      // Given
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "api-config-"));

      // When & Then
      await expect(saveApiConfig(dir, contracts, channel, chaincode)).rejects.toThrow(
        new RegExp(`${label} name "[^"]+" must not contain "_"`)
      );
      expect(fs.existsSync(path.join(dir, "api-config.json"))).toBe(false);
    }
  );

  it("rejects an empty contracts list instead of writing a channel the loader would reject", async () => {
    // Given
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "api-config-"));

    // When & Then
    await expect(saveApiConfig(dir, ["[]"], ["product-channel"], ["basic"])).rejects.toThrow(
      /Channel "product-channel" requires at least one contract/
    );
    expect(fs.existsSync(path.join(dir, "api-config.json"))).toBe(false);
  });

  it("rejects channel and contract names whose REST route the REST API would reject", async () => {
    // Given
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "api-config-"));

    // When & Then
    await expect(
      saveApiConfig(dir, ['[{"contractName":"Apple"}]'], ["orders.v2-channel"], ["basic"])
    ).rejects.toThrow(/Channel "orders.v2-channel" gives the REST API route "orders.v2"/);
    await expect(
      saveApiConfig(dir, ['[{"contractName":"Apple.v2"}]'], ["product-channel"], ["basic"])
    ).rejects.toThrow(/Contract "Apple.v2" gives the REST API route "Apple.v2"/);
    expect(fs.existsSync(path.join(dir, "api-config.json"))).toBe(false);
  });

  it("removes -channel only when it is a suffix", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "api-config-"));

    await saveApiConfig(dir, ['[{"contractName":"Apple"}]'], ["my-channel-name"], ["basic"]);
    const kept = JSON.parse(fs.readFileSync(path.join(dir, "api-config.json"), "utf8")) as {
      channels: { pathFragment: string }[];
    };
    expect(kept.channels[0].pathFragment).toEqual("my-channel-name");

    await saveApiConfig(dir, ['[{"contractName":"Apple"}]'], ["product-channel"], ["basic"]);
    const stripped = JSON.parse(fs.readFileSync(path.join(dir, "api-config.json"), "utf8")) as {
      channels: { pathFragment: string }[];
    };
    expect(stripped.channels[0].pathFragment).toEqual("product");
  });

  it("combines multiple chaincodes on one channel into a single channel entry", async () => {
    // Given
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "api-config-"));

    // When
    await saveApiConfig(
      dir,
      ['[{"contractName":"Assets"}]', '[{"contractName":"Market"}]'],
      ["app-channel", "app-channel"],
      ["assets", "market"]
    );

    // Then
    const config = JSON.parse(fs.readFileSync(path.join(dir, "api-config.json"), "utf8")) as {
      channels: {
        channelName: string;
        pathFragment: string;
        contracts: { contractName: string; chaincodeName: string; pathFragment: string }[];
      }[];
    };
    expect(config.channels).toHaveLength(1);
    expect(config.channels[0].channelName).toEqual("app-channel");
    expect(config.channels[0].pathFragment).toEqual("app");
    expect(config.channels[0].contracts).toEqual([
      { contractName: "Assets", chaincodeName: "assets", pathFragment: "Assets" },
      { contractName: "Market", chaincodeName: "market", pathFragment: "Market" }
    ]);
  });

  it("rejects colliding contract path fragments on one channel", async () => {
    // Given
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "api-config-"));

    // When & Then
    await expect(
      saveApiConfig(
        dir,
        ['[{"contractName":"Shared"}]', '[{"contractName":"Shared"}]'],
        ["app-channel", "app-channel"],
        ["assets", "market"]
      )
    ).rejects.toThrow(/Duplicate contract path fragment "Shared" on channel "app-channel"/);
    expect(fs.existsSync(path.join(dir, "api-config.json"))).toBe(false);
  });

  it("rejects channels with the same path fragment", async () => {
    // Given
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "api-config-"));
    const contracts = '[{"contractName":"Apple"}]';

    // When & Then
    await expect(
      saveApiConfig(dir, [contracts, contracts], ["product-channel", "product"], ["basic", "basic"])
    ).rejects.toThrow(/Channels "product-channel" and "product" have the same API path fragment "product"/);
    expect(fs.existsSync(path.join(dir, "api-config.json"))).toBe(false);
  });
});

describe("getPrivateKey", () => {
  const privateKey = secp.utils.bytesToHex(secp.utils.randomPrivateKey());

  it("accepts a path to a key file as an argument", async () => {
    // Given
    const keyFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "dev-key-")), "gc-dev-key");
    fs.writeFileSync(keyFile, privateKey);

    // When & Then
    await expect(getPrivateKey(keyFile, "gc-test")).resolves.toEqual(keyFile);
  });

  it("rejects a raw private key as an argument", async () => {
    // When & Then
    await expect(getPrivateKey(privateKey, "gc-test")).rejects.toThrow(/Pass a path to a private key file/);
    await expect(getPrivateKey(`0x${privateKey}`, "gc-test")).rejects.toThrow(
      /Pass a path to a private key file/
    );
  });

  it("still reads a raw key from the environment variable", async () => {
    // Given
    process.env.DEV_PRIVATE_KEY = privateKey;

    // When & Then
    try {
      await expect(getPrivateKey(undefined, "gc-test")).resolves.toEqual(privateKey);
    } finally {
      delete process.env.DEV_PRIVATE_KEY;
    }
  });
});

describe("getDeveloperPublicKeys", () => {
  const originalCwd = process.cwd();

  afterEach(() => {
    process.chdir(originalCwd);
  });

  it("reads only regular developer key files that contain public keys", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dev-keys-"));
    const keysDir = path.join(dir, "keys");
    fs.mkdirSync(keysDir);
    const privateKey = secp.utils.randomPrivateKey();
    const keyFileContents = secp.utils.bytesToHex(secp.getPublicKey(privateKey, true));
    const publicKey = secp.utils.bytesToHex(secp.getPublicKey(privateKey, false));

    fs.writeFileSync(path.join(keysDir, "gc-dev-key.pub"), `${keyFileContents}\n`);
    fs.writeFileSync(path.join(keysDir, "notes-gc-dev-key.pub"), `${keyFileContents}\n`);
    fs.writeFileSync(path.join(keysDir, "gc-dev-key.pub.bak"), `${keyFileContents}\n`);
    fs.mkdirSync(path.join(keysDir, "gc-dev-dir-key.pub"));
    fs.symlinkSync("gc-dev-key.pub", path.join(keysDir, "gc-dev-link-key.pub"));
    process.chdir(dir);

    await expect(getDeveloperPublicKeys()).resolves.toEqual([publicKey]);
    await expect(getDeveloperPublicKeyInfo()).resolves.toEqual([
      {
        fileName: "gc-dev-key.pub",
        publicKey,
        address: signatures.getEthAddress(publicKey)
      }
    ]);
  });

  it("reports an invalid matching key file", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dev-keys-"));
    const keysDir = path.join(dir, "keys");
    fs.mkdirSync(keysDir);
    fs.writeFileSync(path.join(keysDir, "gc-dev-other-key.pub"), "not-a-public-key\n");
    process.chdir(dir);

    await expect(getDeveloperPublicKeys()).rejects.toThrow(/gc-dev-other-key\.pub/);
  });

  it("rejects duplicate keys in different encodings", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dev-keys-"));
    const keysDir = path.join(dir, "keys");
    fs.mkdirSync(keysDir);
    const privateKey = secp.utils.randomPrivateKey();
    const compressed = secp.utils.bytesToHex(secp.getPublicKey(privateKey, true));
    const uncompressed = secp.utils.bytesToHex(secp.getPublicKey(privateKey, false));
    fs.writeFileSync(path.join(keysDir, "gc-dev-a-key.pub"), compressed);
    fs.writeFileSync(path.join(keysDir, "gc-dev-b-key.pub"), uncompressed);
    process.chdir(dir);

    await expect(getDeveloperPublicKeys()).rejects.toThrow(/Duplicate developer public key/);
  });
});

describe("writePrivateKeyFile", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "private-key-"));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("restricts access on Windows before the key is written", () => {
    // Given
    const file = path.join(dir, "key");
    const contentsWhenRestricted: string[] = [];
    const restrictOnWindows = jest.fn((filePath: string) => {
      contentsWhenRestricted.push(fs.readFileSync(filePath, "utf-8"));
    });

    // When
    writePrivateKeyFile(file, "secret", { platform: "win32", restrictOnWindows });

    // Then
    expect(restrictOnWindows).toHaveBeenCalledWith(file);
    expect(contentsWhenRestricted).toEqual([""]);
    expect(fs.readFileSync(file, "utf-8")).toBe("secret");
  });

  it("removes the file and fails when access cannot be restricted on Windows", () => {
    // Given
    const file = path.join(dir, "key");
    const restrictOnWindows = () => {
      throw new Error("icacls failed");
    };

    // When & Then
    expect(() => writePrivateKeyFile(file, "secret", { platform: "win32", restrictOnWindows })).toThrow(
      /Could not restrict access/
    );
    expect(fs.existsSync(file)).toBe(false);
  });

  it("writes an owner-only file on POSIX without changing the ACL", () => {
    // Given
    const file = path.join(dir, "key");
    const restrictOnWindows = jest.fn();

    // When
    writePrivateKeyFile(file, "secret", { platform: "darwin", restrictOnWindows });

    // Then
    expect(restrictOnWindows).not.toHaveBeenCalled();
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });

  it("refuses to overwrite an existing file when exclusive", () => {
    // Given
    const file = path.join(dir, "key");
    fs.writeFileSync(file, "existing");

    // When & Then
    expect(() => writePrivateKeyFile(file, "secret", { exclusive: true })).toThrow(
      expect.objectContaining({ code: "EEXIST" })
    );
    expect(fs.readFileSync(file, "utf-8")).toBe("existing");
  });
});

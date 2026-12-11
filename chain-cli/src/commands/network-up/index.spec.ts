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
import os from "os";
import path from "path";

import {
  SingleArg,
  assertApiConfigMatchesNetwork,
  assertNetworkUpPlatform,
  backupFiles,
  chaincodeDirsForChannels,
  clientProfilePaths,
  configtxProfileName,
  copyEnvFile,
  createConfigtxProfiles,
  customValidation,
  localhostNameFrom,
  networkUpBackupPaths,
  restoreFiles,
  watchEnv,
  watchModeCommand
} from "./index";

function flags(overrides: Record<string, unknown> = {}): {
  channel: string[];
  channelType: string[];
  chaincodeName: string[];
  fabloRoot: string;
  watch: boolean;
  chaincodeDir?: string[];
} {
  return {
    channel: ["product-channel", "asset-channel"],
    channelType: ["curator", "partner"],
    chaincodeName: ["product", "asset"],
    fabloRoot: "/tmp/gala-network-root",
    watch: false,
    ...overrides
  };
}

describe("network path checks", () => {
  it("fails fast on Windows and permits supported platforms", () => {
    expect(() => assertNetworkUpPlatform("darwin")).not.toThrow();
    expect(() => assertNetworkUpPlatform("linux")).not.toThrow();
    expect(() => assertNetworkUpPlatform("win32")).toThrow(/not supported on Windows.*bash/);
  });

  it("repeats the default chaincode directory once per chaincode", () => {
    const networkFlags = flags();

    customValidation(networkFlags);

    expect(networkFlags.chaincodeDir).toEqual([".", "."]);
    expect(chaincodeDirsForChannels(["a", "b", "c"], undefined)).toEqual([".", ".", "."]);
  });

  it("keeps an explicit chaincode directory list in the count check", () => {
    expect(() => customValidation(flags({ chaincodeDir: ["chain-cli"] }))).toThrow(
      /2 channel names, 2 channel types, 2 chaincodes and 1 chaincode directories/
    );
  });

  it("rejects a network root equal to a chaincode directory", () => {
    expect(() =>
      customValidation(
        flags({
          channel: ["product-channel"],
          channelType: ["curator"],
          chaincodeName: ["product"],
          chaincodeDir: ["."],
          fabloRoot: "."
        })
      )
    ).toThrow(/must not equal chaincode directory/);
  });

  it("allows a network directory inside the chaincode project when .dockerignore lists it", () => {
    // Given
    const project = fs.mkdtempSync(path.join(os.tmpdir(), "gala-project-"));
    fs.writeFileSync(path.join(project, ".dockerignore"), "lib\n/test-network/\n");
    const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => undefined);

    // When & Then
    expect(() =>
      customValidation(
        flags({
          channel: ["product-channel"],
          channelType: ["curator"],
          chaincodeName: ["product"],
          chaincodeDir: [project],
          fabloRoot: path.join(project, "test-network")
        })
      )
    ).not.toThrow();

    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringMatching(/only applies to the Docker image build.*does not read ".dockerignore"/s)
    );

    warnSpy.mockRestore();
    fs.rmSync(project, { recursive: true, force: true });
  });

  it("rejects a network directory inside the chaincode project that .dockerignore does not list", () => {
    // Given
    const project = fs.mkdtempSync(path.join(os.tmpdir(), "gala-project-"));
    fs.writeFileSync(path.join(project, ".dockerignore"), "lib\ntest-network\n");

    // When & Then
    expect(() =>
      customValidation(
        flags({
          channel: ["product-channel"],
          channelType: ["curator"],
          chaincodeName: ["product"],
          chaincodeDir: [project],
          fabloRoot: path.join(project, "net")
        })
      )
    ).toThrow(/Add "net" to that file/);

    fs.rmSync(project, { recursive: true, force: true });
  });

  it('rejects a network directory whose .dockerignore exclusion is undone by a later "!" rule', () => {
    // Given
    const project = fs.mkdtempSync(path.join(os.tmpdir(), "gala-project-"));
    fs.writeFileSync(path.join(project, ".dockerignore"), "test-network\n!test-network\n");

    // When & Then
    expect(() =>
      customValidation(
        flags({
          channel: ["product-channel"],
          channelType: ["curator"],
          chaincodeName: ["product"],
          chaincodeDir: [project],
          fabloRoot: path.join(project, "test-network")
        })
      )
    ).toThrow(/Add "test-network" to that file/);

    fs.rmSync(project, { recursive: true, force: true });
  });

  it('rejects a network directory when a later "!" rule re-includes part of it', () => {
    // Given
    const project = fs.mkdtempSync(path.join(os.tmpdir(), "gala-project-"));
    fs.writeFileSync(path.join(project, ".dockerignore"), "test-network\n!test-network/keep\n");

    // When & Then
    expect(() =>
      customValidation(
        flags({
          channel: ["product-channel"],
          channelType: ["curator"],
          chaincodeName: ["product"],
          chaincodeDir: [project],
          fabloRoot: path.join(project, "test-network")
        })
      )
    ).toThrow(/Add "test-network" to that file/);

    fs.rmSync(project, { recursive: true, force: true });
  });

  it('rejects a network directory when a later "!" glob re-includes files inside it', () => {
    // Given
    const project = fs.mkdtempSync(path.join(os.tmpdir(), "gala-project-"));
    fs.writeFileSync(path.join(project, ".dockerignore"), "test-network\n!**/*.pem\n");

    // When & Then
    expect(() =>
      customValidation(
        flags({
          channel: ["product-channel"],
          channelType: ["curator"],
          chaincodeName: ["product"],
          chaincodeDir: [project],
          fabloRoot: path.join(project, "test-network")
        })
      )
    ).toThrow(/Add "test-network" to that file/);

    fs.rmSync(project, { recursive: true, force: true });
  });

  it('rejects a network directory when a later "!" glob re-includes the root itself', () => {
    // Given
    const project = fs.mkdtempSync(path.join(os.tmpdir(), "gala-project-"));
    fs.writeFileSync(path.join(project, ".dockerignore"), "test-network\n!test-*\n");

    // When & Then
    expect(() =>
      customValidation(
        flags({
          channel: ["product-channel"],
          channelType: ["curator"],
          chaincodeName: ["product"],
          chaincodeDir: [project],
          fabloRoot: path.join(project, "test-network")
        })
      )
    ).toThrow(/Add "test-network" to that file/);

    fs.rmSync(project, { recursive: true, force: true });
  });

  it.each([
    ["a path that cleans to the root", "test-network\n!other/../test-network\n"],
    ["an escaped character", "test-network\n!test\\-network\n"]
  ])('rejects a network directory re-included by a "!" rule using %s', (_, rules) => {
    // Given
    const project = fs.mkdtempSync(path.join(os.tmpdir(), "gala-project-"));
    fs.writeFileSync(path.join(project, ".dockerignore"), rules);

    // When & Then
    expect(() =>
      customValidation(
        flags({
          channel: ["product-channel"],
          channelType: ["curator"],
          chaincodeName: ["product"],
          chaincodeDir: [project],
          fabloRoot: path.join(project, "test-network")
        })
      )
    ).toThrow(/Add "test-network" to that file/);

    fs.rmSync(project, { recursive: true, force: true });
  });

  it("allows an exclusion written as a path that cleans to the network root", () => {
    // Given
    const project = fs.mkdtempSync(path.join(os.tmpdir(), "gala-project-"));
    fs.writeFileSync(path.join(project, ".dockerignore"), "./other/../test-network//\n");

    // When & Then
    expect(() =>
      customValidation(
        flags({
          channel: ["product-channel"],
          channelType: ["curator"],
          chaincodeName: ["product"],
          chaincodeDir: [project],
          fabloRoot: path.join(project, "test-network")
        })
      )
    ).not.toThrow();

    fs.rmSync(project, { recursive: true, force: true });
  });

  it('allows a "!" glob that cannot match inside the network root', () => {
    // Given
    const project = fs.mkdtempSync(path.join(os.tmpdir(), "gala-project-"));
    fs.writeFileSync(path.join(project, ".dockerignore"), "test-network\n!*.pem\n");

    // When & Then
    expect(() =>
      customValidation(
        flags({
          channel: ["product-channel"],
          channelType: ["curator"],
          chaincodeName: ["product"],
          chaincodeDir: [project],
          fabloRoot: path.join(project, "test-network")
        })
      )
    ).not.toThrow();

    fs.rmSync(project, { recursive: true, force: true });
  });

  it.each([
    ["channel", { channel: ["product_channel"] }],
    ["chaincode", { chaincodeName: ["asset_cc"] }]
  ])("rejects a %s name with an underscore, which signed operation names cannot contain", (_, override) => {
    // Given
    const networkFlags = flags({
      channel: ["product-channel"],
      channelType: ["curator"],
      chaincodeName: ["product"],
      ...override
    });

    // When & Then
    expect(() => customValidation(networkFlags)).toThrow(/contains invalid characters/);
  });

  it.each([
    ["repeated stars in one segment", "a".repeat(40), `!${"*a".repeat(20)}*Z`, false],
    ["repeated ** segments", Array(20).fill("a").join("/"), `!${"**/".repeat(40)}Z`, true]
  ])('checks a "!" rule with %s in bounded time', (_, relativeRoot, negation, reIncludes) => {
    // Given
    const project = fs.mkdtempSync(path.join(os.tmpdir(), "gala-project-"));
    fs.writeFileSync(path.join(project, ".dockerignore"), `${relativeRoot}\n${negation}\n`);
    const check = () =>
      customValidation(
        flags({
          channel: ["product-channel"],
          channelType: ["curator"],
          chaincodeName: ["product"],
          chaincodeDir: [project],
          fabloRoot: path.join(project, relativeRoot)
        })
      );
    const started = Date.now();

    // When
    let rejected = false;
    try {
      check();
    } catch {
      rejected = true;
    }

    // Then
    expect(Date.now() - started).toBeLessThan(1000);
    expect(rejected).toBe(reIncludes);
    fs.rmSync(project, { recursive: true, force: true });
  });

  it.each([
    ["a star, a class and a single-character wildcard", "!t*-[m-o]e?work", true],
    ["a negated class", "!t*-[^n]etwork", false],
    ["a pattern longer than the root name", "!test-network?", false]
  ])('matches a "!" glob with %s like Docker does', (_, negation, reIncludes) => {
    // Given
    const project = fs.mkdtempSync(path.join(os.tmpdir(), "gala-project-"));
    fs.writeFileSync(path.join(project, ".dockerignore"), `test-network\n${negation}\n`);

    // When
    const check = () =>
      customValidation(
        flags({
          channel: ["product-channel"],
          channelType: ["curator"],
          chaincodeName: ["product"],
          chaincodeDir: [project],
          fabloRoot: path.join(project, "test-network")
        })
      );

    // Then
    if (reIncludes) {
      expect(check).toThrow(/Add "test-network" to that file/);
    } else {
      expect(check).not.toThrow();
    }
    fs.rmSync(project, { recursive: true, force: true });
  });

  it("checks the env file next to the network root", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "gala-network-"));
    const network = path.join(root, "test-network");
    fs.mkdirSync(network);
    fs.writeFileSync(path.join(root, ".dev-env"), "A=1\n");

    expect(() =>
      customValidation(
        flags({
          channel: ["product-channel"],
          channelType: ["curator"],
          chaincodeName: ["product"],
          chaincodeDir: ["."],
          fabloRoot: network,
          envConfig: ".dev-env"
        })
      )
    ).not.toThrow();

    fs.rmSync(root, { recursive: true, force: true });
  });

  it("rejects a chaincode directory inside the network root", () => {
    const networkRoot = path.resolve(__dirname, "..");

    expect(() =>
      customValidation(
        flags({
          channel: ["product-channel"],
          channelType: ["curator"],
          chaincodeName: ["product"],
          chaincodeDir: [__dirname],
          fabloRoot: networkRoot
        })
      )
    ).toThrow(networkRoot);
  });

  it("treats a channel named like an inherited object property as an ordinary key", () => {
    // Given
    const networkFlags = flags({
      channel: ["constructor", "constructor"],
      channelType: ["curator", "curator"],
      chaincodeName: ["product", "asset"]
    });

    // When & Then
    expect(() => customValidation(networkFlags)).not.toThrow();
  });

  it("still rejects an inconsistent channel type for a channel named like an inherited object property", () => {
    // Given
    const networkFlags = flags({
      channel: ["constructor", "constructor"],
      channelType: ["curator", "partner"],
      chaincodeName: ["product", "asset"]
    });

    // When & Then
    expect(() => customValidation(networkFlags)).toThrow(
      /Channel constructor is provided both as curator and partner/
    );
  });
});

describe("copyEnvFile", () => {
  it("writes the destination .env readable only by the owner", () => {
    // Given
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "gala-env-"));
    const fabloRoot = path.join(root, "network");
    fs.mkdirSync(fabloRoot);
    fs.writeFileSync(path.join(root, ".dev-env"), "SECRET=1\n");
    const chaincodeDir = path.join(root, "chaincode");
    fs.mkdirSync(chaincodeDir);

    // When
    copyEnvFile(fabloRoot, ".dev-env", [chaincodeDir]);

    // Then
    const mode = fs.statSync(path.join(chaincodeDir, ".env")).mode & 0o777;
    expect(mode).toBe(0o600);

    fs.rmSync(root, { recursive: true, force: true });
  });

  it("tightens an existing destination's permissions instead of keeping them", () => {
    // Given
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "gala-env-"));
    const fabloRoot = path.join(root, "network");
    fs.mkdirSync(fabloRoot);
    fs.writeFileSync(path.join(root, ".dev-env"), "SECRET=1\n");
    const chaincodeDir = path.join(root, "chaincode");
    fs.mkdirSync(chaincodeDir);
    const envPath = path.join(chaincodeDir, ".env");
    fs.writeFileSync(envPath, "OLD=1\n", { mode: 0o644 });

    // When
    copyEnvFile(fabloRoot, ".dev-env", [chaincodeDir]);

    // Then
    const mode = fs.statSync(envPath).mode & 0o777;
    expect(mode).toBe(0o600);

    fs.rmSync(root, { recursive: true, force: true });
  });

  it("tightens an existing destination before writing its contents", () => {
    // Given
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "gala-env-"));
    const fabloRoot = path.join(root, "network");
    fs.mkdirSync(fabloRoot);
    fs.writeFileSync(path.join(root, ".dev-env"), "SECRET=1\n");
    const chaincodeDir = path.join(root, "chaincode");
    fs.mkdirSync(chaincodeDir);
    const envPath = path.join(chaincodeDir, ".env");
    fs.writeFileSync(envPath, "OLD=1\n", { mode: 0o644 });

    const calls: string[] = [];
    const chmodSpy = jest.spyOn(fs, "chmodSync").mockImplementation((() => {
      calls.push("chmod");
    }) as typeof fs.chmodSync);
    const writeSpy = jest.spyOn(fs, "writeFileSync").mockImplementation((() => {
      calls.push("write");
    }) as typeof fs.writeFileSync);

    try {
      // When
      copyEnvFile(fabloRoot, ".dev-env", [chaincodeDir]);

      // Then
      expect(calls).toEqual(["chmod", "write"]);
    } finally {
      chmodSpy.mockRestore();
      writeSpy.mockRestore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("assertApiConfigMatchesNetwork", () => {
  function apiConfig(pairs: { channel: string; chaincode: string }[]): unknown {
    return {
      channels: pairs.map(({ channel, chaincode }) => ({
        pathFragment: channel,
        channelName: channel,
        asLocalHost: true,
        contracts: [{ contractName: "Product", chaincodeName: chaincode, pathFragment: "Product" }]
      }))
    };
  }

  function withConfigFile(content: string | undefined, run: (apiConfigPath: string) => void): void {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "gala-api-config-"));
    const apiConfigPath = path.join(root, "api-config.json");
    if (content !== undefined) {
      fs.writeFileSync(apiConfigPath, content);
    }
    try {
      run(apiConfigPath);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }

  it("accepts a config describing exactly the requested channels and chaincodes", () => {
    // Given
    withConfigFile(
      JSON.stringify(apiConfig([{ channel: "product-channel", chaincode: "product" }])),
      (apiConfigPath) => {
        // When & Then
        expect(() =>
          assertApiConfigMatchesNetwork(apiConfigPath, ["product-channel"], ["product"])
        ).not.toThrow();
      }
    );
  });

  it("rejects a config naming a contract with an operation name separator", () => {
    // Given
    const config = apiConfig([{ channel: "product-channel", chaincode: "product" }]) as {
      channels: { contracts: { contractName: string }[] }[];
    };
    config.channels[0].contracts[0].contractName = "Product_V2";
    withConfigFile(JSON.stringify(config), (apiConfigPath) => {
      // When & Then
      expect(() => assertApiConfigMatchesNetwork(apiConfigPath, ["product-channel"], ["product"])).toThrow(
        /contract name "Product_V2" must not contain "_"/
      );
    });
  });

  it("rejects a missing config before provisioning", () => {
    // Given
    withConfigFile(undefined, (apiConfigPath) => {
      // When & Then
      expect(() => assertApiConfigMatchesNetwork(apiConfigPath, ["product-channel"], ["product"])).toThrow(
        /REST API startup requires an API configuration/
      );
    });
  });

  it("rejects a config left over from a different network", () => {
    // Given
    withConfigFile(
      JSON.stringify(apiConfig([{ channel: "old-channel", chaincode: "old" }])),
      (apiConfigPath) => {
        // When & Then
        expect(() => assertApiConfigMatchesNetwork(apiConfigPath, ["product-channel"], ["product"])).toThrow(
          /does not match the requested network/
        );
      }
    );
  });

  it("rejects a config missing a requested channel-chaincode pair", () => {
    // Given
    withConfigFile(
      JSON.stringify(apiConfig([{ channel: "product-channel", chaincode: "product" }])),
      (apiConfigPath) => {
        // When & Then
        expect(() =>
          assertApiConfigMatchesNetwork(
            apiConfigPath,
            ["product-channel", "asset-channel"],
            ["product", "asset"]
          )
        ).toThrow(/does not match the requested network/);
      }
    );
  });

  it.each([
    ["an unsafe contract route", (c: any) => (c.channels[0].contracts[0].pathFragment = "../Product")],
    ["an unsupported property", (c: any) => (c.channels[0].contracts[0].route = "/x")],
    ["an empty contract list", (c: any) => (c.channels[0].contracts = [])],
    [
      "a duplicated contract route",
      (c: any) => c.channels[0].contracts.push({ ...c.channels[0].contracts[0], contractName: "Other" })
    ],
    ["a non-boolean asLocalHost", (c: any) => (c.channels[0].asLocalHost = "yes")]
  ])("rejects a config the REST API would not load: %s", (_, change) => {
    // Given
    const config = apiConfig([{ channel: "product-channel", chaincode: "product" }]);
    change(config);
    withConfigFile(JSON.stringify(config), (apiConfigPath) => {
      // When & Then
      expect(() => assertApiConfigMatchesNetwork(apiConfigPath, ["product-channel"], ["product"])).toThrow(
        /is invalid/
      );
    });
  });

  it("rejects a malformed config file", () => {
    // Given
    withConfigFile("{ not json", (apiConfigPath) => {
      // When & Then
      expect(() => assertApiConfigMatchesNetwork(apiConfigPath, ["product-channel"], ["product"])).toThrow(
        /is not valid JSON/
      );
    });
  });
});

describe("backupFiles and restoreFiles", () => {
  it("restores a pre-existing file's previous content after it is overwritten", () => {
    // Given
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "gala-profile-backup-"));
    const filePath = path.join(root, "cpp-curator.json");
    fs.writeFileSync(filePath, "old-tls-profile");
    const backup = backupFiles([filePath]);
    fs.writeFileSync(filePath, "new-non-tls-profile");

    // When
    restoreFiles(backup);

    // Then
    expect(fs.readFileSync(filePath, "utf-8")).toBe("old-tls-profile");

    fs.rmSync(root, { recursive: true, force: true });
  });

  it("removes a file that did not exist before the backup", () => {
    // Given
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "gala-profile-backup-"));
    const filePath = path.join(root, "api-config.json");
    const backup = backupFiles([filePath]);
    fs.writeFileSync(filePath, "generated-for-replacement-network");

    // When
    restoreFiles(backup);

    // Then
    expect(fs.existsSync(filePath)).toBe(false);

    fs.rmSync(root, { recursive: true, force: true });
  });
});

describe("clientProfilePaths", () => {
  it("lists the API config and every connection profile file", () => {
    // Given
    const fabloRoot = "/tmp/gala-network-root";
    const apiConfigPath = path.resolve(fabloRoot, "api-config.json");

    // When
    const paths = clientProfilePaths(fabloRoot, apiConfigPath);

    // Then
    expect(paths).toEqual([
      apiConfigPath,
      path.resolve(fabloRoot, "connection-profiles/cpp-curator.json"),
      path.resolve(fabloRoot, "connection-profiles/cpp-partner.json"),
      path.resolve(fabloRoot, "connection-profiles/cpp-users.json"),
      path.resolve(fabloRoot, "connection-profiles-docker/cpp-curator.json"),
      path.resolve(fabloRoot, "connection-profiles-docker/cpp-partner.json"),
      path.resolve(fabloRoot, "connection-profiles-docker/cpp-users.json")
    ]);
  });
});

function arg(channel: string, channelType: SingleArg["channelType"] = "curator"): SingleArg {
  return {
    channel,
    channelType,
    chaincodeName: "basic",
    chaincodeDir: "."
  };
}

describe("watchModeCommand", () => {
  it("passes the selected network root to the watch helper", () => {
    // Given
    const fabloRoot = "/tmp/custom-network-root";

    // When
    const command = watchModeCommand(fabloRoot, "product");

    // Then
    expect(command).toContain(`./chaincode-dev-start.sh "watch" "product" "${fabloRoot}"`);
  });
});

describe("networkUpBackupPaths", () => {
  it("covers the API config, client profiles, copied network scripts and chaincode .env files", () => {
    // Given
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "gala-backup-"));
    const scripts = path.join(root, "scripts");
    fs.mkdirSync(path.join(scripts, "ops-api"), { recursive: true });
    fs.writeFileSync(path.join(scripts, "start.sh"), "");
    fs.writeFileSync(path.join(scripts, "ops-api", "ops-api.sh"), "");
    const fabloRoot = path.join(root, "network");
    const apiConfigPath = path.join(fabloRoot, "api-config.json");
    const chaincodeDir = path.join(root, "chaincode");

    // When
    const paths = networkUpBackupPaths(fabloRoot, apiConfigPath, [chaincodeDir], scripts);

    // Then
    expect(paths).toEqual(
      expect.arrayContaining([
        apiConfigPath,
        path.join(fabloRoot, "connection-profiles", "cpp-curator.json"),
        path.join(fabloRoot, "connection-profiles-docker", "cpp-users.json"),
        path.join(fabloRoot, "start.sh"),
        path.join(fabloRoot, "ops-api", "ops-api.sh"),
        path.join(chaincodeDir, ".env")
      ])
    );

    fs.rmSync(root, { recursive: true, force: true });
  });
});

describe("localhostNameFrom", () => {
  it.each([
    ["the selected file over a preloaded value", "LOCALHOST_NAME", "new-host"],
    ["a real shell export over the selected file", "", "old-host"]
  ])("takes the connection profile host from %s", (_, preloadedKeys, expectedHost) => {
    // Given
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "gala-watch-env-"));
    const fabloRoot = path.join(root, "network");
    fs.mkdirSync(fabloRoot);
    fs.writeFileSync(path.join(root, ".new-env"), "LOCALHOST_NAME=new-host\n");
    const processEnv = { LOCALHOST_NAME: "old-host", GALACHAIN_CLI_PRELOADED_ENV_KEYS: preloadedKeys };

    // When
    const host = localhostNameFrom(watchEnv(fabloRoot, ".new-env", processEnv));

    // Then
    expect(host).toBe(expectedHost);

    fs.rmSync(root, { recursive: true, force: true });
  });
});

describe("watchEnv", () => {
  it("replaces a preloaded stale value with the selected file's value", () => {
    // Given
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "gala-watch-env-"));
    const fabloRoot = path.join(root, "network");
    fs.mkdirSync(fabloRoot);
    fs.writeFileSync(path.join(root, ".new-env"), "USE_RBAC=true\n");
    const processEnv = {
      USE_RBAC: "false",
      GALACHAIN_CLI_PRELOADED_ENV_KEYS: "USE_RBAC"
    };

    // When
    const env = watchEnv(fabloRoot, ".new-env", processEnv);

    // Then
    expect(env.USE_RBAC).toBe("true");

    fs.rmSync(root, { recursive: true, force: true });
  });

  it("keeps a real shell override instead of the selected file's value", () => {
    // Given
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "gala-watch-env-"));
    const fabloRoot = path.join(root, "network");
    fs.mkdirSync(fabloRoot);
    fs.writeFileSync(path.join(root, ".new-env"), "USE_RBAC=true\n");
    const processEnv = {
      USE_RBAC: "false",
      GALACHAIN_CLI_PRELOADED_ENV_KEYS: ""
    };

    // When
    const env = watchEnv(fabloRoot, ".new-env", processEnv);

    // Then
    expect(env.USE_RBAC).toBe("false");

    fs.rmSync(root, { recursive: true, force: true });
  });

  it("drops a preloaded key the selected file no longer sets", () => {
    // Given
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "gala-watch-env-"));
    const fabloRoot = path.join(root, "network");
    fs.mkdirSync(fabloRoot);
    fs.writeFileSync(path.join(root, ".new-env"), "USE_RBAC=true\n");
    const processEnv = {
      DEV_ADMIN_KEY: "stale-key",
      GALACHAIN_CLI_PRELOADED_ENV_KEYS: "DEV_ADMIN_KEY"
    };

    // When
    const env = watchEnv(fabloRoot, ".new-env", processEnv);

    // Then
    expect(env.DEV_ADMIN_KEY).toBeUndefined();

    fs.rmSync(root, { recursive: true, force: true });
  });

  it("keeps a preloaded key when no config file is selected", () => {
    // Given
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "gala-watch-env-"));
    const fabloRoot = path.join(root, "network");
    fs.mkdirSync(fabloRoot);
    const processEnv = {
      DEV_ADMIN_KEY: "preloaded-key",
      GALACHAIN_CLI_PRELOADED_ENV_KEYS: "DEV_ADMIN_KEY"
    };

    // When
    const env = watchEnv(fabloRoot, undefined, processEnv);

    // Then
    expect(env.DEV_ADMIN_KEY).toBe("preloaded-key");

    fs.rmSync(root, { recursive: true, force: true });
  });
});

describe("configtxProfileName", () => {
  it.each([
    ["product-channel", "ProductChannel"],
    ["foo1bar", "Foo1Bar"],
    ["test1channel", "Test1Channel"],
    ["my--multi--hyphen", "MyMultiHyphen"],
    ["partner--channel", "PartnerChannel"]
  ])("normalizes %s the same way Fablo does", (channel, expected) => {
    // When & Then
    expect(configtxProfileName(channel)).toEqual(expected);
  });
});

describe("createConfigtxProfiles", () => {
  it("keeps profile names unique for distinct channels", () => {
    const yaml = createConfigtxProfiles([arg("product-channel"), arg("other-channel", "partner")]);

    expect(yaml).toContain("  ProductChannel:\n    <<: *CuratorChannelDefaults");
    expect(yaml).toContain("  OtherChannel:\n    <<: *PartnerChannelDefaults");
  });

  it("names digit-containing and repeated-hyphen channels like Fablo", () => {
    // When
    const yaml = createConfigtxProfiles([arg("foo1bar"), arg("my--multi--hyphen", "partner")]);

    // Then
    expect(yaml).toContain("  Foo1Bar:\n    <<: *CuratorChannelDefaults");
    expect(yaml).toContain("  MyMultiHyphen:\n    <<: *PartnerChannelDefaults");
  });

  it("rejects digit-containing channel names that would share a configtx profile", () => {
    // When & Then
    expect(() => createConfigtxProfiles([arg("foo1bar"), arg("foo-1-bar", "partner")])).toThrow(
      'produce the same configtx profile "Foo1Bar"'
    );
  });

  it("rejects channel names that would share a configtx profile", () => {
    expect(() => createConfigtxProfiles([arg("foo-bar"), arg("fooBar", "partner")])).toThrow(
      'Channel names "foo-bar" and "fooBar" produce the same configtx profile "FooBar".'
    );
  });

  it.each(["curator-channel", "partner-channel", "partner--channel", "CuratorChannel"])(
    "rejects channel %s that would override a built-in configtx profile",
    (channel) => {
      // When & Then
      expect(() => createConfigtxProfiles([arg(channel)])).toThrow(/reserved for a built-in profile/);
    }
  );

  it("emits a profile once when the same channel is listed more than once", () => {
    const yaml = createConfigtxProfiles([arg("product-channel"), arg("product-channel")]);

    expect(yaml.match(/ProductChannel:/g)).toHaveLength(1);
  });
});

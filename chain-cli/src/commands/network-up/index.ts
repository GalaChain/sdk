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
import { Flags } from "@oclif/core";

import dotenv from "dotenv";
import { Fablo, FabloConfig } from "fablo";
import * as fs from "fs";
import { readFileSync, writeFileSync } from "fs";
import camelCase from "lodash/camelCase";
import upperFirst from "lodash/upperFirst";
import path from "path";

import BaseCommand from "../../base-command";
import { getCPPs } from "../../connection-profile";
import { defaultFabloRoot } from "../../consts";
import { execSyncStdio } from "../../exec-sync";
import { assertOperationNameParts, saveApiConfig } from "../../galachain-utils";

const defaultChaincodeDir = ".";

export interface SingleArg {
  channel: string;
  channelType: "curator" | "partner";
  chaincodeName: string;
  chaincodeDir: string | undefined;
}

export default class NetworkUp extends BaseCommand<typeof NetworkUp> {
  static override aliases = ["network:up"];

  static override description =
    "Start the chaincode, browser-api, and ops-api (in non-watch mode). Supported on macOS and Linux.";

  static override examples = [
    "galachain network:up -C=product-channel -t=curator -n=basic-product -d=./ --envConfig=./.dev-env --watch",
    "galachain network:up -C=product-channel -t=curator -n=basic-product -d=./ --envConfig=./.dev-env"
  ];

  static override flags = {
    channel: Flags.string({
      char: "C",
      description: "Channel name.",
      required: true,
      multiple: true
    }),
    channelType: Flags.string({
      char: "t",
      description:
        'Channel type. Can be "curator" or "partner". It means whether this is a chaincode managed by CuratorOrg or PartnerOrg.',
      required: true,
      options: ["curator", "partner"],
      multiple: true
    }),
    chaincodeName: Flags.string({
      char: "n",
      description: "Chaincode name.",
      required: true,
      multiple: true
    }),
    chaincodeDir: Flags.string({
      char: "d",
      description:
        "Root directory of chaincode source, relative to the current directory. " +
        `By default '${defaultChaincodeDir}' is used for every chaincode when this flag is omitted.`,
      multiple: true
    }),
    fabloRoot: Flags.string({
      char: "r",
      description:
        "Root directory of target network. " +
        "Must not be the same as chaincodeDir and must not contain chaincodeDir. " +
        "It may be inside chaincodeDir, as the default is, if it is listed in that directory's .dockerignore. " +
        `By default '${defaultFabloRoot}' is used.`,
      default: defaultFabloRoot
    }),
    envConfig: Flags.string({
      char: "e",
      description: "Path to .env file to be used for chaincodes."
    }),
    watch: Flags.boolean({
      char: "w",
      description: "Enable watch mode (live chaincode reload)."
    }),
    contracts: Flags.string({
      char: "o",
      description: "Contract names in a JSON format.",
      multiple: true
    }),
    "no-rest-api": Flags.boolean({
      description: "Do not start GalaChain REST API services."
    }),
    "no-chain-browser": Flags.boolean({
      description: "Do not start GalaChain Browser."
    })
  };

  async run(): Promise<void> {
    assertNetworkUpPlatform();
    const { flags } = await this.parse(NetworkUp);
    customValidation(flags);

    const fabloRoot = path.resolve(flags.fabloRoot);
    const apiConfigPath = path.resolve(fabloRoot, "api-config.json");

    const singleArgs = reduce(flags).map((a) => ({
      ...a,
      chaincodeDir: a.chaincodeDir ?? defaultChaincodeDir
    }));

    // The API config, connection profiles, network scripts and chaincode .env files below are
    // overwritten with this run's requested settings before Fablo attempts to reconfigure an
    // existing generated network. Fablo's "up" command can still reject that reconfiguration (for
    // example an incompatible existing crypto-config), leaving the existing network running under
    // its old settings while these files already describe the rejected new ones. Back them up
    // before the first write so any failure up to a successful "up" puts the previous files back.
    // The Fablo configuration Fablo itself regenerates is intentionally not restored.
    const backup = backupFiles(
      networkUpBackupPaths(
        fabloRoot,
        apiConfigPath,
        flags.envConfig ? singleArgs.map((a) => a.chaincodeDir) : []
      )
    );

    // Connection profiles and the watch child must see the same selected environment.
    const networkEnv = watchEnv(fabloRoot, flags.envConfig);
    const localhostName = localhostNameFrom(networkEnv);
    console.log("Network root directory:", fabloRoot);

    const fabloConfig = flags.watch ? "fablo-config-dev-mode.json" : "fablo-config-default.json";

    try {
      // Generate API config content
      if (flags.contracts) {
        console.log("Processing api-config.json with contracts: " + flags.contracts);
        await saveApiConfig(fabloRoot, flags.contracts, flags.channel, flags.chaincodeName);
      }

      // The REST API reads api-config.json to route to the started channels and chaincodes.
      // Require and validate it before provisioning, so a missing or stale file fails fast
      // instead of after the network has been brought up.
      if (!flags.watch && !flags["no-rest-api"]) {
        assertApiConfigMatchesNetwork(apiConfigPath, flags.channel ?? [], flags.chaincodeName ?? []);
      }

      copyNetworkScriptsTo(fabloRoot);

      await Fablo.directory(fabloRoot)
        .then(() => saveConnectionProfiles(fabloRoot, flags.watch, flags.channel ?? [], localhostName))
        .config(fabloConfig, (cfg) => updatedFabloConfig(cfg, fabloRoot, singleArgs))
        .then(() => updateConfigTxWithChannelProfile(fabloRoot, singleArgs))
        .then(() =>
          copyEnvFile(
            fabloRoot,
            flags.envConfig,
            singleArgs.map((a) => a.chaincodeDir)
          )
        )
        .execute("up");
    } catch (error) {
      restoreFiles(backup);
      throw error;
    }

    startNetworkServices(fabloRoot, flags, apiConfigPath);

    printTestAdminCredentials(fabloRoot);

    if (flags.watch) {
      startChaincodeInWatchMode(fabloRoot, singleArgs, networkEnv);
    }
  }
}

export function assertNetworkUpPlatform(platform: NodeJS.Platform = process.platform): void {
  if (platform === "win32") {
    throw new Error(
      "galachain network-up is not supported on Windows because the local network requires bash scripts."
    );
  }
}

interface NetworkServicesFlags {
  watch: boolean;
  "no-rest-api": boolean;
  "no-chain-browser": boolean;
}

function startNetworkServices(fabloRoot: string, flags: NetworkServicesFlags, apiConfigPath: string): void {
  try {
    // Start browser-api only if not disabled by flags
    if (!flags["no-chain-browser"]) {
      startBrowserApi(fabloRoot);
    }

    // Start ops-api only in non-watch mode, and if not disabled by flags
    if (!flags.watch && !flags["no-rest-api"]) {
      startOpsApi(fabloRoot, apiConfigPath);
    }
  } catch (error) {
    console.error("Failed to start network services:", error);
    throw error;
  }
}

function startBrowserApi(fabloRoot: string): void {
  try {
    const commands = [
      `cd "${fabloRoot}/browser-api"`,
      "./browser-api-compose.sh up",
      "./browser-api-compose.sh success-message"
    ];

    execSyncStdio(commands.join(" && "));
  } catch (error) {
    console.error("Failed to start browser-api:", error);
    throw error;
  }
}

function startOpsApi(fabloRoot: string, apiConfigPath: string): void {
  try {
    const commands = [`cd "${fabloRoot}/ops-api"`, `./ops-api.sh up "${fabloRoot}" "${apiConfigPath}"`];

    execSyncStdio(commands.join(" && "));
  } catch (error) {
    console.error("Failed to start ops-api:", error);
    throw error;
  }
}

function printTestAdminCredentials(fabloRoot: string): void {
  const commands = [
    `echo "Dev admin private key which you can use for signing transactions is located at:"`,
    `echo "  $(cd "${fabloRoot}" && pwd)/dev-admin-key/dev-admin.priv.hex.txt"`
  ];
  execSyncStdio(commands.join(" && "));
}

// Pass the selected network root to the watch helper so its cleanup prunes that network
// rather than resolving a default root relative to the chaincode directory.
export function watchModeCommand(fabloRoot: string, chaincodeName: string): string {
  const commands = [
    `cd "${fabloRoot}"`,
    `./chaincode-dev-start.sh "watch" "${chaincodeName}" "${fabloRoot}"`
  ];
  return commands.join(" && ");
}

// bin/run preloads a project .env before this command processes --envConfig and lists the keys
// that preload added in GALACHAIN_CLI_PRELOADED_ENV_KEYS. When --envConfig selects a file, drop
// those keys here and layer the selected file underneath the rest of the environment, so the
// watch child process picks up the selected file's values instead of ones left over from
// whatever .env bin/run preloaded, while a real shell export for the same key still takes
// precedence over the file. Without --envConfig there is no selected file to prefer, so keep the
// inherited environment as-is, preloaded keys included.
export function watchEnv(
  fabloRoot: string,
  envConfigPath: string | undefined,
  processEnv: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
  if (!envConfigPath) {
    return processEnv;
  }

  const staleKeys = new Set(
    (processEnv.GALACHAIN_CLI_PRELOADED_ENV_KEYS ?? "").split(",").filter((key) => key.length > 0)
  );
  const shellEnv: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(processEnv)) {
    if (!staleKeys.has(key)) {
      shellEnv[key] = value;
    }
  }

  const fileEnv = dotenv.parse(readFileSync(path.resolve(fabloRoot, "..", envConfigPath)));
  return { ...fileEnv, ...shellEnv };
}

export function localhostNameFrom(env: NodeJS.ProcessEnv): string {
  return env.LOCALHOST_NAME ?? "localhost";
}

function startChaincodeInWatchMode(fabloRoot: string, args: SingleArg[], env: NodeJS.ProcessEnv): void {
  execSyncStdio(watchModeCommand(fabloRoot, args[0].chaincodeName), env);
}

// Restrict to owner read/write so a copied secret does not pick up a broader mode than its
// source, either from the umask on creation or from an existing destination's own permissions.
const envFileMode = 0o600;

export function copyEnvFile(
  fabloRoot: string,
  envConfigPath: string | undefined,
  chaincodeDirs: string[]
): void {
  if (!envConfigPath) {
    return;
  }

  const envConfig = readFileSync(path.resolve(fabloRoot, "..", envConfigPath)).toString();
  chaincodeDirs.forEach((dir) => {
    const chaincodeEnvPath = chaincodeEnvFilePath(dir);
    // Tighten an existing destination before writing so its secret contents are never
    // written under broader permissions the file may already carry. A newly created file
    // gets envFileMode straight from writeFileSync, so it only needs the mode option.
    if (fs.existsSync(chaincodeEnvPath)) {
      fs.chmodSync(chaincodeEnvPath, envFileMode);
    }
    writeFileSync(chaincodeEnvPath, envConfig, { mode: envFileMode });
  });
}

function apiConfigPairKey(channel: string, chaincodeName: string): string {
  return `${channel} ${chaincodeName}`;
}

// Collect the (channel, chaincode) pairs an api-config.json routes to, failing on a malformed file.
// The same rules the REST API applies when it loads api-config.json, so a file it would reject
// fails here, before the network is provisioned.
const SAFE_API_PATH_SEGMENT = /^[A-Za-z0-9_-]+$/;

function apiConfigPairs(parsed: unknown, apiConfigPath: string): Set<string> {
  const invalid = (reason: string) =>
    new Error(`Error: API configuration at "${apiConfigPath}" is invalid: ${reason}.`);
  const isRecord = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === "object" && !Array.isArray(value);
  const isName = (value: unknown): value is string => typeof value === "string" && value.length > 0;
  const isPathFragment = (value: unknown): value is string =>
    typeof value === "string" && SAFE_API_PATH_SEGMENT.test(value);
  const assertOnlyKeys = (value: Record<string, unknown>, allowed: string[], where: string) => {
    const unknownKey = Object.keys(value).find((key) => !allowed.includes(key));
    if (unknownKey !== undefined) {
      throw invalid(`${where} has an unsupported property "${unknownKey}"`);
    }
  };

  if (!isRecord(parsed)) {
    throw invalid("expected an object");
  }
  assertOnlyKeys(parsed, ["channels"], "the file");
  const channels = parsed.channels;
  if (!Array.isArray(channels) || channels.length === 0) {
    throw invalid('"channels" must be a non-empty list');
  }

  const pairs = new Set<string>();
  const channelNames = new Set<string>();
  const channelPaths = new Set<string>();
  channels.forEach((channel, i) => {
    const where = `channel ${i}`;
    if (!isRecord(channel)) {
      throw invalid(`${where} is not an object`);
    }
    assertOnlyKeys(channel, ["channelName", "contracts", "pathFragment", "asLocalHost"], where);
    const { channelName, contracts, pathFragment, asLocalHost } = channel;
    if (!isName(channelName)) {
      throw invalid(`${where} has no channel name`);
    }
    if (!isPathFragment(pathFragment)) {
      throw invalid(`channel "${channelName}" has an invalid path fragment`);
    }
    if (asLocalHost !== undefined && typeof asLocalHost !== "boolean") {
      throw invalid(`channel "${channelName}" has a non-boolean "asLocalHost"`);
    }
    if (channelNames.has(channelName) || channelPaths.has(pathFragment)) {
      throw invalid(`channel "${channelName}" or its path fragment is listed more than once`);
    }
    channelNames.add(channelName);
    channelPaths.add(pathFragment);
    if (!Array.isArray(contracts) || contracts.length === 0) {
      throw invalid(`channel "${channelName}" must list at least one contract`);
    }

    const contractKeys = new Set<string>();
    const contractPaths = new Set<string>();
    contracts.forEach((contract, j) => {
      const contractWhere = `contract ${j} of channel "${channelName}"`;
      if (!isRecord(contract)) {
        throw invalid(`${contractWhere} is not an object`);
      }
      assertOnlyKeys(contract, ["chaincodeName", "contractName", "pathFragment"], contractWhere);
      const { chaincodeName, contractName, pathFragment: contractPath } = contract;
      if (!isName(chaincodeName) || !isName(contractName)) {
        throw invalid(`${contractWhere} needs a chaincode name and a contract name`);
      }
      try {
        assertOperationNameParts({ channel: channelName, chaincode: chaincodeName, contract: contractName });
      } catch (e) {
        throw invalid(`${contractWhere}: ${(e as Error).message}`);
      }
      if (!isPathFragment(contractPath)) {
        throw invalid(`${contractWhere} has an invalid path fragment`);
      }
      const contractKey = JSON.stringify([chaincodeName, contractName]);
      if (contractKeys.has(contractKey) || contractPaths.has(contractPath)) {
        throw invalid(`${contractWhere} or its path fragment is listed more than once`);
      }
      contractKeys.add(contractKey);
      contractPaths.add(contractPath);
      pairs.add(apiConfigPairKey(channelName, chaincodeName));
    });
  });
  return pairs;
}

// REST startup needs an api-config.json that describes exactly the channels and chaincodes being
// started. Require the file and reject one that is missing, malformed, or left over from a different
// network, rather than relying on its existence alone.
export function assertApiConfigMatchesNetwork(
  apiConfigPath: string,
  channels: string[],
  chaincodeNames: string[]
): void {
  if (!fs.existsSync(apiConfigPath)) {
    throw new Error(
      `Error: REST API startup requires an API configuration at "${apiConfigPath}". ` +
        "Pass --contracts to generate it, create the file before starting the network, " +
        "or start with --no-rest-api."
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(apiConfigPath, "utf-8"));
  } catch (error) {
    throw new Error(`Error: API configuration at "${apiConfigPath}" is not valid JSON.`);
  }

  const configured = apiConfigPairs(parsed, apiConfigPath);
  const requested = new Set(channels.map((channel, i) => apiConfigPairKey(channel, chaincodeNames[i])));

  const missing = [...requested].filter((pair) => !configured.has(pair));
  const extra = [...configured].filter((pair) => !requested.has(pair));
  if (missing.length > 0 || extra.length > 0) {
    throw new Error(
      `Error: API configuration at "${apiConfigPath}" does not match the requested network. ` +
        "Pass --contracts to regenerate it, or update the file so its channels and chaincodes " +
        "match the ones being started."
    );
  }
}

function updateConfigTxWithChannelProfile(fabloRoot: string, args: SingleArg[]) {
  const update = createConfigtxProfiles(args);
  const configtxFilePath = path.resolve(fabloRoot, "configtx-policies.yml");
  fs.appendFileSync(configtxFilePath, update);
}

// Fablo derives each channel's configtx profile name with Lodash camelCase() then upperFirst().
// Use the same calculation so overrides target the profile Fablo actually generates.
export function configtxProfileName(channel: string): string {
  return upperFirst(camelCase(channel));
}

// Profiles defined in network/configtx-policies.yml. Channel profiles are appended to that file,
// so they must not reuse these names.
const builtInConfigtxProfileNames = ["CuratorChannel", "PartnerChannel"];

export function assertUniqueConfigtxProfileNames(channels: string[]): void {
  const profileToChannel = new Map<string, string>();
  channels.forEach((channel) => {
    const profileName = configtxProfileName(channel);
    if (builtInConfigtxProfileNames.includes(profileName)) {
      throw new Error(
        `Error: Channel name "${channel}" produces the configtx profile "${profileName}", which is reserved for a built-in profile. Use a different channel name.`
      );
    }
    const existing = profileToChannel.get(profileName);
    if (existing !== undefined && existing !== channel) {
      throw new Error(
        `Error: Channel names "${existing}" and "${channel}" produce the same configtx profile "${profileName}". Use channel names that keep profile names unique.`
      );
    }
    profileToChannel.set(profileName, channel);
  });
}

export function createConfigtxProfiles(args: SingleArg[]): string {
  assertUniqueConfigtxProfileNames(args.map((arg) => arg.channel));

  const profiles: string[] = [];
  const seenProfiles = new Set<string>();
  args.forEach(({ channel, channelType }) => {
    const profileName = configtxProfileName(channel);
    if (seenProfiles.has(profileName)) {
      return;
    }
    seenProfiles.add(profileName);
    const configtxProfileDefaults =
      channelType === "curator" ? "CuratorChannelDefaults" : "PartnerChannelDefaults";
    profiles.push(`  ${profileName}:\n    <<: *${configtxProfileDefaults}`);
  });
  return `\n${profiles.join("\n")}`;
}

export function updatedFabloConfig(
  initialCfg: FabloConfig,
  fabloRoot: string,
  args: SingleArg[]
): FabloConfig {
  return args.reduce((cfg, arg) => updatedFabloConfigWithEntry(cfg, fabloRoot, arg), initialCfg);
}

function updatedFabloConfigWithEntry(
  initialCfg: FabloConfig,
  fabloRoot: string,
  arg: SingleArg
): FabloConfig {
  const updated = JSON.parse(JSON.stringify(initialCfg)); // deep copy
  const channelExists = updated.channels.find((c: { name: string }) => c.name === arg.channel);

  if (!channelExists) {
    const newChannel = {
      name: arg.channel,
      ordererGroup: "group1",
      orgs: [
        {
          name: "CuratorOrg",
          peers: ["peer0"]
        },
        {
          name: "PartnerOrg1",
          peers: ["peer0"]
        }
      ]
    };
    updated.channels.push(newChannel);
  }

  const absoluteChaincodeDir = path.resolve(arg.chaincodeDir ?? "./");
  const relativeChaincodeDir = path.relative(fabloRoot, absoluteChaincodeDir);

  updated.chaincodes.push({
    name: arg.chaincodeName,
    version: "0.0.1",
    lang: "node",
    channel: arg.channel,
    directory: relativeChaincodeDir
  });

  return updated;
}

export function chaincodeDirsForChannels(channels: string[], chaincodeDir: string[] | undefined): string[] {
  if (!chaincodeDir || chaincodeDir.length === 0) {
    return channels.map(() => defaultChaincodeDir);
  }
  return chaincodeDir;
}

export function assertNetworkRootOutsideChaincodeDirs(fabloRoot: string, chaincodeDirs: string[]): void {
  const networkRoot = path.resolve(fabloRoot);
  chaincodeDirs.forEach((dir) => {
    const chaincodeDirectory = path.resolve(dir);
    if (isEqualOrInside(networkRoot, chaincodeDirectory)) {
      throw new Error(
        `Error: Network root "${networkRoot}" must not equal chaincode directory "${chaincodeDirectory}" or contain it.`
      );
    }
  });
}

/**
 * A network root inside a chaincode directory holds network crypto material, so it must be listed in that
 * directory's .dockerignore. Otherwise the material is sent to the chaincode image build.
 */
export function assertNetworkRootIgnoredByDocker(fabloRoot: string, chaincodeDirs: string[]): void {
  const networkRoot = path.resolve(fabloRoot);
  new Set(chaincodeDirs.map((dir) => path.resolve(dir))).forEach((chaincodeDirectory) => {
    if (!isEqualOrInside(chaincodeDirectory, networkRoot)) {
      return;
    }

    const relativeRoot = path.relative(chaincodeDirectory, networkRoot).split(path.sep).join("/");
    const dockerignorePath = path.join(chaincodeDirectory, ".dockerignore");
    const rules = fs.existsSync(dockerignorePath)
      ? readFileSync(dockerignorePath, "utf-8")
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line.length > 0 && !line.startsWith("#"))
          .map((line) => {
            const negate = line.startsWith("!");
            return { negate, pattern: cleanDockerignorePattern(negate ? line.slice(1) : line) };
          })
      : [];

    if (!isRootFullyIgnored(relativeRoot, rules)) {
      throw new Error(
        `Error: Network root "${networkRoot}" is inside chaincode directory "${chaincodeDirectory}" ` +
          `and is not listed in "${dockerignorePath}" without being re-included by a later "!" rule. ` +
          `Add "${relativeRoot}" to that file and do not re-include it or anything inside it.`
      );
    }

    console.warn(
      `Warning: Network root "${networkRoot}" is inside chaincode directory "${chaincodeDirectory}" ` +
        `and is listed in "${dockerignorePath}". That file only applies to the Docker image build. ` +
        "Fabric chaincode packaging packages the chaincode directory directly and does not read " +
        `".dockerignore", so the network's generated keys under the network root can still end up ` +
        "in the locally installed chaincode package. Place the network root outside the chaincode " +
        "directory to keep generated keys out of the installed package."
    );
  });
}

// Walks the .dockerignore rules in file order, since a later "!" rule can undo an earlier exclusion
// of the same path, or re-include a descendant of it. A descendant re-inclusion leaves part of the
// subtree unprotected even though its ignore state can't be fully resolved here, so it is treated as
// not ignored.
function isRootFullyIgnored(relativeRoot: string, rules: { negate: boolean; pattern: string }[]): boolean {
  let ignored = false;
  for (const { negate, pattern } of rules) {
    // Docker treats "\\" as an escape character in patterns, which the matcher below does not
    // interpret, so a "!" rule using it could re-include the root without being recognized.
    if (negate && pattern.includes("\\")) {
      return false;
    }
    if (negate && negatedPatternMatchesInsideRoot(pattern, relativeRoot)) {
      return false;
    }
    if (negate && patternMatchesRootOrAbove(pattern, relativeRoot)) {
      // A negated glob such as "!*" or "!test-*" re-includes the whole root subtree by matching the
      // root directory itself or an ancestor of it, even though it names no literal path. Toggle the
      // ignore state so a later exclude can still re-protect the root, matching the literal case below.
      ignored = false;
      continue;
    }
    if (pattern === relativeRoot || relativeRoot.startsWith(`${pattern}/`)) {
      ignored = !negate;
    }
  }
  return ignored;
}

// Cleans a pattern the way Docker does before matching: "." and ".." segments and repeated or
// trailing slashes are resolved, so "other/../test-network" names "test-network", and a leading
// slash is dropped.
function cleanDockerignorePattern(pattern: string): string {
  const cleaned = path.posix.normalize(pattern).replace(/^\/+/, "").replace(/\/+$/, "");
  return cleaned === "." ? "" : cleaned;
}

// A "!" rule can re-include part of the excluded subtree without naming the root path. Besides a
// literal descendant such as "!test-network/keep", a glob such as "!**/*.pem" also re-includes files
// under the network root, so the layout is rejected whenever a negated pattern can match any path
// inside the root. Supports the "*", "?", "[...]" and "**" wildcards docker honours in these files.
function negatedPatternMatchesInsideRoot(pattern: string, relativeRoot: string): boolean {
  const patternSegments = pattern.split("/");
  const rootSegments = relativeRoot.split("/");

  const canMatchInside = memoizeSegmentMatch((p, r, recurse) => {
    if (r === rootSegments.length) {
      return p < patternSegments.length; // whole root matched; a remaining segment reaches a descendant
    }
    if (p === patternSegments.length) {
      return false; // pattern ran out before covering the whole root
    }
    if (patternSegments[p] === "**") {
      return recurse(p + 1, r) || recurse(p, r + 1);
    }
    return matchesSegment(patternSegments[p], rootSegments[r]) && recurse(p + 1, r + 1);
  });

  return canMatchInside(0, 0);
}

// Each (pattern segment, root segment) pair is evaluated at most once, so repeated "**" segments
// cost at most patternSegments × rootSegments steps instead of growing exponentially.
function memoizeSegmentMatch(
  step: (p: number, r: number, recurse: (p: number, r: number) => boolean) => boolean
): (p: number, r: number) => boolean {
  const results = new Map<string, boolean>();
  const recurse = (p: number, r: number): boolean => {
    const key = `${p}/${r}`;
    const known = results.get(key);
    if (known !== undefined) {
      return known;
    }
    const result = step(p, r, recurse);
    results.set(key, result);
    return result;
  };
  return recurse;
}

// A "!" rule can also re-include the whole root subtree by matching the root directory itself or an
// ancestor of it — including through a glob such as "!*" or "!test-*" that names no literal path.
// Returns true when the pattern matches the root exactly or an ancestor directory (so the entire
// subtree is re-included), as opposed to a descendant strictly inside it.
function patternMatchesRootOrAbove(pattern: string, relativeRoot: string): boolean {
  const patternSegments = pattern.split("/");
  const rootSegments = relativeRoot.split("/");

  const matches = memoizeSegmentMatch((p, r, recurse) => {
    if (p === patternSegments.length) {
      return r > 0; // consumed a non-empty prefix of the root: the root itself or an ancestor of it
    }
    if (r === rootSegments.length) {
      return false; // whole root consumed but pattern continues, so it reaches a descendant instead
    }
    if (patternSegments[p] === "**") {
      return recurse(p + 1, r) || recurse(p, r + 1);
    }
    return matchesSegment(patternSegments[p], rootSegments[r]) && recurse(p + 1, r + 1);
  });

  return matches(0, 0);
}

type SegmentToken =
  | { kind: "star" }
  | { kind: "any" }
  | { kind: "literal"; char: string }
  | { kind: "class"; negated: boolean; ranges: [string, string][] };

// Splits one .dockerignore glob segment into tokens. Adjacent "*" collapse into one, since they
// match the same strings.
function tokenizeSegment(patternSegment: string): SegmentToken[] {
  const tokens: SegmentToken[] = [];
  for (let i = 0; i < patternSegment.length; i++) {
    const ch = patternSegment[i];
    if (ch === "*") {
      if (tokens[tokens.length - 1]?.kind !== "star") {
        tokens.push({ kind: "star" });
      }
    } else if (ch === "?") {
      tokens.push({ kind: "any" });
    } else if (ch === "[") {
      i += 1;
      const negated = patternSegment[i] === "^";
      if (negated) {
        i += 1;
      }
      const ranges: [string, string][] = [];
      while (i < patternSegment.length && patternSegment[i] !== "]") {
        const low = patternSegment[i];
        if (patternSegment[i + 1] === "-" && i + 2 < patternSegment.length && patternSegment[i + 2] !== "]") {
          ranges.push([low, patternSegment[i + 2]]);
          i += 3;
        } else {
          ranges.push([low, low]);
          i += 1;
        }
      }
      tokens.push({ kind: "class", negated, ranges });
    } else {
      tokens.push({ kind: "literal", char: ch });
    }
  }
  return tokens;
}

function tokenMatches(token: SegmentToken, char: string): boolean {
  switch (token.kind) {
    case "any":
      return true;
    case "literal":
      return token.char === char;
    case "class":
      return token.ranges.some(([low, high]) => low <= char && char <= high) !== token.negated;
    default:
      return false;
  }
}

// Matches a single path segment against one .dockerignore glob segment ("*", "?" and "[...]").
// Uses the standard wildcard walk that only returns to the most recent "*", so the work is at most
// pattern length × value length, whatever the number or placement of the stars.
function matchesSegment(patternSegment: string, value: string): boolean {
  const tokens = tokenizeSegment(patternSegment);
  let t = 0;
  let v = 0;
  let starToken = -1;
  let starValue = 0;
  while (v < value.length) {
    if (t < tokens.length && tokens[t].kind === "star") {
      starToken = t;
      starValue = v;
      t += 1;
    } else if (t < tokens.length && tokenMatches(tokens[t], value[v])) {
      t += 1;
      v += 1;
    } else if (starToken >= 0) {
      t = starToken + 1;
      starValue += 1;
      v = starValue;
    } else {
      return false;
    }
  }
  while (t < tokens.length && tokens[t].kind === "star") {
    t += 1;
  }
  return t === tokens.length;
}

function isEqualOrInside(directory: string, candidate: string): boolean {
  const relative = path.relative(directory, candidate);
  return (
    relative === "" ||
    (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative))
  );
}

export function customValidation(flags: any): void {
  flags.chaincodeDir = chaincodeDirsForChannels(flags.channel ?? [], flags.chaincodeDir);
  const { channel, channelType, chaincodeName, chaincodeDir, envConfig, fabloRoot } = flags;

  /*
    SECURITY: Allowlist validation to prevent command injection.
    Using allowlist (specifying what IS allowed) rather than blocklist (what's NOT allowed)
    because blocklists are prone to bypass via overlooked dangerous characters.
  */

  // Allowlist for names: alphanumeric, hyphen, dot only. Underscore is excluded because channel and
  // chaincode names are joined with "_" in signed operation names, and the chain rejects a name
  // that contains it.
  const allowedNameChars = /^[a-zA-Z0-9.-]+$/;
  // Allowlist for paths: alphanumeric, hyphen, underscore, dot, forward slash only
  const allowedPathChars = /^[a-zA-Z0-9._/-]+$/;

  const maxLengthName = 64;
  const maxLengthPath = 256;

  // Transform envConfig and fabloRoot to arrays to use the same validation
  const envConfigArray = [envConfig].filter(Boolean);
  const fabloRootArray = [fabloRoot].filter(Boolean);

  // Validate name-like flags (channel, channelType, chaincodeName)
  // Only alphanumeric, hyphen, underscore, and dot allowed
  const nameFlags = [channel, channelType, chaincodeName];
  nameFlags.forEach((arr: string[]) => {
    arr?.forEach((flag: string) => {
      if (flag.length > maxLengthName) {
        throw new Error(`Error: Flag "${flag}" is too long. Maximum length is ${maxLengthName} characters.`);
      }
      if (!allowedNameChars.test(flag)) {
        throw new Error(
          `Error: Flag "${flag}" contains invalid characters. Only alphanumeric characters, hyphens (-), and dots (.) are allowed.`
        );
      }
    });
  });

  // Validate path-like flags (chaincodeDir, envConfig, fabloRoot)
  // Only alphanumeric, hyphen, underscore, dot, and forward slash allowed
  const pathFlags = [chaincodeDir, envConfigArray, fabloRootArray];
  pathFlags.forEach((arr: string[]) => {
    arr?.forEach((flag: string) => {
      if (flag.length > maxLengthPath) {
        throw new Error(`Error: Path "${flag}" is too long. Maximum length is ${maxLengthPath} characters.`);
      }
      if (!allowedPathChars.test(flag)) {
        throw new Error(
          `Error: Path "${flag}" contains invalid characters. Only alphanumeric characters, hyphens (-), underscores (_), dots (.), and forward slashes (/) are allowed.`
        );
      }
    });
  });

  /*
    Check if chaincodeDir and envConfig are valid paths
  */
  if (chaincodeDir) {
    chaincodeDir.forEach((dir: string) => {
      if (!fs.existsSync(dir)) {
        throw new Error(`Error: Chaincode directory ${dir} does not exist.`);
      }
    });
  }
  if (envConfig && !fs.existsSync(path.resolve(fabloRoot, "..", envConfig))) {
    throw new Error(`Error: Env config file ${envConfig} does not exist.`);
  }

  /*
    The same number of parameters for chaincode, channelTyle, chaincode and chaincodeDir is required
  */
  if (
    channel.length !== channelType.length ||
    channel.length !== chaincodeName.length ||
    channel.length !== chaincodeDir.length
  ) {
    throw new Error(
      `Error: Specified ${channel.length} channel names, ${channelType.length} channel types, ${chaincodeName.length} chaincodes and ${chaincodeDir.length} chaincode directories. All parameters must have the same number of values.`
    );
  }

  /*
    Channel types need to be consistend
  */
  channel.reduce((types: Map<string, "curator" | "partner">, ch: string, i: number) => {
    const existing = types.get(ch);
    if (existing === undefined) {
      types.set(ch, channelType[i]);
      return types;
    } else if (existing !== channelType[i]) {
      throw new Error(
        `Error: Channel ${ch} is provided both as ${existing} and ${channelType[i]}. It should be consistent.`
      );
    } else {
      return types;
    }
  }, new Map<string, "curator" | "partner">());

  /*
    (channel, chaincodeName) pairs should be unique
  */
  channel
    .map((ch: any, i: string | number) => `(${ch}, ${chaincodeName[i]})`)
    .forEach((pair: string, i: number, arr: string[]) => {
      if (arr.filter((p) => p === pair).length > 1) {
        throw new Error(`Error: Found non-unique channel-chaincode pair: ${pair}`);
      }
    });

  assertUniqueConfigtxProfileNames(channel);

  /*
    Watch mode
  */
  if (flags.watch) {
    if (chaincodeName.length !== 1) {
      throw new Error("Error: Watch mode suports only a network with a single chaincode.");
    }
  }

  assertNetworkRootOutsideChaincodeDirs(fabloRoot, chaincodeDir);
  assertNetworkRootIgnoredByDocker(fabloRoot, chaincodeDir);
}

function reduce(args: any): SingleArg[] {
  return args.chaincodeName.map((chaincodeName: unknown, i: number) => ({
    chaincodeName,
    chaincodeDir: args.chaincodeDir?.[i],
    channel: args.channel[i],
    channelType: args.channelType[i]
  }));
}

function chaincodeEnvFilePath(chaincodeDir: string): string {
  return path.resolve("./", chaincodeDir, ".env");
}

function networkScriptsSourceDir(): string {
  return path.resolve(require.resolve("."), "../../../network");
}

function filesUnder(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(dir, entry.name);
    return entry.isDirectory() ? filesUnder(entryPath) : [entryPath];
  });
}

// Every file network-up overwrites before a successful Fablo "up": the API config, the client
// connection profiles, the copied network scripts and the chaincode .env files.
export function networkUpBackupPaths(
  fabloRoot: string,
  apiConfigPath: string,
  envChaincodeDirs: string[],
  scriptsSourceDir: string = networkScriptsSourceDir()
): string[] {
  const scriptTargets = filesUnder(scriptsSourceDir).map((source) =>
    path.resolve(fabloRoot, path.relative(scriptsSourceDir, source))
  );
  return Array.from(
    new Set([
      ...clientProfilePaths(fabloRoot, apiConfigPath),
      ...scriptTargets,
      ...envChaincodeDirs.map(chaincodeEnvFilePath)
    ])
  );
}

function copyNetworkScriptsTo(targetPath: string): void {
  const sourceScriptsDir = networkScriptsSourceDir();
  try {
    // Using Node.js fs instead of shell commands (safe from command injection)
    fs.mkdirSync(targetPath, { recursive: true });
    fs.cpSync(sourceScriptsDir, targetPath, { recursive: true });

    // List files for informational output
    const files = fs.readdirSync(targetPath);
    console.log(`Copied network scripts to ${targetPath}:`, files.join(", "));
  } catch (error) {
    console.error("Failed to copy network scripts:", error);
    throw error;
  }
}

function saveConnectionProfiles(
  fabloRoot: string,
  isWatchMode: boolean,
  channelNames: string[],
  localhostName: string
): void {
  const cryptoConfigRoot = path.resolve(fabloRoot, "fablo-target/fabric-config/crypto-config");

  // Generate connection profiles for all services
  const cppsLocal = getCPPs(cryptoConfigRoot, channelNames, localhostName, !isWatchMode, true, !isWatchMode);
  const cppsDocker = getCPPs(
    "/crypto-config",
    channelNames,
    localhostName,
    !isWatchMode,
    false,
    !isWatchMode
  );

  // Save connection profiles for ops-api and e2e tests
  const cppLocalDir = path.resolve(fabloRoot, "connection-profiles");
  fs.mkdirSync(cppLocalDir, { recursive: true });

  const cppPath = (org: string) => path.resolve(cppLocalDir, `cpp-${org}.json`);
  writeFileSync(cppPath("curator"), JSON.stringify(cppsLocal.curator, undefined, 2));
  writeFileSync(cppPath("partner"), JSON.stringify(cppsLocal.partner, undefined, 2));
  writeFileSync(cppPath("users"), JSON.stringify(cppsLocal.users, undefined, 2));

  const cppDockerDir = path.resolve(fabloRoot, "connection-profiles-docker");
  fs.mkdirSync(cppDockerDir, { recursive: true });

  const cppDockerPath = (org: string) => path.resolve(cppDockerDir, `cpp-${org}.json`);
  writeFileSync(cppDockerPath("curator"), JSON.stringify(cppsDocker.curator, undefined, 2));
  writeFileSync(cppDockerPath("partner"), JSON.stringify(cppsDocker.partner, undefined, 2));
  writeFileSync(cppDockerPath("users"), JSON.stringify(cppsDocker.users, undefined, 2));
}

// The files network-up overwrites with this run's requested settings before Fablo attempts to
// reconfigure an existing generated network: the API config plus every connection profile
// saveConnectionProfiles() writes.
export function clientProfilePaths(fabloRoot: string, apiConfigPath: string): string[] {
  const orgs = ["curator", "partner", "users"];
  const cppLocalDir = path.resolve(fabloRoot, "connection-profiles");
  const cppDockerDir = path.resolve(fabloRoot, "connection-profiles-docker");
  return [
    apiConfigPath,
    ...orgs.map((org) => path.resolve(cppLocalDir, `cpp-${org}.json`)),
    ...orgs.map((org) => path.resolve(cppDockerDir, `cpp-${org}.json`))
  ];
}

export interface FileBackup {
  path: string;
  content: Buffer | undefined;
}

export function backupFiles(paths: string[]): FileBackup[] {
  return paths.map((filePath) => ({
    path: filePath,
    content: fs.existsSync(filePath) ? readFileSync(filePath) : undefined
  }));
}

// Puts a file back to its pre-backup state: restores the previous content, or removes the file
// if it did not exist before the backup.
export function restoreFiles(backups: FileBackup[]): void {
  backups.forEach(({ path: filePath, content }) => {
    if (content === undefined) {
      if (fs.existsSync(filePath)) {
        fs.rmSync(filePath);
      }
    } else {
      writeFileSync(filePath, content);
    }
  });
}

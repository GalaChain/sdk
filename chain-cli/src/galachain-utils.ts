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
import { ux } from "@oclif/core";

import * as secp from "@noble/secp256k1";
import axios, { AxiosError } from "axios";
import fs, { promises as fsPromises } from "fs";
import { nanoid } from "nanoid";
import path from "path";
import process from "process";
import { Readable } from "stream";
import { StringDecoder } from "string_decoder";

import { ExpectedImageArchitecture, ServicePortal } from "./consts";
import { ChaincodeInfoDto, DeployChaincodeDto, GetChaincodeDeploymentDto, RegisterChaincodeDto } from "./dto";
import { BadRequestError, FetchLogsError, UnauthorizedError } from "./errors";
import { execFileSync } from "./exec-sync";
import signatures from "./signatures";
import { assertPrivateKeyFileArg, parseStringOrFileKey } from "./utils";

const ConfigFileName = ".galachainrc.json";
const PackageJsonFileName = "package.json";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const os = require("os");

const DEFAULT_PRIVATE_KEYS_DIR = ".gc-keys";
const DEFAULT_PUBLIC_KEYS_DIR = "keys";
const DEFAULT_ADMIN_PRIVATE_KEY_NAME = "gc-admin-key";
const DEFAULT_DEV_PRIVATE_KEY_NAME = "gc-dev-key";
const REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_IMAGE_INSPECTION_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_MAX_RESPONSE_BYTES = 10 * 1024 * 1024;

// One elapsed-time deadline for a whole request: key preparation, sending, and reading the full
// buffered response. Axios's own timeout only limits idle time, so a trickling body could outlast it.
function requestDeadline(signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  // AbortSignal.any exists on the supported Node versions but is missing from the bundled types.
  const withAny = AbortSignal as unknown as { any(signals: AbortSignal[]): AbortSignal };
  return signal ? withAny.any([signal, timeout]) : timeout;
}

// Resolves with the work's result, or rejects as soon as the signal aborts.
function unlessAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(signal.reason ?? new Error("Request cancelled."));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new Error("Request cancelled."));
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

function requestConfig<T extends object>(
  config: T,
  signal?: AbortSignal
): T & { timeout: number; signal?: AbortSignal; maxContentLength: number; maxBodyLength: number } {
  return {
    timeout: REQUEST_TIMEOUT_MS,
    signal,
    // Bound buffered response reads (decompressed) so a misbehaving endpoint cannot
    // force unlimited memory allocation before the body is parsed.
    maxContentLength: DEFAULT_MAX_RESPONSE_BYTES,
    maxBodyLength: DEFAULT_MAX_RESPONSE_BYTES,
    ...config
  };
}

export interface Config {
  org: string;
  channel: string;
  chaincode: string;
  tag?: string;
}

export interface LogEntry {
  message: string;
  timestamp: string;
  status: string;
}

export async function writeConfigFile(config: Config) {
  await fsPromises.writeFile(ConfigFileName, JSON.stringify(config, null, 2));
}

export async function readConfigFile(): Promise<Config> {
  try {
    return JSON.parse(await fsPromises.readFile(ConfigFileName, "utf8"));
  } catch (error) {
    throw new Error(`Can not read chain config file ${ConfigFileName}`);
  }
}

export async function readPackageJsonVersion(): Promise<string> {
  try {
    const packageJson = JSON.parse(await fsPromises.readFile(PackageJsonFileName, "utf8"));
    return packageJson.version;
  } catch (error) {
    throw new Error(`Can not find package.json file.`);
  }
}

export async function readDockerfile(): Promise<string> {
  try {
    return await fsPromises.readFile("Dockerfile", "utf8");
  } catch (error) {
    throw new Error(`Can not find Dockerfile.`);
  }
}

export async function getDeploymentResponse(params: {
  privateKey: string;
  chaincodeName: string;
  operationId?: string;
  signal?: AbortSignal;
}): Promise<ChaincodeInfoDto> {
  const getChaincodeDeploymentDto: GetChaincodeDeploymentDto = {
    operationId: params.operationId ?? nanoid(),
    chaincode: params.chaincodeName
  };

  const deadline = requestDeadline(params.signal);
  const signature = await unlessAborted(
    generateSignature(getChaincodeDeploymentDto, params.privateKey),
    deadline
  );

  const servicePortalURL = ServicePortal.GET_DEPLOYMENT_URL;

  const response = await axios
    .get(
      servicePortalURL,
      requestConfig(
        {
          headers: {
            [ServicePortal.AUTH_X_GC_KEY]: signature
          },
          params: getChaincodeDeploymentDto
        },
        deadline
      )
    )
    .catch((error) => {
      throw new Error(axiosErrorMessage(error));
    });

  return readDeploymentResponse(response.data);
}

const DEPLOYED_STATUS = "CC_DEPLOYED";

function deploymentField(data: Record<string, unknown>, field: string): string {
  const value = data[field];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Deployment response is missing ${field}.`);
  }
  return value;
}

function optionalNetwork(data: Record<string, unknown>): string | undefined {
  const value = data.network;
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "string" || value.length === 0) {
    throw new Error("Deployment response is missing network.");
  }
  return value;
}

function readSequence(data: Record<string, unknown>, required: boolean): number | undefined {
  const value = data.sequence;
  if (!required && (value === undefined || value === null)) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new Error("Deployment response is missing sequence.");
  }
  return value;
}

function readImageName(data: Record<string, unknown>, required: boolean): string | null {
  const value = data.imageName;
  if (!required && (value === undefined || value === null)) {
    return null;
  }
  if (typeof value !== "string" || value.length === 0) {
    throw new Error("Deployment response is missing imageName.");
  }
  return value;
}

export function readDeploymentResponse(data: unknown): ChaincodeInfoDto {
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("Deployment response is not an object.");
  }

  const record = data as Record<string, unknown>;
  if (
    !Array.isArray(record.developersPublicKeys) ||
    record.developersPublicKeys.some((key) => typeof key !== "string")
  ) {
    throw new Error("Deployment response is missing developersPublicKeys.");
  }

  // Pre-deployment responses legitimately omit network and sequence and report a
  // null imageName. A confirmed deployed artifact must report all of them.
  const isDeployed = record.status === DEPLOYED_STATUS;
  const network = isDeployed ? deploymentField(record, "network") : optionalNetwork(record);
  const sequence = readSequence(record, isDeployed);
  const imageName = readImageName(record, isDeployed);

  return {
    channel: deploymentField(record, "channel"),
    chaincode: deploymentField(record, "chaincode"),
    adminPublicKey: deploymentField(record, "adminPublicKey"),
    developersPublicKeys: record.developersPublicKeys as string[],
    imageName,
    status: deploymentField(record, "status"),
    lastUpdated: deploymentField(record, "lastUpdated"),
    ...(network !== undefined ? { network } : {}),
    ...(sequence !== undefined ? { sequence } : {}),
    ...(typeof record.operationId === "string" ? { operationId: record.operationId } : {}),
    ...(typeof record.imageDigest === "string" ? { imageDigest: record.imageDigest } : {})
  };
}

function imageRepository(imageTag: string): string {
  const slash = imageTag.lastIndexOf("/");
  const colon = imageTag.lastIndexOf(":");
  return colon > slash ? imageTag.slice(0, colon) : imageTag;
}

// Normalize a repository name to its fully qualified form so that familiar Docker Hub
// spellings (example, library/example, docker.io/library/example) compare as equal.
function canonicalRepository(repository: string): string {
  const slash = repository.indexOf("/");
  const firstComponent = slash === -1 ? "" : repository.slice(0, slash);
  const hasDomain =
    slash !== -1 &&
    (firstComponent.includes(".") || firstComponent.includes(":") || firstComponent === "localhost");

  let domain = hasDomain ? firstComponent : "docker.io";
  let remainder = hasDomain ? repository.slice(slash + 1) : repository;

  if (domain === "index.docker.io") {
    domain = "docker.io";
  }
  if (domain === "docker.io" && !remainder.includes("/")) {
    remainder = `library/${remainder}`;
  }

  return `${domain}/${remainder}`;
}

function registryDigest(imageTag: string, repoDigests: unknown): string {
  const repository = canonicalRepository(imageRepository(imageTag));
  const matches = Array.isArray(repoDigests)
    ? repoDigests.filter((entry): entry is string => {
        if (typeof entry !== "string") {
          return false;
        }
        const at = entry.indexOf("@");
        return at !== -1 && canonicalRepository(entry.slice(0, at)) === repository;
      })
    : [];

  if (matches.length !== 1) {
    throw new Error(
      `Docker image ${imageTag} has no single registry digest. Pull the published image before deploying.`
    );
  }

  const digest = matches[0].slice(matches[0].indexOf("@") + 1);
  if (!/^sha256:[a-f0-9]{64}$/.test(digest)) {
    throw new Error(`Docker image ${imageTag} has an unsupported registry digest ${digest}.`);
  }

  return digest;
}

export function getChaincodeImageInfo(
  imageTag: string,
  timeoutMs: number = DEFAULT_IMAGE_INSPECTION_TIMEOUT_MS
): {
  contracts: { contractName: string }[];
  imageArchitecture: string;
  imageDigest: string;
} {
  const deadline = Date.now() + timeoutMs;

  // Using execFileSync with argument array to prevent command injection
  const inspectCommandDesc = `docker inspect <imageTag>`;
  let dockerJson;
  try {
    const dockerImageInspect = execFileSync("docker", ["inspect", imageTag], timeoutMs);
    dockerJson = JSON.parse(dockerImageInspect);
  } catch (e) {
    throw new Error(`Invalid output of 'docker inspect' command:\n\n  ${inspectCommandDesc}\n\nError: ${e}`);
  }

  const imageArchitecture = dockerJson?.[0]?.Os + "/" + dockerJson?.[0]?.Architecture;
  const imageDigest = registryDigest(imageTag, dockerJson?.[0]?.RepoDigests);

  // Run the inspected image by its immutable ID rather than the tag again, so a local pull or
  // retag in between cannot pair this image's digest with another image's contract list.
  const imageId = dockerJson?.[0]?.Id;
  if (typeof imageId !== "string" || !/^sha256:[0-9a-f]{64}$/.test(imageId)) {
    throw new Error(`Docker image ${imageTag} has no valid image ID in its 'docker inspect' output.`);
  }

  if (imageArchitecture !== ExpectedImageArchitecture) {
    throw new Error(
      `Unsupported architecture ${imageArchitecture} of Docker image ${imageTag}, ` +
        `expected ${ExpectedImageArchitecture}.`
    );
  }

  // Using execFileSync with argument array to prevent command injection
  // Processing output in Node.js instead of piping to tail
  const getContractNamesCommandDesc = `docker run --rm <imageId> lib/src/cli.js get-contract-names`;
  let response = "<command-not-executed-yet>";

  const remainingTimeoutMs = deadline - Date.now();
  if (remainingTimeoutMs <= 0) {
    throw new Error(
      `There was an error while executing the following command:\n\n  ${getContractNamesCommandDesc}\n\n` +
        `Error: the deployment deadline was already reached after 'docker inspect' completed.`
    );
  }

  // Name the container so it can be removed if the client is killed at the deadline: killing
  // `docker run` does not stop the container it started.
  const containerName = `gc-contract-names-${nanoid(12).replace(/[^a-zA-Z0-9]/g, "x")}`;
  try {
    const rawOutput = execFileSync(
      "docker",
      ["run", "--rm", "--name", containerName, imageId, "lib/src/cli.js", "get-contract-names"],
      remainingTimeoutMs
    );
    // Get the last non-empty line (equivalent to `tail -n 1`)
    const lines = rawOutput.split("\n").filter((line) => line.trim() !== "");
    response = lines[lines.length - 1] ?? "";

    const json = JSON.parse(response);
    if (!Array.isArray(json)) {
      throw new Error(
        `Output of the following command is not an array:\n\n  ${getContractNamesCommandDesc}\n\n` +
          `Got the following response:\n\n  ${response}`
      );
    }
    json.forEach((n) => {
      if (typeof n?.contractName !== "string") {
        throw new Error(
          `Output of the following command is not an array of objects with 'contractName' string:\n\n  ${getContractNamesCommandDesc}\n\n` +
            `Missing 'contractName' for element ${n}. The output of the command is:\n\n  ${response}`
        );
      }
    });

    const contracts = (json as { contractName: string }[]).map(({ contractName }) => ({ contractName }));
    return { contracts, imageArchitecture, imageDigest };
  } catch (e) {
    removeContainer(containerName);
    throw new Error(
      `There was an error while executing the following command:\n\n  ${getContractNamesCommandDesc}\n\n` +
        `Error: ${e?.message}. The output is:\n\n  ${response}`
    );
  }
}

const CONTAINER_REMOVAL_TIMEOUT_MS = 10_000;

function removeContainer(containerName: string): void {
  try {
    execFileSync("docker", ["rm", "--force", containerName], CONTAINER_REMOVAL_TIMEOUT_MS);
  } catch {
    // The container may already be gone; nothing else to clean up.
  }
}

export async function deployChaincode(params: {
  privateKey: string;
  operationId: string;
  imageTag: string;
  imageDigest: string;
  chaincode: string;
  contracts: { contractName: string }[];
  signal?: AbortSignal;
}): Promise<{ operationId: string }> {
  const operationId = params.operationId;
  const dto: DeployChaincodeDto = {
    operationId,
    imageTag: params.imageTag,
    imageDigest: params.imageDigest,
    chaincode: params.chaincode,
    contracts: params.contracts
  };

  const deadline = requestDeadline(params.signal);
  const signature = await unlessAborted(generateSignature(dto, params.privateKey), deadline).catch((e) => {
    if (params.signal?.aborted) {
      throw new Error(`Deployment command deadline exceeded. (operation ID: ${operationId})`);
    }
    throw e;
  });

  // The deadline may have passed while the request was being signed.
  if (params.signal?.aborted) {
    throw new Error(`Deployment command deadline exceeded. (operation ID: ${operationId})`);
  }

  await axios
    .post(
      ServicePortal.DEPLOY_URL,
      dto,
      requestConfig(
        {
          headers: {
            [ServicePortal.AUTH_X_GC_KEY]: signature
          }
        },
        deadline
      )
    )
    .catch((error) => {
      throw new Error(`${axiosErrorMessage(error)} (operation ID: ${operationId})`);
    });

  return { operationId };
}

export async function registerChaincode(params: {
  privateKey: string;
  operationId: string;
  adminPublicKey: string;
  developersPublicKeys: string[];
  signal?: AbortSignal;
}) {
  const operationId = params.operationId;
  const dto: RegisterChaincodeDto = {
    operationId,
    channelAdminPublicKey: params.adminPublicKey,
    publicKeys: params.developersPublicKeys
  };

  const deadline = requestDeadline(params.signal);
  const signature = await unlessAborted(generateSignature(dto, params.privateKey), deadline);

  const response = await axios
    .post(
      ServicePortal.REGISTER_URL,
      dto,
      requestConfig(
        {
          headers: {
            [ServicePortal.AUTH_X_GC_KEY]: signature
          }
        },
        deadline
      )
    )
    .catch((error) => {
      throw new Error(`${axiosErrorMessage(error)} (operation ID: ${operationId})`);
    });

  return response.data;
}

// On Windows the mode option has no effect, so the file would inherit the destination folder's
// ACL. Replace it with full control for the current user only, without inheritance.
export function restrictToCurrentUserOnWindows(filePath: string): void {
  const user = process.env.USERDOMAIN
    ? `${process.env.USERDOMAIN}\\${process.env.USERNAME ?? os.userInfo().username}`
    : os.userInfo().username;
  execFileSync("icacls", [filePath, "/inheritance:r", "/grant:r", `${user}:F`]);
}

// Writes a private key so it is never readable by other users: the file is created empty, its
// access is restricted (POSIX mode, or the ACL on Windows), and only then the key is written.
// If access cannot be restricted the file is removed and the write fails.
export function writePrivateKeyFile(
  filePath: string,
  privateKey: string,
  options: {
    exclusive?: boolean;
    platform?: NodeJS.Platform;
    restrictOnWindows?: (filePath: string) => void;
  } = {}
): void {
  const platform = options.platform ?? process.platform;
  fs.writeFileSync(filePath, "", { mode: 0o600, flag: options.exclusive ? "wx" : "w" });
  if (platform === "win32") {
    try {
      (options.restrictOnWindows ?? restrictToCurrentUserOnWindows)(filePath);
    } catch (e) {
      fs.rmSync(filePath, { force: true });
      throw new Error(
        `Could not restrict access to the private key file ${filePath} to the current user, so it was not written. ${e}`
      );
    }
  }
  fs.writeFileSync(filePath, privateKey, { mode: 0o600 });
}

export async function generateKeys(projectPath: string): Promise<void> {
  const keysPath = path.join(projectPath, DEFAULT_PUBLIC_KEYS_DIR);

  const adminPrivateKey = secp.utils.bytesToHex(secp.utils.randomPrivateKey());
  const adminPublicKey = secp.utils.bytesToHex(secp.getPublicKey(adminPrivateKey));

  const devPrivateKey = secp.utils.bytesToHex(secp.utils.randomPrivateKey());
  const devPublicKey = secp.utils.bytesToHex(secp.getPublicKey(devPrivateKey));

  const chaincodeName = "gc-" + signatures.getEthAddress(adminPublicKey).toLowerCase();
  const privateKeysPath = path.join(os.homedir(), DEFAULT_PRIVATE_KEYS_DIR, chaincodeName);

  // create the keys directory
  fs.mkdirSync(keysPath, { recursive: true });
  fs.mkdirSync(privateKeysPath, { recursive: true, mode: 0o700 });

  // create the public and private keys files
  fs.writeFileSync(`${keysPath}/${DEFAULT_ADMIN_PRIVATE_KEY_NAME}.pub`, adminPublicKey);
  fs.writeFileSync(`${keysPath}/${DEFAULT_DEV_PRIVATE_KEY_NAME}.pub`, devPublicKey);

  const adminPrivateKeyPath = `${privateKeysPath}/${DEFAULT_ADMIN_PRIVATE_KEY_NAME}`;
  writePrivateKeyFile(adminPrivateKeyPath, adminPrivateKey.toString());

  const devPrivateKeyPath = `${privateKeysPath}/${DEFAULT_DEV_PRIVATE_KEY_NAME}`;
  writePrivateKeyFile(devPrivateKeyPath, devPrivateKey.toString());

  console.log(`Chaincode name:         ${chaincodeName}`);
  console.log(`Public keys directory:  ${keysPath}`);
  console.log(`Private keys directory: ${privateKeysPath}`);
}

// Compares versions by semver precedence: numeric release parts first, and a prerelease
// (e.g. 3.10.0-beta.1) is lower than the same release (3.10.0). Build metadata is ignored.
export function isNewerVersion(latest: string, current: string): boolean {
  return compareVersions(latest, current) > 0;
}

function compareVersions(a: string, b: string): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  const length = Math.max(left.release.length, right.release.length);

  for (let index = 0; index < length; index++) {
    const diff = (left.release[index] ?? 0) - (right.release[index] ?? 0);
    if (diff !== 0) {
      return Math.sign(diff);
    }
  }

  if (left.prerelease.length === 0 || right.prerelease.length === 0) {
    // a release is higher than any of its prereleases
    return Math.sign(right.prerelease.length - left.prerelease.length);
  }

  const prereleaseLength = Math.max(left.prerelease.length, right.prerelease.length);
  for (let index = 0; index < prereleaseLength; index++) {
    const l = left.prerelease[index];
    const r = right.prerelease[index];
    if (l === undefined || r === undefined) {
      // a shorter set of identifiers is lower when all preceding ones are equal
      return l === undefined ? -1 : 1;
    }
    const diff = comparePrereleaseIdentifiers(l, r);
    if (diff !== 0) {
      return diff;
    }
  }

  return 0;
}

function comparePrereleaseIdentifiers(a: string, b: string): number {
  const aNumeric = /^\d+$/.test(a);
  const bNumeric = /^\d+$/.test(b);
  if (aNumeric && bNumeric) {
    return compareNumericIdentifiers(a, b);
  }
  if (aNumeric !== bNumeric) {
    // numeric identifiers are lower than alphanumeric ones
    return aNumeric ? -1 : 1;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

// Compares digit-only identifiers without converting them to Number, so identifiers
// above Number.MAX_SAFE_INTEGER keep their precision. A longer identifier (after
// stripping leading zeros) is numerically greater; equal-length identifiers compare lexically.
function compareNumericIdentifiers(a: string, b: string): number {
  const aTrimmed = a.replace(/^0+(?=\d)/, "");
  const bTrimmed = b.replace(/^0+(?=\d)/, "");
  if (aTrimmed.length !== bTrimmed.length) {
    return Math.sign(aTrimmed.length - bTrimmed.length);
  }
  return aTrimmed < bTrimmed ? -1 : aTrimmed > bTrimmed ? 1 : 0;
}

function parseVersion(version: string): { release: number[]; prerelease: string[] } {
  const withoutBuild = version.trim().replace(/^v/, "").split("+")[0];
  const dashIndex = withoutBuild.indexOf("-");
  const releasePart = dashIndex === -1 ? withoutBuild : withoutBuild.slice(0, dashIndex);
  const prereleasePart = dashIndex === -1 ? "" : withoutBuild.slice(dashIndex + 1);

  const release = releasePart.split(".").map((part) => {
    const numeric = parseInt(part, 10);
    return Number.isNaN(numeric) ? 0 : numeric;
  });
  const prerelease = prereleasePart === "" ? [] : prereleasePart.split(".");

  return { release, prerelease };
}

export function checkCliVersion(cliCurrentVersion: string) {
  let cliLatestVersion: string;

  try {
    cliLatestVersion = execFileSync("npm", ["show", "@gala-chain/cli", "version"]).trim();
  } catch (error) {
    console.warn(`Unable to compare Chain CLI versions: ${error}`);
    return;
  }

  if (!cliLatestVersion || !cliCurrentVersion) {
    console.warn("Unable to compare Chain CLI versions.");
    return;
  }

  if (isNewerVersion(cliLatestVersion, cliCurrentVersion)) {
    console.warn(
      `Your Chain CLI is out of date, current version is ${cliCurrentVersion}, latest version is ${cliLatestVersion}. Please run 'npm install -g @gala-chain/cli --force' to update to the latest version.`
    );
  }
}

function getAdminPublicKeyFromDefaultPath(): string {
  const adminPublicKeyPath = path.join(
    process.cwd(),
    DEFAULT_PUBLIC_KEYS_DIR,
    `${DEFAULT_ADMIN_PRIVATE_KEY_NAME}.pub`
  );

  if (!fs.existsSync(adminPublicKeyPath)) {
    throw new Error(
      `Missing required chaincode admin public key file: ${adminPublicKeyPath}. ` +
        `Please ensure the file exists and is readable. You may keep it in version control.`
    );
  }

  return fs.readFileSync(adminPublicKeyPath, "utf8").trim();
}

export async function getChaincodeDefinition(): Promise<{ name: string; adminPublicKey: string }> {
  const adminPublicKey = process.env.CHAINCODE_ADMIN_PUBLIC_KEY ?? getAdminPublicKeyFromDefaultPath();
  const name = "gc-" + signatures.getEthAddress(adminPublicKey).toLowerCase();

  return { name, adminPublicKey };
}

export interface DeveloperPublicKeyInfo {
  fileName: string;
  publicKey: string;
  address: string;
}

export async function getDeveloperPublicKeyInfo(): Promise<DeveloperPublicKeyInfo[]> {
  const keysPath = path.join(process.cwd(), DEFAULT_PUBLIC_KEYS_DIR);
  const developerPublicKeyFile = /^gc-dev.*-key.*\.pub$/;
  const publicKeys = new Map<string, DeveloperPublicKeyInfo>();

  fs.readdirSync(keysPath).forEach((key) => {
    if (!developerPublicKeyFile.test(key)) {
      return;
    }

    const keyPath = path.join(keysPath, key);
    if (!fs.lstatSync(keyPath).isFile()) {
      return;
    }

    const contents = fs.readFileSync(keyPath, "utf8").trim();
    let publicKey: string;
    try {
      publicKey = signatures.getNonCompactHexPublicKey(contents);
    } catch (e) {
      throw new Error(`Invalid developer public key file ${key}: ${e instanceof Error ? e.message : e}`);
    }

    const duplicate = publicKeys.get(publicKey);
    if (duplicate !== undefined) {
      throw new Error(`Duplicate developer public key in ${duplicate.fileName} and ${key}`);
    }
    publicKeys.set(publicKey, {
      fileName: key,
      publicKey,
      address: signatures.getEthAddress(publicKey)
    });
  });

  return [...publicKeys.values()].sort((a, b) => a.fileName.localeCompare(b.fileName));
}

export async function getDeveloperPublicKeys(): Promise<string[]> {
  return (await getDeveloperPublicKeyInfo()).map(({ publicKey }) => publicKey);
}

export async function getPrivateKey(keysFromArg: string | undefined, chaincodeName: string) {
  if (keysFromArg !== undefined) {
    assertPrivateKeyFileArg(keysFromArg);
  }
  return (
    keysFromArg ??
    process.env.DEV_PRIVATE_KEY ??
    (await getDefaultDevPrivateKeyFile(chaincodeName)) ??
    (await getPrivateKeyPrompt())
  );
}

export async function saveApiConfig(
  dir: string,
  contracts: string[],
  channel: string[],
  chaincodeName: string[]
) {
  if (contracts.length !== channel.length || contracts.length !== chaincodeName.length) {
    throw new Error("Invalid arguments: contracts, channel and chaincodeName must have the same length");
  }

  // Repeated references to the same channel combine their contracts into one channel
  // entry. Only distinct channels that resolve to the same API path fragment collide.
  const channelsByName = new Map<string, ApiChannelConfig>();
  const channelsByPathFragment = new Map<string, string>();

  channel.forEach((channelName, index) => {
    const built = getApiConfigForChannel(channelName, chaincodeName[index], contracts[index]);

    const existingChannel = channelsByName.get(channelName);
    if (existingChannel !== undefined) {
      mergeChannelContracts(existingChannel, built);
      return;
    }

    const existingName = channelsByPathFragment.get(built.pathFragment);
    if (existingName !== undefined) {
      throw new Error(
        `Channels "${existingName}" and "${channelName}" have the same API path fragment "${built.pathFragment}". ` +
          "Use channel names that differ after removing the -channel suffix."
      );
    }
    channelsByPathFragment.set(built.pathFragment, channelName);
    channelsByName.set(channelName, built);
  });

  const apiConfig = { channels: [...channelsByName.values()] };

  // Ensure directory exists
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  // Write a new api-config.json file and overwrite the old one
  const apiConfigPath = path.resolve(dir, "api-config.json");
  fs.writeFileSync(apiConfigPath, JSON.stringify(apiConfig, null, 2));
}

interface ApiContractConfig {
  contractName: string;
  chaincodeName: string;
  pathFragment: string;
}

interface ApiChannelConfig {
  pathFragment: string;
  channelName: string;
  asLocalHost: boolean;
  contracts: ApiContractConfig[];
}

// Append the contracts of a second reference to the same channel, rejecting any
// contract whose API path fragment already exists on that channel.
function mergeChannelContracts(target: ApiChannelConfig, source: ApiChannelConfig): void {
  const seen = new Set(target.contracts.map((contract) => contract.pathFragment));
  for (const contract of source.contracts) {
    if (seen.has(contract.pathFragment)) {
      throw new Error(
        `Duplicate contract path fragment "${contract.pathFragment}" on channel "${target.channelName}".`
      );
    }
    seen.add(contract.pathFragment);
    target.contracts.push(contract);
  }
}

// Kept consistent with @gala-chain/api's assertSeparatorFreeOperationParts: signed operation names
// join channel, chaincode and contract with "_" and the method with ":", so the chain rejects any of
// these names that contains either character. Rejecting them here stops a network whose calls
// would all fail from being configured.
export function assertOperationNameParts(parts: { channel: string; chaincode: string; contract: string }) {
  for (const [label, part] of Object.entries(parts)) {
    if (part.includes("_") || part.includes(":")) {
      throw new Error(
        `The ${label} name "${part}" must not contain "_" or ":". ` +
          "These characters separate the parts of a signed operation name."
      );
    }
  }
}

// The route segment rule the REST API applies when it loads api-config.json. Channel and contract
// path fragments that break it would be written here and then rejected by the REST API.
export const SAFE_API_PATH_SEGMENT = /^[A-Za-z0-9_-]+$/;

function assertSafeApiPathSegment(kind: string, name: string, pathFragment: string): void {
  if (!SAFE_API_PATH_SEGMENT.test(pathFragment)) {
    throw new Error(
      `${kind} "${name}" gives the REST API route "${pathFragment}", which may contain only ` +
        "letters, digits, '_' and '-'."
    );
  }
}

function getApiConfigForChannel(channel: string, chaincodeName: string, contracts: string): ApiChannelConfig {
  const contractNamesArr = JSON.parse(contracts) as { contractName?: unknown }[];

  if (!contractNamesArr || !Array.isArray(contractNamesArr)) {
    throw new Error(`Invalid contracts JSON: ${contracts}`);
  }

  if (contractNamesArr.length === 0) {
    throw new Error(`Channel "${channel}" requires at least one contract.`);
  }

  const seenNames = new Set<string>();
  const contractsArr = contractNamesArr.map((entry) => {
    const contractName = entry?.contractName;
    if (typeof contractName !== "string" || contractName.trim() === "") {
      throw new Error("Contract name must be a non-empty string.");
    }
    if (seenNames.has(contractName)) {
      throw new Error(`Duplicate contract name "${contractName}".`);
    }
    assertOperationNameParts({ channel, chaincode: chaincodeName, contract: contractName });
    seenNames.add(contractName);
    assertSafeApiPathSegment("Contract", contractName, contractName);
    return {
      contractName,
      chaincodeName,
      pathFragment: contractName
    };
  });

  const pathFragment = channelPathFragment(channel);
  assertSafeApiPathSegment("Channel", channel, pathFragment);

  return {
    pathFragment,
    channelName: channel,
    asLocalHost: true,
    contracts: contractsArr
  };
}

// Remove a trailing "-channel" suffix only. An earlier "-channel" stays in the name.
function channelPathFragment(channel: string): string {
  const suffix = "-channel";
  if (channel.endsWith(suffix)) {
    return channel.slice(0, -suffix.length);
  }
  return channel;
}

function getDefaultDevPrivateKeyFile(chaincodeName: string): string | undefined {
  try {
    const defaultDevPrivateKeyPath = path.join(
      os.homedir(),
      DEFAULT_PRIVATE_KEYS_DIR,
      chaincodeName,
      DEFAULT_DEV_PRIVATE_KEY_NAME
    );
    return fs.readFileSync(defaultDevPrivateKeyPath, "utf8").trim();
  } catch (e) {
    console.error(`Error reading file: ${e}`);
    return undefined;
  }
}

async function getPrivateKeyPrompt(): Promise<string> {
  console.log(
    "Private key not found. It should be provided as an argument, as an environment variable DEV_PRIVATE_KEY or as a file."
  );
  return await ux.prompt("Type the private key or the path to", { type: "mask" });
}

async function generateSignature(obj: object, privateKey: string): Promise<string> {
  const privateKeyValue = await parseStringOrFileKey(privateKey);
  const keyBuffer = signatures.normalizePrivateKey(privateKeyValue);

  return signatures.getSignature(obj, keyBuffer);
}

export async function getLogs(params: {
  privateKey: string;
  startTime?: string;
  endTime?: string;
  limit?: number;
  filter?: string;
  signal?: AbortSignal;
}): Promise<LogEntry[]> {
  const requestParams = {
    operationId: nanoid(),
    ...(params.startTime && { startTime: params.startTime }),
    ...(params.endTime && { endTime: params.endTime }),
    ...(params.limit && { limit: params.limit.toString() }),
    ...(params.filter && { filter: params.filter })
  };

  const deadline = requestDeadline(params.signal);
  const signature = await unlessAborted(generateSignature(requestParams, params.privateKey), deadline);

  const servicePortalURL = ServicePortal.GET_LOGS_URL;

  try {
    const response = await axios.get(
      servicePortalURL,
      requestConfig(
        {
          headers: {
            [ServicePortal.AUTH_X_GC_KEY]: signature
          },
          params: requestParams
        },
        deadline
      )
    );

    return readLogEntries(response.data);
  } catch (error) {
    if (error instanceof FetchLogsError) {
      throw error;
    }
    throw classifyLogRequestError(error);
  }
}

export function readLogEntries(data: unknown): LogEntry[] {
  if (!Array.isArray(data)) {
    throw new FetchLogsError("Log response is not a list.");
  }

  return data.map((entry, index) => {
    if (!isLogEntry(entry)) {
      throw new FetchLogsError(`Log response entry ${index} is missing message, timestamp, or status.`);
    }
    return entry;
  });
}

function isLogEntry(value: unknown): value is LogEntry {
  if (value === null || typeof value !== "object") {
    return false;
  }
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.message === "string" &&
    typeof entry.status === "string" &&
    typeof entry.timestamp === "string" &&
    !Number.isNaN(Date.parse(entry.timestamp))
  );
}

export async function streamLogs(
  params: {
    privateKey: string;
    filter?: string;
    signal?: AbortSignal;
  },
  onData: (data: string) => void
): Promise<void> {
  const requestParams = {
    operationId: nanoid(),
    ...(params.filter && { filter: params.filter })
  };

  const signature = params.signal
    ? await unlessAborted(generateSignature(requestParams, params.privateKey), params.signal)
    : await generateSignature(requestParams, params.privateKey);

  const servicePortalURL = ServicePortal.STREAM_LOGS_URL;

  const controller = new AbortController();
  const abortFromCaller = () => controller.abort(params.signal?.reason);
  if (params.signal?.aborted) {
    abortFromCaller();
  } else {
    params.signal?.addEventListener("abort", abortFromCaller, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await axios.get(servicePortalURL, {
      headers: {
        [ServicePortal.AUTH_X_GC_KEY]: signature,
        Accept: "text/event-stream"
      },
      params: requestParams,
      responseType: "stream",
      signal: controller.signal
    });
    clearTimeout(timer);

    const stream = response.data as Readable;
    const contentType = response.headers?.["content-type"];
    if (typeof contentType !== "string" || !contentType.toLowerCase().includes("text/event-stream")) {
      stream.destroy();
      throw new FetchLogsError(
        `Log stream response had content type '${contentType ?? "unknown"}' instead of text/event-stream.`
      );
    }

    const decoder = new StringDecoder("utf8");
    const abortStream = () => stream.destroy(new Error("Log stream cancelled."));
    controller.signal.addEventListener("abort", abortStream, { once: true });

    await new Promise<void>((resolve, reject) => {
      const fail = (error: unknown) => {
        controller.signal.removeEventListener("abort", abortStream);
        stream.removeAllListeners();
        stream.destroy();
        reject(error instanceof Error ? error : new Error(String(error)));
      };

      stream.on("data", (chunk: Buffer) => {
        try {
          onData(decoder.write(chunk));
        } catch (error) {
          fail(error);
        }
      });

      stream.on("end", () => {
        controller.signal.removeEventListener("abort", abortStream);
        try {
          const rest = decoder.end();
          if (rest) {
            onData(rest);
          }
          resolve();
        } catch (error) {
          fail(error);
        }
      });

      stream.on("error", (error) => {
        fail(error);
      });
    });
  } catch (error) {
    clearTimeout(timer);
    destroyErrorResponseStream(error);
    if (
      error instanceof UnauthorizedError ||
      error instanceof BadRequestError ||
      error instanceof FetchLogsError
    ) {
      throw error;
    }
    if (axios.isAxiosError(error)) {
      throw classifyLogRequestError(error);
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to stream logs: ${message}`);
  } finally {
    clearTimeout(timer);
    params.signal?.removeEventListener("abort", abortFromCaller);
  }
}

// A rejected streamed request can carry an unconsumed response body. Destroy it so the
// underlying connection is released instead of being left open.
function destroyErrorResponseStream(error: unknown): void {
  if (!axios.isAxiosError(error)) {
    return;
  }
  const data = error.response?.data as Partial<Readable> | undefined;
  if (data && typeof data.destroy === "function") {
    data.destroy();
  }
}

function classifyLogRequestError(error: unknown): Error {
  if (!axios.isAxiosError(error)) {
    const message = error instanceof Error ? error.message : String(error);
    return new Error(`Failed to fetch logs: ${message}`);
  }

  const status = error.response?.status;
  const data = error.response?.data as { message?: string } | undefined;
  const message = data?.message;

  if (status === 401 || status === 403) {
    return new UnauthorizedError(message || "Unauthorized.", status);
  }
  if (status === 400) {
    return new BadRequestError(`Bad request: ${message || error.message}`);
  }
  return new Error(`Failed to fetch logs: ${message || error.message}`);
}

function axiosErrorMessage(error: AxiosError<{ message?: string }>): string {
  const status = error?.response?.status ?? "unknown";
  const message = error?.response?.data?.message ?? error?.message ?? "unknown";
  return `[${status}] ${message}`;
}

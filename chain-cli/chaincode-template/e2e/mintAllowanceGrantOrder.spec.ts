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
import {
  AllowanceType,
  CreateTokenClassDto,
  FetchTokenClassesDto,
  GrantAllowanceDto,
  TokenAllowance,
  TokenClass,
  TokenClassKey,
  TokenInstance,
  TokenInstanceKey,
  createValidDTO,
  createValidSubmitDTO,
  serialize
} from "@gala-chain/api";
import { AdminChainClients, ChainUser, TestClients } from "@gala-chain/client";
import { randomize, transactionSuccess } from "@gala-chain/test";
import * as grpc from "@grpc/grpc-js";
import { Gateway, connect, signers } from "@hyperledger/fabric-gateway";
import BigNumber from "bignumber.js";
import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";

import { mockedOperation } from "./mockedOperation";

// Fabric's validation code for a transaction whose range read changed between endorsement and commit.
const PHANTOM_READ_CONFLICT = 12;

// The supply reader keeps grants within five seconds of the newest one, so the held grant must be
// older than that for the test to show anything.
const HOLD_MS = 6_000;

jest.setTimeout(60_000);

// In watch mode the peers run in dev mode: the chaincode is not installed on them, so the
// Fabric Gateway this test uses cannot find endorsers. The non-watch network runs the test.
function isPeerDevMode(): boolean {
  const root = process.env.GALA_NETWORK_ROOT_PATH;
  const configPath = root === undefined ? undefined : path.resolve(root, "fablo-config.json");
  if (configPath === undefined || !fs.existsSync(configPath)) {
    return false;
  }
  return JSON.parse(fs.readFileSync(configPath, "utf8")).global?.peerDevMode === true;
}

const describeOnNetwork =
  process.env.CURATORORG_MOCKED_CHAINCODE_DIR === undefined && !isPeerDevMode() ? describe : describe.skip;

/**
 * Fabric runs a transaction (endorsement) and commits it in separate steps, so a transaction can
 * commit well after it ran. This test holds a mint allowance grant between the two steps while a
 * newer grant for the same class commits, then submits the held grant. If the held grant committed,
 * the allowance supply would not count it, so Fabric must reject it at commit.
 */
describeOnNetwork("Mint allowance grant committed after a newer grant", () => {
  let client: AdminChainClients;
  let grpcClient: grpc.Client;
  let gateway: Gateway;

  beforeAll(async () => {
    client = await TestClients.createForAdmin();
    ({ grpcClient, gateway } = connectCuratorGateway());
  });

  afterAll(async () => {
    gateway?.close();
    grpcClient?.close();
    await client?.disconnect();
  });

  it("is rejected at commit and not counted in the allowance supply", async () => {
    // Given
    const tokenClass = await createCurrency(client);
    const contract = gateway.getNetwork("product-channel").getContract("basic-product", "GalaChainToken");
    const held = await contract
      .newProposal("GrantAllowance", { arguments: [serialize(await signedMintGrant(client, tokenClass, 5))] })
      .endorse();
    expect(JSON.parse(Buffer.from(held.getResult()).toString())).toEqual(
      expect.objectContaining({ Status: 1 })
    );

    await new Promise((resolve) => setTimeout(resolve, HOLD_MS));
    const newer = await client.assets.submitTransaction(
      "GrantAllowance",
      await signedMintGrant(client, tokenClass, 7),
      TokenAllowance
    );
    expect(newer).toEqual(transactionSuccess());

    // When
    const status = await (await held.submit()).getStatus();

    // Then
    expect(status.code).toBe(PHANTOM_READ_CONFLICT);
    const supply = await client.assets.evaluateTransaction(
      "FetchTokenClassesWithSupply",
      await createValidDTO(FetchTokenClassesDto, { tokenClasses: [tokenClass] }),
      TokenClass
    );
    expect(supply).toEqual(
      transactionSuccess([expect.objectContaining({ knownMintAllowanceSupply: new BigNumber(7) })])
    );
  });
});

async function createCurrency(client: AdminChainClients): Promise<TokenClassKey> {
  const tokenClass = await createValidDTO(TokenClassKey, {
    collection: randomize("GRANT"),
    category: "Currency",
    type: "TEST",
    additionalKey: "none"
  });
  const dto = await createValidSubmitDTO(CreateTokenClassDto, {
    decimals: 0,
    tokenClass,
    name: tokenClass.collection,
    symbol: tokenClass.collection.slice(0, 8),
    description: "Token class for the mint allowance grant order test.",
    isNonFungible: false,
    image: "https://app.gala.games/test-image-placeholder-url.png",
    maxSupply: new BigNumber(1000)
  });
  const response = await client.assets.submitTransaction(
    "CreateTokenClass",
    client.assets.sign(dto.withOperation(mockedOperation("GalaChainToken:CreateTokenClass"))),
    TokenClassKey
  );
  expect(response).toEqual(transactionSuccess());
  return tokenClass;
}

async function signedMintGrant(client: AdminChainClients, tokenClass: TokenClassKey, quantity: number) {
  const tokenInstance = await createValidDTO(TokenInstanceKey, {
    ...tokenClass,
    instance: TokenInstance.FUNGIBLE_TOKEN_INSTANCE
  });
  const dto = await createValidSubmitDTO(GrantAllowanceDto, {
    tokenInstance: tokenInstance.toQueryKey(),
    allowanceType: AllowanceType.Mint,
    quantities: [{ user: ChainUser.withRandomKeys().identityKey, quantity: new BigNumber(quantity) }],
    uses: new BigNumber(1)
  });
  return client.assets.sign(dto.withOperation(mockedOperation("GalaChainToken:GrantAllowance")));
}

/** Connects to the CuratorOrg peer as the organization admin generated for the local network. */
function connectCuratorGateway(): { grpcClient: grpc.Client; gateway: Gateway } {
  const root = process.env.GALA_NETWORK_ROOT_PATH as string;
  const config = path.resolve(root, "fablo-target/fabric-config");
  const org = path.resolve(config, "crypto-config/peerOrganizations/curator.local");
  const msp = path.resolve(org, "users/Admin@curator.local/msp");
  const certificate = fs.readFileSync(firstFile(path.resolve(msp, "signcerts")));
  const privateKey = crypto.createPrivateKey(fs.readFileSync(firstFile(path.resolve(msp, "keystore"))));

  // The connection profile records whether the network runs with TLS: watch mode runs without it.
  const profile = JSON.parse(
    fs.readFileSync(path.resolve(root, "connection-profiles/cpp-curator.json"), "utf8")
  );
  const peer = profile.peers["peer0.curator.local"];
  const peerUrl = new URL(peer.url);
  const credentials =
    peerUrl.protocol === "grpcs:"
      ? grpc.credentials.createSsl(fs.readFileSync(peer.tlsCACerts.path))
      : grpc.credentials.createInsecure();
  const grpcClient = new grpc.Client(peerUrl.host, credentials, {
    "grpc.ssl_target_name_override": peer.grpcOptions?.["ssl-target-name-override"] ?? "peer0.curator.local"
  });

  const gateway = connect({
    client: grpcClient,
    identity: { mspId: "CuratorOrg", credentials: certificate },
    signer: signers.newPrivateKeySigner(privateKey)
  });
  return { grpcClient, gateway };
}

function firstFile(dir: string): string {
  const [file] = fs.readdirSync(dir);
  return path.resolve(dir, file);
}

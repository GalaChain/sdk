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
import { CAClient } from "./CAClient";
import { HFClientBuilder } from "./HFClientBuilder";

const connect = jest.fn().mockResolvedValue(undefined);
const getNetwork = jest.fn().mockResolvedValue({ getContract: jest.fn().mockReturnValue({}) });
const disconnect = jest.fn();

jest.mock("fabric-network", () => ({
  Gateway: jest.fn().mockImplementation(() => ({ connect, getNetwork, disconnect }))
}));

jest.mock("./CAClient", () => {
  return {
    CAClient: jest.fn().mockImplementation(() => ({
      wallet: Promise.resolve("test-wallet"),
      adminId: "admin",
      getIdentityOrRegisterUser: jest.fn().mockResolvedValue({
        credentials: { certificate: "cert", privateKey: "secret-key" },
        mspId: "Org1MSP",
        type: "X.509"
      })
    }))
  };
});

function connectionProfile(): Record<string, unknown> {
  return {
    organizations: {
      Org1MSP: { mspid: "Org1MSP", certificateAuthorities: ["ca.example"], peers: ["peer0"] }
    },
    peers: { peer0: { url: "grpcs://peer0.example:7051" } },
    certificateAuthorities: { "ca.example": { url: "https://ca.example:7054", caName: "ca.example" } }
  };
}

describe("Fabric gateway connection options", () => {
  beforeEach(() => {
    connect.mockClear();
    disconnect.mockClear();
  });

  it("recognizes numeric loopback peer urls as localhost", () => {
    // Given
    const profile = connectionProfile();
    (profile.peers as Record<string, { url: string }>).peer0.url = "grpcs://127.0.0.1:7051";

    // When
    const builder = new HFClientBuilder("Org1MSP", "admin", "pw", profile);

    // Then
    expect(builder.asLocalhost).toBe(true);
  });

  it("passes the credential check option to its CA client", () => {
    // Given
    const caClient = CAClient as unknown as jest.Mock;
    caClient.mockClear();

    // When
    new HFClientBuilder("Org1MSP", "admin", "pw", connectionProfile());
    new HFClientBuilder("Org1MSP", "admin", "pw", connectionProfile(), { credentialCheck: "fresh" });

    // Then
    expect(caClient.mock.calls[0][4]).toEqual({});
    expect(caClient.mock.calls[1][4]).toEqual({ credentialCheck: "fresh" });
  });

  it("passes the wallet label instead of the resolved identity object", async () => {
    // Given
    const builder = new HFClientBuilder("Org1MSP", "admin", "pw", connectionProfile());
    const client = builder.forContract({ channel: "product", chaincode: "assets", contract: "Token" });

    // When
    await client.contract;

    // Then
    expect(connect).toHaveBeenCalledTimes(1);
    const [, gatewayOpts] = connect.mock.calls[0];
    expect(gatewayOpts.identity).toBe("admin");
    expect(gatewayOpts).not.toHaveProperty("identity.credentials");
  });

  it("disconnects the gateway when connecting to it fails", async () => {
    // Given
    connect.mockRejectedValueOnce(new Error("peer unavailable"));
    const builder = new HFClientBuilder("Org1MSP", "admin", "pw", connectionProfile());
    const client = builder.forContract({ channel: "product", chaincode: "assets", contract: "Token" });

    // When
    const contract = client.contract;

    // Then
    await expect(contract).rejects.toThrow("peer unavailable");
    expect(disconnect).toHaveBeenCalledTimes(1);
  });
});

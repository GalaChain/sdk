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
import { Contract, Gateway, Network } from "fabric-network";

import { ChainClientBuilder, ContractConfig } from "../generic";
import { CAClient, CAClientOptions } from "./CAClient";
import { HFClient } from "./HFClient";
import { validateConnectionProfile } from "./validateConnectionProfile";

export class HFClientBuilder extends ChainClientBuilder {
  public readonly useServiceDiscovery: boolean;

  /**
   * True when the connection profile's peer URLs resolve to a loopback address, meaning the
   * profile is the development opt-in that redirects traffic to localhost instead of the real
   * org hostnames. Connection profiles generated this way also disable CA certificate
   * verification, since the CA hostname is replaced by localhost and would otherwise fail
   * certificate checks. Profiles used outside local development should not resolve to
   * loopback addresses.
   */
  public readonly asLocalhost: boolean;
  private readonly caClient: CAClient;

  constructor(
    public readonly orgMsp: string,
    adminId: string,
    adminSecret: string,
    private readonly connectionProfile: Record<string, unknown>,
    options: CAClientOptions = {}
  ) {
    super();

    validateConnectionProfile(connectionProfile, orgMsp);

    // Give every organization an explicit peer list so the Fabric SDK never
    // iterates an omitted one. A client-only organization lists no peers.
    normalizeOrgPeers(connectionProfile);

    // By default, clients for the same connection profile share cached identities regardless of the
    // admin secret; `credentialCheck: "fresh"` scopes them by admin credentials as well.
    this.caClient = new CAClient(orgMsp, adminId, adminSecret, connectionProfile, options);

    // if there are both orderers and channels in the connection profile, then we don't need to use service discovery
    this.useServiceDiscovery = !(
      isNonEmptyObject(connectionProfile.orderers) && isNonEmptyObject(connectionProfile.channels)
    );

    // if peer urls resolve to a loopback address, then asLocalhost = true
    const peers = connectionProfile.peers as Record<string, { url: string }>;
    const peerUrls = Object.values(peers).map((peer) => peer.url);
    const localhostUrls = peerUrls.filter((url) => isLoopbackUrl(url));

    if (localhostUrls.length > 0 && localhostUrls.length !== peerUrls.length) {
      throw new Error("Cannot mix localhost and non-localhost peer urls");
    }

    this.asLocalhost = localhostUrls.length > 0;
  }

  public forContract(cfg: ContractConfig): HFClient {
    const createContractPromise = async (userId: string) => {
      const gateway = await this.buildConnectedGateway(userId);
      return loadGatewayContract(gateway, cfg);
    };

    return new HFClient(this, this.caClient.adminId, cfg, createContractPromise);
  }

  private async buildConnectedGateway(userId: string) {
    const { Gateway } = await import("fabric-network");

    const gateway = new Gateway();

    const wallet = await this.caClient.wallet;
    await this.caClient.getIdentityOrRegisterUser(userId);
    const useServiceDiscovery = this.useServiceDiscovery;
    const asLocalhost = this.asLocalhost;

    // Pass the wallet label, not the resolved identity object: fabric-network logs
    // GatewayOptions verbatim at debug level, and the resolved identity carries the
    // enrollment private key.
    const gatewayOpts = {
      wallet,
      identity: userId,
      discovery: { enabled: useServiceDiscovery, asLocalhost: asLocalhost }
    };

    try {
      await gateway.connect(this.connectionProfile, gatewayOpts);
    } catch (error) {
      // connect() can open peer and orderer connections before it fails. The gateway is not
      // returned to the caller, so release them here.
      gateway.disconnect();
      throw error;
    }

    return gateway;
  }
}

export async function loadGatewayContract(
  gateway: Gateway,
  cfg: ContractConfig
): Promise<{ contract: Contract; gateway: Gateway; network: Network }> {
  try {
    const network = await gateway.getNetwork(cfg.channel);
    const contract = network.getContract(cfg.chaincode, cfg.contract);
    return { contract: contract, gateway: gateway, network: network };
  } catch (error) {
    gateway.disconnect();
    throw error;
  }
}

function isNonEmptyObject(obj: unknown): boolean {
  return typeof obj === "object" && obj !== null && Object.keys(obj).length > 0;
}

function isLoopbackUrl(url: string): boolean {
  let hostname: string;
  try {
    hostname = new URL(url).hostname.replace(/^\[|\]$/g, "");
  } catch {
    return false;
  }

  return hostname === "localhost" || hostname === "::1" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname);
}

function normalizeOrgPeers(connectionProfile: Record<string, unknown>): void {
  const organizations = connectionProfile.organizations;
  if (typeof organizations !== "object" || organizations === null) {
    return;
  }
  for (const org of Object.values(organizations as Record<string, unknown>)) {
    if (typeof org === "object" && org !== null && (org as Record<string, unknown>).peers === undefined) {
      (org as Record<string, unknown>).peers = [];
    }
  }
}

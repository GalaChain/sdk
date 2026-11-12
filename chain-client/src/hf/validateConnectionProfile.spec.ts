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
import { HFClientBuilder } from "./HFClientBuilder";
import { validateConnectionProfile } from "./validateConnectionProfile";

const orgMsp = "CuratorOrg";

// loosely typed so that tests can break arbitrary parts of the profile
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Profile = Record<string, any>;

function sampleProfile(): Profile {
  return {
    organizations: {
      CuratorOrg: {
        mspid: "CuratorOrg",
        peers: ["peer0.curator.local"],
        certificateAuthorities: ["ca.curator.local"]
      }
    },
    peers: {
      "peer0.curator.local": { url: "grpc://localhost:7041" }
    },
    certificateAuthorities: {
      "ca.curator.local": { url: "http://localhost:7040", caName: "ca.curator.local" }
    },
    channels: {
      "product-channel": { peers: { "peer0.curator.local": { endorsingPeer: true } } }
    }
  };
}

describe("validateConnectionProfile", () => {
  it("should accept a valid profile", () => {
    // When & Then
    expect(() => validateConnectionProfile(sampleProfile(), orgMsp)).not.toThrow();
  });

  it("should accept a profile without channels", () => {
    // Given
    const profile = sampleProfile();
    delete profile.channels;

    // When & Then
    expect(() => validateConnectionProfile(profile, orgMsp)).not.toThrow();
  });

  it("should accept a client-only organization without peers, like the users profile", () => {
    // Given
    const profile = sampleProfile();
    profile.organizations.UsersOrg1 = {
      mspid: "UsersOrg1",
      certificateAuthorities: ["ca.curator.local"]
    };

    // When & Then
    expect(() => validateConnectionProfile(profile, "UsersOrg1")).not.toThrow();
  });

  it.each<[string, (p: Profile) => void, string]>([
    ["missing organizations", (p) => delete p.organizations, "missing .organizations"],
    [
      "missing org",
      (p) => delete p.organizations.CuratorOrg,
      "missing organization .organizations.CuratorOrg"
    ],
    [
      "wrong organization MSP ID",
      (p) => (p.organizations.CuratorOrg.mspid = "OtherOrg"),
      ".organizations.CuratorOrg.mspid must equal CuratorOrg"
    ],
    [
      "org with an empty peer name",
      (p) => (p.organizations.CuratorOrg.peers = [""]),
      ".organizations.CuratorOrg.peers must be an array of names"
    ],
    [
      "org referencing unknown peer",
      (p) => (p.organizations.CuratorOrg.peers = ["peer9.local"]),
      ".organizations.CuratorOrg.peers references unknown peer peer9.local"
    ],
    [
      "org without CAs",
      (p) => (p.organizations.CuratorOrg.certificateAuthorities = []),
      ".organizations.CuratorOrg.certificateAuthorities must be a non-empty array of names"
    ],
    ["missing peers", (p) => delete p.peers, "missing .peers"],
    ["empty peers", (p) => (p.peers = {}), "missing .peers"],
    [
      "peer without url",
      (p) => (p.peers["peer0.curator.local"] = {}),
      ".peers.peer0.curator.local.url must be a non-empty string"
    ],
    [
      "peer with non-string url",
      (p) => (p.peers["peer0.curator.local"].url = 7041),
      ".peers.peer0.curator.local.url must be a non-empty string"
    ],
    [
      "missing certificateAuthorities",
      (p) => delete p.certificateAuthorities,
      "missing .certificateAuthorities"
    ],
    [
      "CA without url",
      (p) => delete p.certificateAuthorities["ca.curator.local"].url,
      ".certificateAuthorities.ca.curator.local.url must be a non-empty string"
    ],
    [
      "CA without caName",
      (p) => delete p.certificateAuthorities["ca.curator.local"].caName,
      ".certificateAuthorities.ca.curator.local.caName must be a non-empty string"
    ],
    [
      "CA with malformed TLS configuration",
      (p) => (p.certificateAuthorities["ca.curator.local"].tlsCACerts = {}),
      ".certificateAuthorities.ca.curator.local.tlsCACerts must provide pem or path"
    ],
    [
      "CA with malformed HTTP verification option",
      (p) => (p.certificateAuthorities["ca.curator.local"].httpOptions = { verify: "yes" }),
      ".certificateAuthorities.ca.curator.local.httpOptions.verify must be a boolean"
    ],
    [
      "org referencing unknown CA",
      (p) => (p.organizations.CuratorOrg.certificateAuthorities = ["ca.other"]),
      ".organizations.CuratorOrg.certificateAuthorities references unknown CA ca.other"
    ],
    [
      "orderer without url",
      (p) => (p.orderers = { "orderer.local": {} }),
      ".orderers.orderer.local.url must be a non-empty string"
    ],
    ["channels not an object", (p) => (p.channels = []), ".channels must be an object"],
    [
      "channel not an object",
      (p) => (p.channels["product-channel"] = "x"),
      ".channels.product-channel must be an object"
    ],
    [
      "channel referencing unknown peer",
      (p) => (p.channels["product-channel"].peers = { "peer9.local": {} }),
      ".channels.product-channel.peers references unknown peer peer9.local"
    ],
    [
      "channel with malformed peer configuration",
      (p) => (p.channels["product-channel"].peers["peer0.curator.local"] = true),
      ".channels.product-channel.peers.peer0.curator.local must be an object"
    ]
  ])("should reject profile with %s", (_, mutate, message) => {
    // Given
    const profile = sampleProfile();
    mutate(profile);

    // When & Then
    expect(() => validateConnectionProfile(profile, orgMsp)).toThrow(
      `Invalid connection profile: ${message}`
    );
  });
});

describe("HFClientBuilder", () => {
  it("should fail with a configuration error when a peer has no url", () => {
    // Given
    const profile = sampleProfile();
    delete profile.peers["peer0.curator.local"].url;

    // When
    const build = () => new HFClientBuilder(orgMsp, "admin", "adminpw", profile);

    // Then
    expect(build).toThrow(
      "Invalid connection profile: .peers.peer0.curator.local.url must be a non-empty string"
    );
  });

  it("should detect localhost peers", () => {
    // When
    const builder = new HFClientBuilder(orgMsp, "admin", "adminpw", sampleProfile());

    // Then
    expect(builder.asLocalhost).toBe(true);
  });

  it("should normalize an omitted organization peer list to an empty array", () => {
    // Given
    const profile = sampleProfile();
    profile.organizations.UsersOrg1 = {
      mspid: "UsersOrg1",
      certificateAuthorities: ["ca.curator.local"]
    };

    // When
    new HFClientBuilder("UsersOrg1", "admin", "adminpw", profile);

    // Then
    expect(profile.organizations.UsersOrg1.peers).toEqual([]);
  });
});

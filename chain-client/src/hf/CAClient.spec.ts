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
import FabricCAServices from "fabric-ca-client";
import { Wallets } from "fabric-network";
import fs from "fs";
import os from "os";
import path from "path";

import { CAClient, enrollUser } from "./CAClient";

jest.mock("fabric-ca-client", () => jest.fn());

const pem = "-----BEGIN CERTIFICATE-----\nTEST\n-----END CERTIFICATE-----\n";

// A self-signed certificate valid from 2020-01-01 to 2020-01-02, so it has expired.
const expiredPem = [
  "-----BEGIN CERTIFICATE-----",
  "MIIBdDCCARugAwIBAgIUShzxkEOFGN1FKzeYWyj66yfmo0gwCgYIKoZIzj0EAwIw",
  "EDEOMAwGA1UEAwwFYWxpY2UwHhcNMjAwMTAxMDAwMDAwWhcNMjAwMTAyMDAwMDAw",
  "WjAQMQ4wDAYDVQQDDAVhbGljZTBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABP8m",
  "wf1GwFCSLdMSK9ldCbLz5AzeaRDlzxLs503hAwkBL2m8KIXkK9Kzo+jjyXitVstQ",
  "WN/btopIworU/mNYpamjUzBRMB0GA1UdDgQWBBQzDvXERSEb5cMnRKR/0m4WP/3I",
  "ojAfBgNVHSMEGDAWgBQzDvXERSEb5cMnRKR/0m4WP/3IojAPBgNVHRMBAf8EBTAD",
  "AQH/MAoGCCqGSM49BAMCA0cAMEQCIEhwa7cjjzYXPCWy6l9WtJBVf8IWpEGHt884",
  "36uVxpLxAiALMJksIRjZb8keaM/vdSVwj3t9l4oZHlT4VfWvySuiRw==",
  "-----END CERTIFICATE-----",
  ""
].join("\n");

function walletProfile(caName: string, tlsCACerts: { pem?: string; path?: string }): Record<string, unknown> {
  return {
    organizations: {
      Org1MSP: { certificateAuthorities: [caName] }
    },
    certificateAuthorities: {
      [caName]: {
        url: `https://${caName}:7054`,
        caName,
        tlsCACerts,
        httpOptions: { verify: true }
      }
    }
  };
}

function orgProfile(orgMsp: string, caUrl = "https://ca.example:7054"): Record<string, unknown> {
  return {
    organizations: {
      [orgMsp]: { certificateAuthorities: ["ca.example"] }
    },
    certificateAuthorities: {
      "ca.example": {
        url: caUrl,
        caName: "ca.example",
        tlsCACerts: { pem }
      }
    }
  };
}

describe("Fabric CA wallet", () => {
  let directory: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), "ca-wallet-"));
    (FabricCAServices as unknown as jest.Mock).mockReset();
    (FabricCAServices as unknown as jest.Mock).mockImplementation(() => ({
      enroll: jest.fn().mockResolvedValue({
        certificate: "cert",
        key: { toBytes: () => "key" }
      })
    }));
  });

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it("keeps wallets separate when the same MSP uses different authorities", async () => {
    const first = new CAClient("Org1MSP", "admin", "pw", walletProfile("ca-one.example", { pem }));
    const second = new CAClient("Org1MSP", "admin", "pw", walletProfile("ca-two.example", { pem }));
    const again = new CAClient("Org1MSP", "admin", "pw", walletProfile("ca-one.example", { pem }));

    const identity = {
      credentials: { certificate: "cert", privateKey: "key" },
      mspId: "Org1MSP",
      type: "X.509"
    };
    await (await first.wallet).put("user", identity);

    expect(second.wallet).not.toBe(first.wallet);
    expect(again.wallet).toBe(first.wallet);
    expect(await (await second.wallet).get("user")).toBeUndefined();
    expect(await (await again.wallet).get("user")).toEqual(identity);
  });

  it("shares the wallet when the same CA config is reordered", async () => {
    // Given
    const ordered = walletProfile("ca.example", { pem });
    const reordered = {
      certificateAuthorities: {
        "ca.example": {
          httpOptions: { verify: true },
          tlsCACerts: { pem },
          caName: "ca.example",
          url: "https://ca.example:7054"
        }
      },
      organizations: {
        Org1MSP: { certificateAuthorities: ["ca.example"] }
      }
    };

    // When
    const first = new CAClient("Org1MSP", "admin", "pw", ordered);
    const second = new CAClient("Org1MSP", "admin", "pw", reordered);

    // Then
    expect(second.wallet).toBe(first.wallet);
  });

  it("starts a fresh wallet for the same profile after retireWallet", async () => {
    // Given
    const profile = walletProfile("ca-retire.example", { pem });
    const first = new CAClient("Org1MSP", "admin", "pw", profile);
    const identity = {
      credentials: { certificate: "cert", privateKey: "key" },
      mspId: "Org1MSP",
      type: "X.509"
    };
    await (await first.wallet).put("user", identity);

    // When
    first.retireWallet();
    const second = new CAClient("Org1MSP", "admin", "pw", profile);

    // Then
    expect(second.wallet).not.toBe(first.wallet);
    expect(await (await second.wallet).get("user")).toBeUndefined();
  });

  it("starts a new wallet when the trust root at the same path is replaced", async () => {
    // Given
    const certPath = path.join(directory, "ca-replaced.pem");
    fs.writeFileSync(certPath, pem);
    const profile = walletProfile("ca-replaced.example", { path: certPath });
    const first = new CAClient("Org1MSP", "admin", "pw", profile);
    const identity = {
      credentials: { certificate: "cert", privateKey: "key" },
      mspId: "Org1MSP",
      type: "X.509"
    };
    await (await first.wallet).put("user", identity);

    // When the CA and its root are replaced at the same path
    fs.writeFileSync(certPath, expiredPem);
    const second = new CAClient("Org1MSP", "admin", "pw", profile);

    // Then
    expect(second.wallet).not.toBe(first.wallet);
    expect(await (await second.wallet).get("user")).toBeUndefined();
  });

  it("reads tlsCACerts.path as certificate contents", () => {
    const certPath = path.join(directory, "ca.pem");
    fs.writeFileSync(certPath, pem);

    new CAClient("Org1MSP", "admin", "pw", walletProfile("ca.example", { path: certPath }));

    expect(FabricCAServices).toHaveBeenCalledWith(
      "https://ca.example:7054",
      { trustedRoots: [pem], verify: true },
      "ca.example"
    );
  });

  it("rejects an https CA profile that requires verification but supplies no trusted root", () => {
    // Given
    const profile = {
      organizations: { Org1MSP: { certificateAuthorities: ["ca.example"] } },
      certificateAuthorities: {
        "ca.example": {
          url: "https://ca.example:7054",
          caName: "ca.example",
          httpOptions: { verify: true }
        }
      }
    };

    // When & Then
    expect(() => new CAClient("Org1MSP", "admin", "pw", profile)).toThrow(/no trusted root/);
    expect(FabricCAServices).not.toHaveBeenCalled();
  });

  it("rejects an https CA profile with no trusted root and no explicit verify option", () => {
    // Given
    const profile = {
      organizations: { Org1MSP: { certificateAuthorities: ["ca.example"] } },
      certificateAuthorities: {
        "ca.example": { url: "https://ca.example:7054", caName: "ca.example" }
      }
    };

    // When & Then
    expect(() => new CAClient("Org1MSP", "admin", "pw", profile)).toThrow(/no trusted root/);
  });

  it("keeps verification disabled when the profile explicitly opts out", () => {
    // Given
    const profile = {
      organizations: { Org1MSP: { certificateAuthorities: ["ca.example"] } },
      certificateAuthorities: {
        "ca.example": {
          url: "https://ca.example:7054",
          caName: "ca.example",
          httpOptions: { verify: false }
        }
      }
    };

    // When
    new CAClient("Org1MSP", "admin", "pw", profile);

    // Then
    expect(FabricCAServices).toHaveBeenCalledWith("https://ca.example:7054", { verify: false }, "ca.example");
  });

  it("allows an http CA profile with no trusted root", () => {
    // Given
    const profile = {
      organizations: { Org1MSP: { certificateAuthorities: ["ca.example"] } },
      certificateAuthorities: {
        "ca.example": { url: "http://ca.example:7054", caName: "ca.example" }
      }
    };

    // When
    new CAClient("Org1MSP", "admin", "pw", profile);

    // Then
    expect(FabricCAServices).toHaveBeenCalledWith("http://ca.example:7054", undefined, "ca.example");
  });
});

function certificateOf(identity: unknown): string | undefined {
  return (identity as { credentials?: { certificate?: string } }).credentials?.certificate;
}

function enrolled(id: string) {
  return {
    certificate: `${id}-cert`,
    key: { toBytes: () => `${id}-key` }
  };
}

describe("enrollment retry", () => {
  const register = jest.fn().mockResolvedValue("user-secret");
  const enroll = jest.fn();
  const reenroll = jest.fn();
  const identityUpdate = jest.fn();
  const identityGetOne = jest.fn();

  beforeEach(() => {
    register.mockClear();
    enroll.mockReset();
    reenroll.mockReset();
    identityUpdate.mockReset();
    identityUpdate.mockResolvedValue({ success: true, result: {}, errors: [], messages: [] });
    identityGetOne.mockReset();
    identityGetOne.mockRejectedValue(new Error("Failed to get User"));
    (FabricCAServices as unknown as jest.Mock).mockImplementation(() => ({
      enroll,
      register,
      reenroll,
      newIdentityService: () => ({ update: identityUpdate, getOne: identityGetOne })
    }));
    jest.spyOn(Wallets, "newInMemoryWallet").mockImplementation(async () => {
      const stored = new Map<string, unknown>();
      return {
        get: async (id: string) => stored.get(id),
        put: async (id: string, identity: unknown) => {
          stored.set(id, identity);
        },
        remove: async (id: string) => {
          stored.delete(id);
        },
        getProviderRegistry: () => ({
          getProvider: () => ({
            getUserContext: async () => ({ name: "admin" })
          })
        })
      } as never;
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("registers a new user once when two callers provision together", async () => {
    enroll.mockImplementation(async ({ enrollmentID }: { enrollmentID: string }) => enrolled(enrollmentID));
    const client = new CAClient("OrgTogether", "admin", "pw", orgProfile("OrgTogether"));

    const [first, second] = await Promise.all([
      client.getIdentityOrRegisterUser("alice"),
      client.getIdentityOrRegisterUser("alice")
    ]);

    expect(register).toHaveBeenCalledTimes(1);
    expect(first).toEqual(second);
    expect(certificateOf(first)).toBe("alice-cert");
  });

  it("keeps provisioning separate for different CA endpoints with the same profile name", async () => {
    enroll.mockImplementation(async ({ enrollmentID }: { enrollmentID: string }) => enrolled(enrollmentID));
    const first = new CAClient(
      "OrgScoped",
      "admin",
      "pw",
      orgProfile("OrgScoped", "https://ca-one.example:7054")
    );
    const second = new CAClient(
      "OrgScoped",
      "admin",
      "pw",
      orgProfile("OrgScoped", "https://ca-two.example:7054")
    );

    await Promise.all([first.getIdentityOrRegisterUser("alice"), second.getIdentityOrRegisterUser("alice")]);

    expect(register).toHaveBeenCalledTimes(2);
  });

  it("enrolls the same admin id for independent CAs without waiting on each other", async () => {
    enroll.mockImplementation(async ({ enrollmentID }: { enrollmentID: string }) => enrolled(enrollmentID));
    const first = new CAClient(
      "OrgIndependentOne",
      "admin",
      "pw",
      orgProfile("OrgIndependentOne", "https://ca-indep-one.example:7054")
    );
    const second = new CAClient(
      "OrgIndependentTwo",
      "admin",
      "pw",
      orgProfile("OrgIndependentTwo", "https://ca-indep-two.example:7054")
    );
    const setTimeoutSpy = jest.spyOn(global, "setTimeout");

    await Promise.all([first.isReady(), second.isReady()]);

    expect(setTimeoutSpy).not.toHaveBeenCalled();
    expect(enroll).toHaveBeenCalledTimes(2);
  });

  it("reuses the registration secret when enrollment fails", async () => {
    enroll
      .mockResolvedValueOnce(enrolled("admin"))
      .mockRejectedValueOnce(new Error("enroll down"))
      .mockImplementation(async ({ enrollmentID }: { enrollmentID: string }) => enrolled(enrollmentID));
    const client = new CAClient("OrgRetry", "admin", "pw", orgProfile("OrgRetry"));

    await expect(client.getIdentityOrRegisterUser("bob")).rejects.toThrow("enroll down");
    const identity = await client.getIdentityOrRegisterUser("bob");

    const registeredSecret = (register.mock.calls[0][0] as { enrollmentSecret: string }).enrollmentSecret;
    expect(register).toHaveBeenCalledTimes(1);
    expect(enroll).toHaveBeenLastCalledWith({ enrollmentID: "bob", enrollmentSecret: registeredSecret });
    expect(certificateOf(identity)).toBe("bob-cert");
  });

  it("retains the registered secret and skips re-registering when the registration outcome is unknown", async () => {
    // Given
    enroll.mockImplementation(async ({ enrollmentID }: { enrollmentID: string }) => enrolled(enrollmentID));
    register.mockRejectedValueOnce(Object.assign(new Error("request timed out"), { code: "ETIMEDOUT" }));
    const client = new CAClient("OrgLostResponse", "admin", "pw", orgProfile("OrgLostResponse"));

    // When
    await expect(client.getIdentityOrRegisterUser("carol")).rejects.toThrow("request timed out");
    const registeredSecret = (register.mock.calls[0][0] as { enrollmentSecret: string }).enrollmentSecret;
    const identity = await client.getIdentityOrRegisterUser("carol");

    // Then
    expect(register).toHaveBeenCalledTimes(1);
    expect(enroll).toHaveBeenLastCalledWith({ enrollmentID: "carol", enrollmentSecret: registeredSecret });
    expect(certificateOf(identity)).toBe("carol-cert");
  });

  it("drops the registered secret and registers again when the CA rejects the registration", async () => {
    // Given
    enroll.mockImplementation(async ({ enrollmentID }: { enrollmentID: string }) => enrolled(enrollmentID));
    register.mockRejectedValueOnce(new Error("Registration failed with errors [[ ... ]]"));
    const client = new CAClient("OrgRejected", "admin", "pw", orgProfile("OrgRejected"));

    // When
    await expect(client.getIdentityOrRegisterUser("dave")).rejects.toThrow("Registration failed");
    const firstSecret = (register.mock.calls[0][0] as { enrollmentSecret: string }).enrollmentSecret;
    const identity = await client.getIdentityOrRegisterUser("dave");

    // Then
    const secondSecret = (register.mock.calls[1][0] as { enrollmentSecret: string }).enrollmentSecret;
    expect(register).toHaveBeenCalledTimes(2);
    expect(secondSecret).not.toBe(firstSecret);
    expect(enroll).toHaveBeenLastCalledWith({ enrollmentID: "dave", enrollmentSecret: secondSecret });
    expect(certificateOf(identity)).toBe("dave-cert");
  });

  it("registers again when a registration with a lost response never reached the CA", async () => {
    // Given a registration that timed out without taking effect
    register.mockRejectedValueOnce(Object.assign(new Error("request timed out"), { code: "ETIMEDOUT" }));
    enroll.mockImplementation(async ({ enrollmentID, enrollmentSecret }: Record<string, string>) => {
      if (
        enrollmentID === "dave" &&
        enrollmentSecret === (register.mock.calls[0][0] as { enrollmentSecret: string }).enrollmentSecret
      ) {
        throw new Error("Authentication failure");
      }
      return enrolled(enrollmentID);
    });
    identityGetOne.mockRejectedValue(
      Object.assign(new Error("fabric-ca request identities/dave failed"), {
        errors: [{ code: 63, message: "Failed to get User: sql: no rows in result set" }]
      })
    );
    const client = new CAClient("OrgNeverRegistered", "admin", "pw", orgProfile("OrgNeverRegistered"));
    await expect(client.getIdentityOrRegisterUser("dave")).rejects.toThrow("request timed out");

    // When provisioning is retried
    const identity = await client.getIdentityOrRegisterUser("dave");

    // Then the CA's answer that the id does not exist leads to a new registration with a new secret
    const firstSecret = (register.mock.calls[0][0] as { enrollmentSecret: string }).enrollmentSecret;
    const secondSecret = (register.mock.calls[1][0] as { enrollmentSecret: string }).enrollmentSecret;
    expect(register).toHaveBeenCalledTimes(2);
    expect(secondSecret).not.toBe(firstSecret);
    expect(enroll).toHaveBeenLastCalledWith({ enrollmentID: "dave", enrollmentSecret: secondSecret });
    expect(identityUpdate).not.toHaveBeenCalled();
    expect(certificateOf(identity)).toBe("dave-cert");
  });

  it("resets the secret when enrollment with a retained secret fails for an id the CA has", async () => {
    // Given a registration that timed out but took effect, and a retained secret the CA no longer accepts
    register.mockRejectedValueOnce(Object.assign(new Error("request timed out"), { code: "ETIMEDOUT" }));
    enroll.mockImplementation(async ({ enrollmentID, enrollmentSecret }: Record<string, string>) => {
      if (
        enrollmentID === "frank" &&
        enrollmentSecret === (register.mock.calls[0][0] as { enrollmentSecret: string }).enrollmentSecret
      ) {
        throw new Error("Authentication failure");
      }
      return enrolled(enrollmentID);
    });
    identityGetOne.mockImplementation(async (id: string) => ({
      success: true,
      result: { id, type: "client", affiliation: "org1" }
    }));
    const client = new CAClient("OrgCommittedLost", "admin", "pw", orgProfile("OrgCommittedLost"));
    await expect(client.getIdentityOrRegisterUser("frank")).rejects.toThrow("request timed out");

    // When provisioning is retried
    const identity = await client.getIdentityOrRegisterUser("frank");

    // Then the id is recovered through a secret reset, not registered a second time
    const resetReq = identityUpdate.mock.calls[0][1] as { enrollmentSecret: string };
    expect(register).toHaveBeenCalledTimes(1);
    expect(identityUpdate.mock.calls[0][0]).toBe("frank");
    expect(enroll).toHaveBeenLastCalledWith({
      enrollmentID: "frank",
      enrollmentSecret: resetReq.enrollmentSecret
    });
    expect(certificateOf(identity)).toBe("frank-cert");
  });

  it("keeps the retained secret when the CA cannot be asked about a failed enrollment", async () => {
    // Given a timed-out registration, an enrollment that fails, and an identity lookup that fails
    register.mockRejectedValueOnce(Object.assign(new Error("request timed out"), { code: "ETIMEDOUT" }));
    enroll.mockImplementation(async ({ enrollmentID }: { enrollmentID: string }) => {
      if (enrollmentID === "gina") {
        throw new Error("enroll down");
      }
      return enrolled(enrollmentID);
    });
    identityGetOne.mockRejectedValue(new Error("connect ECONNREFUSED"));
    const client = new CAClient("OrgLookupDown", "admin", "pw", orgProfile("OrgLookupDown"));
    await expect(client.getIdentityOrRegisterUser("gina")).rejects.toThrow("request timed out");

    // When provisioning is retried while the CA lookup is unavailable
    await expect(client.getIdentityOrRegisterUser("gina")).rejects.toThrow("enroll down");

    // Then nothing is registered or reset, and the retained secret is used again
    const retained = (register.mock.calls[0][0] as { enrollmentSecret: string }).enrollmentSecret;
    expect(register).toHaveBeenCalledTimes(1);
    expect(identityUpdate).not.toHaveBeenCalled();
    expect(enroll).toHaveBeenLastCalledWith({ enrollmentID: "gina", enrollmentSecret: retained });
  });

  it("recovers an id the CA already has as a client after the local wallet was lost", async () => {
    // Given a CA that already registered "erin" as a client in the admin's affiliation
    enroll.mockImplementation(async ({ enrollmentID }: { enrollmentID: string }) => enrolled(enrollmentID));
    register.mockRejectedValueOnce(new Error("Identity 'erin' is already registered"));
    identityGetOne.mockImplementation(async (id: string) => ({
      success: true,
      result: { id, type: "client", affiliation: "org1" }
    }));
    const client = new CAClient("OrgRecover", "admin", "pw", orgProfile("OrgRecover"));

    // When a fresh process provisions the id
    const identity = await client.getIdentityOrRegisterUser("erin");

    // Then the admin resets its secret and enrolls once with it
    const resetReq = identityUpdate.mock.calls[0][1] as { enrollmentSecret: string };
    expect(identityUpdate.mock.calls[0][0]).toBe("erin");
    expect(enroll).toHaveBeenLastCalledWith({
      enrollmentID: "erin",
      enrollmentSecret: resetReq.enrollmentSecret
    });
    expect(certificateOf(identity)).toBe("erin-cert");
  });

  it("does not take over an existing id that is not a client in the admin's affiliation", async () => {
    // Given
    enroll.mockImplementation(async ({ enrollmentID }: { enrollmentID: string }) => enrolled(enrollmentID));
    register
      .mockRejectedValueOnce(new Error("Identity 'peer0' is already registered"))
      .mockRejectedValueOnce(new Error("Identity 'frank' is already registered"));
    identityGetOne.mockImplementation(async (id: string) => ({
      success: true,
      result:
        id === "admin"
          ? { id, type: "admin", affiliation: "org1" }
          : { id, type: "peer", affiliation: "org1" }
    }));
    const otherAffiliation = new CAClient("OrgForeign", "admin", "pw", orgProfile("OrgForeign"));

    // When & Then
    await expect(otherAffiliation.getIdentityOrRegisterUser("peer0")).rejects.toThrow("already registered");
    identityGetOne.mockImplementation(async (id: string) => ({
      success: true,
      result: { id, type: "client", affiliation: id === "admin" ? "org1" : "org2" }
    }));
    await expect(otherAffiliation.getIdentityOrRegisterUser("frank")).rejects.toThrow("already registered");
    expect(identityUpdate).not.toHaveBeenCalled();
  });

  it("retries administrator enrollment after a rejection", async () => {
    enroll.mockRejectedValueOnce(new Error("ca down")).mockResolvedValue(enrolled("admin"));
    const client = new CAClient("OrgAdmin", "admin", "pw", orgProfile("OrgAdmin"));

    await expect(client.isReady()).rejects.toThrow("ca down");
    await expect(client.isReady()).resolves.toBe(true);
    expect(enroll).toHaveBeenCalledTimes(2);
  });

  it("re-enrolls an invalidated user without registering again", async () => {
    // Given a user whose first provisioning registered and enrolled it
    enroll.mockImplementation(async ({ enrollmentID }: { enrollmentID: string }) => enrolled(enrollmentID));
    reenroll.mockResolvedValue({ certificate: "alice-recert", key: { toBytes: () => "alice-rekey" } });
    const client = new CAClient("OrgRefresh", "admin", "pw", orgProfile("OrgRefresh"));
    const first = await client.getIdentityOrRegisterUser("alice");

    // When the identity is invalidated and provisioned again
    await client.invalidateIdentity("alice");
    const second = await client.getIdentityOrRegisterUser("alice");

    // Then the id is re-enrolled, not registered a second time
    expect(register).toHaveBeenCalledTimes(1);
    expect(reenroll).toHaveBeenCalledTimes(1);
    expect(certificateOf(first)).toBe("alice-cert");
    expect(certificateOf(second)).toBe("alice-recert");
  });

  it("resets the secret and enrolls when the current certificate is unusable", async () => {
    // Given a provisioned user whose current certificate can no longer be re-enrolled
    enroll.mockImplementation(async ({ enrollmentID }: { enrollmentID: string }) => enrolled(enrollmentID));
    reenroll.mockRejectedValue(new Error("certificate expired"));
    const client = new CAClient("OrgReset", "admin", "pw", orgProfile("OrgReset"));
    await client.getIdentityOrRegisterUser("alice");

    // When the identity is invalidated and provisioned again
    await client.invalidateIdentity("alice");
    const refreshed = await client.getIdentityOrRegisterUser("alice");

    // Then the admin resets the secret through the CA and enrolls once with it, without registering again
    const resetReq = identityUpdate.mock.calls[0][1] as { enrollmentSecret: string };
    expect(register).toHaveBeenCalledTimes(1);
    expect(reenroll).toHaveBeenCalledTimes(1);
    expect(identityUpdate).toHaveBeenCalledTimes(1);
    expect(identityUpdate.mock.calls[0][0]).toBe("alice");
    expect(enroll).toHaveBeenLastCalledWith({
      enrollmentID: "alice",
      enrollmentSecret: resetReq.enrollmentSecret
    });
    expect(certificateOf(refreshed)).toBe("alice-cert");
  });

  it("uses a fresh secret for each reset and retains none", async () => {
    // Given a user whose certificate stays unusable across refreshes
    enroll.mockImplementation(async ({ enrollmentID }: { enrollmentID: string }) => enrolled(enrollmentID));
    reenroll.mockRejectedValue(new Error("certificate expired"));
    const client = new CAClient("OrgResetTwice", "admin", "pw", orgProfile("OrgResetTwice"));
    await client.getIdentityOrRegisterUser("alice");

    // When the identity is invalidated and reset twice
    await client.invalidateIdentity("alice");
    await client.getIdentityOrRegisterUser("alice");
    await client.invalidateIdentity("alice");
    await client.getIdentityOrRegisterUser("alice");

    // Then each reset uses a new secret and the id is never registered again
    const firstSecret = (identityUpdate.mock.calls[0][1] as { enrollmentSecret: string }).enrollmentSecret;
    const secondSecret = (identityUpdate.mock.calls[1][1] as { enrollmentSecret: string }).enrollmentSecret;
    expect(register).toHaveBeenCalledTimes(1);
    expect(identityUpdate).toHaveBeenCalledTimes(2);
    expect(secondSecret).not.toBe(firstSecret);
  });

  it("registers again after retireWallet clears a secret retained for a pending registration", async () => {
    // Given a registration that succeeded but whose enrollment failed, leaving the secret retained
    enroll
      .mockResolvedValueOnce(enrolled("admin"))
      .mockRejectedValueOnce(new Error("enroll down"))
      .mockImplementation(async ({ enrollmentID }: { enrollmentID: string }) => enrolled(enrollmentID));
    const profile = orgProfile("OrgRetireSecret");
    const first = new CAClient("OrgRetireSecret", "admin", "pw", profile);
    await expect(first.getIdentityOrRegisterUser("alice")).rejects.toThrow("enroll down");

    // When
    first.retireWallet();
    const second = new CAClient("OrgRetireSecret", "admin", "pw", profile);
    await second.getIdentityOrRegisterUser("alice");

    // Then
    expect(register).toHaveBeenCalledTimes(2);
  });

  it("refreshes a cached identity whose certificate has expired", async () => {
    // Given a user enrolled with a certificate that has since expired
    enroll.mockImplementation(async ({ enrollmentID }: { enrollmentID: string }) =>
      enrollmentID === "alice"
        ? { certificate: expiredPem, key: { toBytes: () => "alice-key" } }
        : enrolled(enrollmentID)
    );
    reenroll.mockResolvedValue({ certificate: "alice-recert", key: { toBytes: () => "alice-rekey" } });
    const client = new CAClient("OrgExpired", "admin", "pw", orgProfile("OrgExpired"));
    const first = await client.getIdentityOrRegisterUser("alice");

    // When the identity is requested again
    const second = await client.getIdentityOrRegisterUser("alice");

    // Then it is re-enrolled instead of returned from the wallet, and not registered again
    expect(certificateOf(first)).toBe(expiredPem);
    expect(certificateOf(second)).toBe("alice-recert");
    expect(reenroll).toHaveBeenCalledTimes(1);
    expect(register).toHaveBeenCalledTimes(1);
  });

  it("re-enrolls the admin after invalidateIdentity", async () => {
    // Given
    enroll.mockImplementation(async ({ enrollmentID }: { enrollmentID: string }) => enrolled(enrollmentID));
    const client = new CAClient("OrgInvalidateAdmin", "admin", "pw", orgProfile("OrgInvalidateAdmin"));
    await client.isReady();

    // When
    await client.invalidateIdentity("admin");
    await client.isReady();

    // Then
    expect(enroll).toHaveBeenCalledTimes(2);
  });

  it("does not hand out or keep an identity whose enrollment finished after invalidation", async () => {
    // Given a user enrollment that is still running
    let finishUserEnrollment: () => void = () => undefined;
    enroll.mockImplementation(async ({ enrollmentID }: { enrollmentID: string }) => {
      if (enrollmentID === "alice") {
        await new Promise<void>((resolve) => (finishUserEnrollment = resolve));
      }
      return enrolled(enrollmentID);
    });
    const client = new CAClient("OrgStaleEnroll", "admin", "pw", orgProfile("OrgStaleEnroll"));
    const provisioning = client.getIdentityOrRegisterUser("alice");
    await new Promise((resolve) => setImmediate(resolve));

    // When the identity is invalidated before that enrollment finishes
    await client.invalidateIdentity("alice");
    finishUserEnrollment();

    // Then
    await expect(provisioning).rejects.toThrow("invalidated while it was being provisioned");
    expect(await (await client.wallet).get("alice")).toBeUndefined();
  });

  it("does not report ready on a shared admin identity another client invalidated", async () => {
    // Given two clients in the same scope that are both ready
    enroll.mockImplementation(async ({ enrollmentID }: { enrollmentID: string }) => enrolled(enrollmentID));
    const profile = orgProfile("OrgSharedAdmin");
    const first = new CAClient("OrgSharedAdmin", "admin", "pw", profile);
    const second = new CAClient("OrgSharedAdmin", "admin", "pw", profile);
    await first.isReady();
    await second.isReady();
    expect(enroll).toHaveBeenCalledTimes(1);

    // When one client invalidates the shared admin identity
    await first.invalidateIdentity("admin");
    await second.isReady();

    // Then the other client enrolls the admin again and the wallet holds it
    expect(enroll).toHaveBeenCalledTimes(2);
    expect(await (await second.wallet).get("admin")).toBeDefined();
  });

  it("re-enrolls instead of reporting ready when the admin identity left the wallet", async () => {
    // Given a ready client whose admin identity is then removed from the shared wallet directly
    enroll.mockImplementation(async ({ enrollmentID }: { enrollmentID: string }) => enrolled(enrollmentID));
    const client = new CAClient("OrgAdminGone", "admin", "pw", orgProfile("OrgAdminGone"));
    await client.isReady();
    await (await client.wallet).remove("admin");

    // When
    const ready = await client.isReady();

    // Then
    expect(ready).toBe(true);
    expect(enroll).toHaveBeenCalledTimes(2);
    expect(await (await client.wallet).get("admin")).toBeDefined();
  });

  it("does not write an admin enrollment that finished after the admin was invalidated", async () => {
    // Given an admin enrollment that is still running
    let finishAdminEnrollment: () => void = () => undefined;
    let calls = 0;
    enroll.mockImplementation(async ({ enrollmentID }: { enrollmentID: string }) => {
      calls += 1;
      if (calls === 1) {
        await new Promise<void>((resolve) => (finishAdminEnrollment = resolve));
        return { certificate: "stale-admin-cert", key: { toBytes: () => "stale-key" } };
      }
      return enrolled(enrollmentID);
    });
    const client = new CAClient("OrgStaleAdmin", "admin", "pw", orgProfile("OrgStaleAdmin"));
    const firstReady = client.isReady();
    await new Promise((resolve) => setImmediate(resolve));

    // When the admin is invalidated before that enrollment finishes
    await client.invalidateIdentity("admin");
    finishAdminEnrollment();

    // Then the stale enrollment is rejected and never reaches the wallet
    await expect(firstReady).rejects.toThrow("invalidated while it was being provisioned");
    expect(await (await client.wallet).get("admin")).toBeUndefined();
    await client.isReady();
    expect(certificateOf((await (await client.wallet).get("admin")) as never)).toBe("admin-cert");
  });

  it("shares cached identities across admin secrets by default", async () => {
    // Given a ready client for a profile
    enroll.mockImplementation(async ({ enrollmentID }: { enrollmentID: string }) => enrolled(enrollmentID));
    const profile = orgProfile("OrgReuseDefault");
    const first = new CAClient("OrgReuseDefault", "admin", "pw", profile);
    await first.isReady();

    // When a client with a different admin secret is built for the same profile
    const second = new CAClient("OrgReuseDefault", "admin", "wrong", profile);
    await second.isReady();

    // Then it reuses the scope and never presents its secret to the CA
    expect(second.credentialCheck).toBe("reuse");
    expect(second.wallet).toBe(first.wallet);
    expect(enroll).toHaveBeenCalledTimes(1);
  });

  it("checks a different admin secret against the CA in fresh mode", async () => {
    // Given a ready client for a profile, and a CA that accepts only the right admin secret
    enroll.mockImplementation(async ({ enrollmentID, enrollmentSecret }: Record<string, string>) => {
      if (enrollmentID === "admin" && enrollmentSecret !== "pw") {
        throw new Error("Authentication failure");
      }
      return enrolled(enrollmentID);
    });
    const profile = orgProfile("OrgFresh");
    const first = new CAClient("OrgFresh", "admin", "pw", profile, { credentialCheck: "fresh" });
    await first.getIdentityOrRegisterUser("alice");

    // When clients with a wrong secret and with the same secret are built for the same profile
    const wrong = new CAClient("OrgFresh", "admin", "wrong", profile, { credentialCheck: "fresh" });
    const same = new CAClient("OrgFresh", "admin", "pw", profile, { credentialCheck: "fresh" });

    // Then the wrong secret gets its own wallet and fails at the CA, and the same secret shares the scope
    expect(wrong.wallet).not.toBe(first.wallet);
    await expect(wrong.isReady()).rejects.toThrow("Authentication failure");
    await expect(wrong.getIdentityOrRegisterUser("alice")).rejects.toThrow("Authentication failure");
    expect(same.wallet).toBe(first.wallet);
    expect(certificateOf(await same.getIdentityOrRegisterUser("alice"))).toBe("alice-cert");
    expect(register).toHaveBeenCalledTimes(1);
  });

  it("keeps a fresh mode scope separate from the default scope", async () => {
    // Given
    const profile = orgProfile("OrgFreshVsReuse");

    // When
    const reuse = new CAClient("OrgFreshVsReuse", "admin", "pw", profile);
    const fresh = new CAClient("OrgFreshVsReuse", "admin", "pw", profile, { credentialCheck: "fresh" });

    // Then
    expect(fresh.wallet).not.toBe(reuse.wallet);
  });

  it("does not put the admin secret in the fresh mode scope", () => {
    // Given
    const secret = "a-very-distinctive-admin-secret";

    // When
    const client = new CAClient("OrgFreshScope", "admin", secret, orgProfile("OrgFreshScope"), {
      credentialCheck: "fresh"
    });

    // Then
    const scope = (client as unknown as { provisioningScope: string }).provisioningScope;
    expect(scope).not.toContain(secret);
    expect(scope).not.toContain(Buffer.from(secret).toString("base64"));
  });

  it("rejects an unknown credential check mode", () => {
    // When & Then
    expect(
      () =>
        new CAClient("OrgBadMode", "admin", "pw", orgProfile("OrgBadMode"), {
          credentialCheck: "sometimes" as never
        })
    ).toThrow('Unsupported credentialCheck "sometimes"');
  });

  it("takes back an admin identity whose wallet write overlapped an invalidation", async () => {
    // Given a wallet whose first admin write is still in progress
    enroll.mockImplementation(async ({ enrollmentID }: { enrollmentID: string }) => enrolled(enrollmentID));
    const client = new CAClient("OrgWriteRace", "admin", "pw", orgProfile("OrgWriteRace"));
    const wallet = await client.wallet;
    const put = wallet.put.bind(wallet);
    let finishPut: () => void = () => undefined;
    jest.spyOn(wallet, "put").mockImplementationOnce(async (id, identity) => {
      await new Promise<void>((resolve) => (finishPut = resolve));
      await put(id, identity);
    });
    const firstReady = client.isReady();
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));

    // When the admin is invalidated while that write is in progress
    await client.invalidateIdentity("admin");
    finishPut();

    // Then the overlapping enrollment is rejected and its identity is not left in the wallet
    await expect(firstReady).rejects.toThrow("invalidated while it was being provisioned");
    expect(await wallet.get("admin")).toBeUndefined();
  });

  it("does not let a stale refresh write over a newer invalidation", async () => {
    // Given a provisioned user whose refresh is still running
    enroll.mockImplementation(async ({ enrollmentID }: { enrollmentID: string }) => enrolled(enrollmentID));
    let finishReenroll: () => void = () => undefined;
    reenroll.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => (finishReenroll = resolve));
      return { certificate: "stale-recert", key: { toBytes: () => "stale-rekey" } };
    });
    const client = new CAClient("OrgStaleRefresh", "admin", "pw", orgProfile("OrgStaleRefresh"));
    await client.getIdentityOrRegisterUser("alice");
    await client.invalidateIdentity("alice");
    const refreshing = client.getIdentityOrRegisterUser("alice");
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));

    // When the identity is invalidated again before that refresh finishes
    await client.invalidateIdentity("alice");
    finishReenroll();

    // Then the stale refresh neither returns nor stores its identity, and does not reset the secret
    await expect(refreshing).rejects.toThrow("invalidated while it was being provisioned");
    expect(await (await client.wallet).get("alice")).toBeUndefined();
    expect(identityUpdate).not.toHaveBeenCalled();
  });
});

describe("pending enrollment ids", () => {
  it.each(["constructor", "toString", "__proto__"])("enrolls %s as its own user id", async (userId) => {
    const caClient = {
      enroll: jest.fn().mockResolvedValue({
        certificate: "cert",
        key: { toBytes: () => "key-bytes" }
      })
    };
    const wallet = {
      get: jest.fn().mockResolvedValue(undefined),
      put: jest.fn().mockResolvedValue(undefined)
    };

    const identity = await enrollUser(
      caClient as never,
      wallet as never,
      "Org1MSP",
      userId,
      "secret",
      "scope"
    );

    expect(caClient.enroll).toHaveBeenCalledWith({ enrollmentID: userId, enrollmentSecret: "secret" });
    expect(wallet.put).toHaveBeenCalledWith(userId, expect.objectContaining({ type: "X.509" }));
    expect(identity.mspId).toBe("Org1MSP");
  });
});

describe("cached identity reuse", () => {
  it("returns the wallet identity without checking a later enrollment secret", async () => {
    // Given
    const cachedIdentity = {
      credentials: { certificate: "cached-cert", privateKey: "cached-key" },
      mspId: "Org1MSP",
      type: "X.509"
    };
    const caClient = { enroll: jest.fn() };
    const wallet = {
      get: jest.fn().mockResolvedValue(cachedIdentity),
      put: jest.fn()
    };

    // When
    const identity = await enrollUser(
      caClient as never,
      wallet as never,
      "Org1MSP",
      "alice",
      "a-different-secret",
      "scope"
    );

    // Then
    expect(identity).toBe(cachedIdentity);
    expect(caClient.enroll).not.toHaveBeenCalled();
    expect(wallet.put).not.toHaveBeenCalled();
  });
});

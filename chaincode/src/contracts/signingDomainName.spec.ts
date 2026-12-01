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
import { ChainCallDTO, RuntimeError, UnauthorizedError } from "@gala-chain/api";

import { assertSigningDomainName, expectedSigningDomainName } from "./signingDomainName";

describe("expectedSigningDomainName", () => {
  const original = process.env.GC_NETWORK;

  afterEach(() => {
    if (original === undefined) {
      delete process.env.GC_NETWORK;
    } else {
      process.env.GC_NETWORK = original;
    }
  });

  it("maps each supported network to its domain name", () => {
    delete process.env.GC_NETWORK;
    expect(expectedSigningDomainName()).toBe("GalaChainDev");
    process.env.GC_NETWORK = "";
    expect(expectedSigningDomainName()).toBe("GalaChainDev");
    process.env.GC_NETWORK = "DEV";
    expect(expectedSigningDomainName()).toBe("GalaChainDev");
    process.env.GC_NETWORK = "MNT";
    expect(expectedSigningDomainName()).toBe("GalaChain");
    process.env.GC_NETWORK = "STG";
    expect(expectedSigningDomainName()).toBe("GalaChainStage");
  });

  it("rejects an unrecognized network value", () => {
    // Given
    process.env.GC_NETWORK = "MNET";

    // When & Then
    expect(() => expectedSigningDomainName()).toThrow(RuntimeError);
    expect(() => expectedSigningDomainName()).toThrow(
      "Unsupported GC_NETWORK value MNET. Expected one of MNT, STG, DEV, or leave it unset for development."
    );
  });
});

describe("assertSigningDomainName", () => {
  const original = process.env.GC_NETWORK;

  afterEach(() => {
    if (original === undefined) {
      delete process.env.GC_NETWORK;
    } else {
      process.env.GC_NETWORK = original;
    }
  });

  function eip712(name?: string): ChainCallDTO {
    return {
      domain: name === undefined ? {} : { name },
      types: { Message: [{ name: "uniqueKey", type: "string" }] }
    } as unknown as ChainCallDTO;
  }

  it("accepts the name for this deployment", () => {
    delete process.env.GC_NETWORK;
    expect(() => assertSigningDomainName(eip712("GalaChainDev"))).not.toThrow();
    process.env.GC_NETWORK = "MNT";
    expect(() => assertSigningDomainName(eip712("GalaChain"))).not.toThrow();
    process.env.GC_NETWORK = "STG";
    expect(() => assertSigningDomainName(eip712("GalaChainStage"))).not.toThrow();
  });

  it("rejects a name from another deployment", () => {
    delete process.env.GC_NETWORK;
    expect(() => assertSigningDomainName(eip712("GalaChain"))).toThrow(UnauthorizedError);
    try {
      assertSigningDomainName(eip712("GalaChain"));
    } catch (error) {
      const unauthorized = error as UnauthorizedError;
      expect(unauthorized.message).toBe(
        "EIP-712 domain name must be GalaChainDev for this deployment. Received GalaChain."
      );
      expect(unauthorized.payload).toEqual({ expected: "GalaChainDev", received: "GalaChain" });
    }
    expect(() => assertSigningDomainName(eip712())).toThrow(
      "EIP-712 domain name must be GalaChainDev for this deployment. Received none."
    );
    process.env.GC_NETWORK = "STG";
    expect(() => assertSigningDomainName(eip712("GalaChain"))).toThrow(
      "EIP-712 domain name must be GalaChainStage for this deployment. Received GalaChain."
    );
  });

  it("rejects a typed-data payload whose domainName names another deployment", () => {
    // Given
    process.env.GC_NETWORK = "MNT";
    const dto = { ...eip712("GalaChain"), domainName: "GalaChainStage" } as unknown as ChainCallDTO;

    // When & Then
    expect(() => assertSigningDomainName(dto)).toThrow(
      "Signed domainName must be GalaChain for this deployment. Received GalaChainStage."
    );
  });
});

describe("assertSigningDomainName for signatures that are not EIP-712", () => {
  const original = process.env.GC_NETWORK;

  afterEach(() => {
    if (original === undefined) {
      delete process.env.GC_NETWORK;
    } else {
      process.env.GC_NETWORK = original;
    }
  });

  function plain(domainName?: string): ChainCallDTO {
    return (domainName === undefined ? {} : { domainName }) as ChainCallDTO;
  }

  it.each([
    ["MNT", undefined],
    ["MNT", "GalaChain"],
    ["STG", "GalaChainStage"],
    ["DEV", "GalaChainDev"],
    [undefined, "GalaChainDev"]
  ])("accepts on %s a payload with domainName %s", (network, domainName) => {
    // Given
    if (network === undefined) {
      delete process.env.GC_NETWORK;
    } else {
      process.env.GC_NETWORK = network;
    }

    // When & Then
    expect(() => assertSigningDomainName(plain(domainName))).not.toThrow();
  });

  it.each([
    ["MNT", "GalaChainStage", "GalaChain"],
    ["MNT", "GalaChainDev", "GalaChain"],
    ["STG", undefined, "GalaChainStage"],
    ["STG", "GalaChain", "GalaChainStage"],
    ["STG", "GalaChainDev", "GalaChainStage"],
    ["DEV", undefined, "GalaChainDev"],
    ["DEV", "GalaChainStage", "GalaChainDev"],
    [undefined, undefined, "GalaChainDev"]
  ])("rejects on %s a payload with domainName %s", (network, domainName, expected) => {
    // Given
    if (network === undefined) {
      delete process.env.GC_NETWORK;
    } else {
      process.env.GC_NETWORK = network;
    }

    // When & Then
    expect(() => assertSigningDomainName(plain(domainName))).toThrow(
      `Signed domainName must be ${expected} for this deployment. Received ${domainName ?? "none"}.`
    );
  });
});

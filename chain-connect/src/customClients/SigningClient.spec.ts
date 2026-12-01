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
import { signatures } from "@gala-chain/api";
import { Wallet } from "ethers";

import { mockFetch } from "../../test/test-utils";
import { PublicKeyApi } from "../chainApis";
import { SigningType } from "../types";
import { generateEIP712Types } from "../utils";
import { SigningClient } from "./SigningClient";

const firstKey = "0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const secondKey = "0x311e3750b1b698e70a2b37fd08b68fdcb389f955faea163f6ffa5be65cd0c251";

const multisigPayload = {
  quantity: "1",
  tokenInstances: [{ collection: "GALA", instance: "0" }],
  signerAddress: "eth|63580d94c574ad78b121c267",
  dtoOperation: "asset-channel_basic-asset_GalaChainToken:TransferToken",
  dtoExpiresAt: 4000000000000,
  uniqueKey: "multisig-1"
};

function recoveredAddress(signature: string, dto: object): string {
  return "0x" + signatures.getEthAddress(signatures.recoverPublicKey(signature, dto));
}

describe("SigningClient personal sign", () => {
  it.each<["MNT" | "STG" | undefined, string | undefined]>([
    ["MNT", undefined],
    ["STG", "GalaChainStage"],
    [undefined, "GalaChainDev"]
  ])("signs on %s the domain name %s into the payload", async (network, expected) => {
    // Given
    const client = new SigningClient(secondKey, {
      signingType: SigningType.PERSONAL_SIGN,
      network,
      channel: "asset-channel",
      chaincode: "basic-asset",
      contract: "GalaChainToken"
    });

    // When
    const signed = await client.sign("TransferToken", { quantity: "1" });

    // Then
    expect((signed as { domainName?: string }).domainName).toBe(expected);
    expect(recoveredAddress(signed.signature as string, signed)).toBe(new Wallet(secondKey).address);
    const changed = { ...signed, domainName: "GalaChainOther" };
    expect(recoveredAddress(signed.signature as string, changed)).not.toBe(new Wallet(secondKey).address);
  });

  it("keeps a domain name the payload already names", async () => {
    // Given
    const client = new SigningClient(secondKey, {
      signingType: SigningType.PERSONAL_SIGN,
      network: "STG",
      channel: "asset-channel",
      chaincode: "basic-asset",
      contract: "GalaChainToken"
    });

    // When
    const signed = await client.sign("TransferToken", { quantity: "1", domainName: "GalaChainDev" });

    // Then
    expect((signed as { domainName?: string }).domainName).toBe("GalaChainDev");
  });

  it("recovers through the chain verifier and drops typed-data metadata", async () => {
    const privateKey = "0x311e3750b1b698e70a2b37fd08b68fdcb389f955faea163f6ffa5be65cd0c251";
    const client = new SigningClient(privateKey, {
      signingType: SigningType.PERSONAL_SIGN,
      channel: "asset-channel",
      chaincode: "basic-asset",
      contract: "GalaChainToken"
    });

    const signed = await client.sign("TransferToken", {
      quantity: "1",
      domain: { name: "GalaChain" },
      types: { TransferToken: [{ name: "quantity", type: "string" }] }
    });

    expect(signed).not.toHaveProperty("domain");
    expect(signed).not.toHaveProperty("types");
    const recovered = signatures.recoverPublicKey(signed.signature as string, signed);
    expect("0x" + signatures.getEthAddress(recovered)).toBe(new Wallet(privateKey).address);
  });

  it("uses the stage domain name and does not set chainId", async () => {
    const privateKey = "0x311e3750b1b698e70a2b37fd08b68fdcb389f955faea163f6ffa5be65cd0c251";
    const client = new SigningClient(privateKey, {
      network: "STG",
      channel: "asset-channel",
      chaincode: "basic-asset",
      contract: "GalaChainToken"
    });

    const signed = await client.sign("TransferToken", { quantity: "1" });

    expect((signed as { domain?: { name?: string; chainId?: unknown } }).domain).toEqual({
      name: "GalaChainStage"
    });
  });

  it("names the operation before it signs", async () => {
    const privateKey = "0x311e3750b1b698e70a2b37fd08b68fdcb389f955faea163f6ffa5be65cd0c251";
    const client = new SigningClient(privateKey, {
      signingType: SigningType.PERSONAL_SIGN,
      channel: "product-channel",
      chaincode: "basic-product",
      contract: "PublicKeyContract"
    });

    const signed = await client.sign("GetMyProfile", {});

    expect((signed as { dtoOperation?: string }).dtoOperation).toBe(
      "product-channel_basic-product_PublicKeyContract:GetMyProfile"
    );
    const recovered = signatures.recoverPublicKey(signed.signature as string, signed);
    expect("0x" + signatures.getEthAddress(recovered)).toBe(new Wallet(privateKey).address);
  });

  it("rejects signing when no operation can be derived", async () => {
    const privateKey = "0x311e3750b1b698e70a2b37fd08b68fdcb389f955faea163f6ffa5be65cd0c251";
    const client = new SigningClient(privateKey, { signingType: SigningType.PERSONAL_SIGN });

    await expect(client.sign("GetMyProfile", {})).rejects.toThrow("Cannot sign without an operation");
  });

  it("uses the api contract instead of the signer contract", async () => {
    const privateKey = "0x311e3750b1b698e70a2b37fd08b68fdcb389f955faea163f6ffa5be65cd0c251";
    const connection = new SigningClient(privateKey, {
      signingType: SigningType.PERSONAL_SIGN,
      channel: "product-channel",
      chaincode: "basic-product",
      contract: "GalaChainToken"
    });
    const api = new PublicKeyApi("https://example.com", connection, "PublicKeyContract");
    mockFetch({ Data: {}, Status: 1 });

    await api.GetMyProfile();

    const raw = (global.fetch as jest.Mock).mock.calls[0][1].body as string;
    expect(JSON.parse(raw).dtoOperation).toBe("product-channel_basic-product_PublicKeyContract:GetMyProfile");
  });
});

describe("SigningClient typed data", () => {
  it("drops carried domain and types and returns data matching the signature", async () => {
    // Given
    const client = new SigningClient(secondKey, {
      channel: "asset-channel",
      chaincode: "basic-asset",
      contract: "GalaChainToken"
    });

    // When
    const signed = await client.sign("TransferToken", {
      quantity: "1",
      uniqueKey: "typed-1",
      domain: { name: "PreviousContext" },
      types: { TransferToken: [{ name: "quantity", type: "string" }] }
    });

    // Then
    expect((signed as { domain?: { name?: string } }).domain?.name).toBe("GalaChainDev");
    expect(recoveredAddress(signed.signature as string, signed)).toBe(new Wallet(secondKey).address);
  });
});

describe("SigningClient multisig", () => {
  it("adds a typed-data signature into the existing multisig set", async () => {
    // Given
    const first = new Wallet(firstKey);
    const types = generateEIP712Types("TransferToken", multisigPayload);
    const domain = { name: "GalaChainDev" };
    const firstSignature = await first.signTypedData(domain, types, multisigPayload);
    const signedOnce = {
      ...multisigPayload,
      types,
      domain,
      prefix: "first-prefix",
      signature: firstSignature
    };
    const client = new SigningClient(secondKey, {
      channel: "asset-channel",
      chaincode: "basic-asset",
      contract: "GalaChainToken"
    });

    // When
    const signed = await client.sign("TransferToken", signedOnce);

    // Then
    expect(signed.signature).toBeUndefined();
    expect(signed.multisig?.[0]).toBe(firstSignature);
    expect(recoveredAddress(signed.multisig?.[0] as string, signed)).toBe(first.address);
    expect(recoveredAddress(signed.multisig?.[1] as string, signed)).toBe(new Wallet(secondKey).address);
  });

  it("returns a types map consistent with the one it actually signed", async () => {
    // Given
    const first = new Wallet(firstKey);
    const types = generateEIP712Types("TransferToken", multisigPayload);
    const domain = { name: "GalaChainDev" };
    const firstSignature = await first.signTypedData(domain, types, multisigPayload);
    // Carried types still include the EIP712Domain entry, as a verifier-shaped payload would.
    const carriedTypes = { ...types, EIP712Domain: [{ name: "name", type: "string" }] };
    const signedOnce = {
      ...multisigPayload,
      types: carriedTypes,
      domain,
      prefix: "first-prefix",
      signature: firstSignature
    };
    const client = new SigningClient(secondKey, {
      channel: "asset-channel",
      chaincode: "basic-asset",
      contract: "GalaChainToken"
    });

    // When
    const signed = await client.sign("TransferToken", signedOnce);

    // Then
    expect(signed.types).toEqual(types);
    expect(recoveredAddress(signed.multisig?.[0] as string, signed)).toBe(first.address);
    expect(recoveredAddress(signed.multisig?.[1] as string, signed)).toBe(new Wallet(secondKey).address);
  });

  it("adds a personal signature when the existing signatures use personal sign", async () => {
    // Given
    const first = new Wallet(firstKey);
    const message = signatures.personalSignMessage(multisigPayload);
    const prefix = signatures.ethereumPersonalSignPrefix(message);
    const firstSignature = await first.signMessage(message);
    const client = new SigningClient(secondKey, {
      signingType: SigningType.PERSONAL_SIGN,
      channel: "asset-channel",
      chaincode: "basic-asset",
      contract: "GalaChainToken"
    });

    // When
    const signed = await client.sign("TransferToken", {
      ...multisigPayload,
      prefix,
      multisig: [firstSignature]
    });

    // Then
    expect("types" in signed).toBe(false);
    expect(signed.prefix).toBe(prefix);
    expect(recoveredAddress(signed.multisig?.[0] as string, signed)).toBe(first.address);
    expect(recoveredAddress(signed.multisig?.[1] as string, signed)).toBe(new Wallet(secondKey).address);
  });

  it("rejects a payload whose signatures a local key cannot match", async () => {
    // Given
    const client = new SigningClient(secondKey, {
      channel: "asset-channel",
      chaincode: "basic-asset",
      contract: "GalaChainToken"
    });

    // When & Then
    await expect(
      client.sign("TransferToken", { ...multisigPayload, signature: "0xexisting" })
    ).rejects.toThrow("Cannot add a signature");
  });
});

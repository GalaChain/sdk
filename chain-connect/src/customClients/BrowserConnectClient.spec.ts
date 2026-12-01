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
import { Eip1193Provider, TypedDataField, Wallet, getBytes } from "ethers";

import { SigningType } from "../types";
import { generateEIP712Types } from "../utils";
import { BrowserConnectClient } from "./BrowserConnectClient";

const firstKey = "0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const secondKey = "0x311e3750b1b698e70a2b37fd08b68fdcb389f955faea163f6ffa5be65cd0c251";

/** EIP-1193 provider backed by a local ethers wallet. */
function walletProvider(wallet: Wallet): Eip1193Provider & { on: jest.Mock; removeListener: jest.Mock } {
  return {
    on: jest.fn(),
    removeListener: jest.fn(),
    async request({ method, params }: { method: string; params?: Array<unknown> }) {
      switch (method) {
        case "eth_requestAccounts":
        case "eth_accounts":
          return [wallet.address];
        case "eth_chainId":
          return "0x1";
        case "personal_sign":
          return wallet.signMessage(getBytes(params?.[0] as string));
        case "eth_signTypedData_v4": {
          const typedData = JSON.parse(params?.[1] as string);
          const { EIP712Domain: _domainType, ...types } = typedData.types as Record<string, TypedDataField[]>;
          return wallet.signTypedData(typedData.domain, types, typedData.message);
        }
        default:
          throw new Error(`Method not mocked: ${method}`);
      }
    }
  };
}

function recoveredAddress(signature: string, dto: object): string {
  return "0x" + signatures.getEthAddress(signatures.recoverPublicKey(signature, dto));
}

/**
 * EIP-1193 provider whose connected account (`eth_requestAccounts`) differs from the
 * account its default signer would use (`eth_accounts`), simulating a wallet whose
 * default signer was reassigned after connecting.
 */
function mismatchedSignerProvider(
  connected: Wallet,
  defaultSigner: Wallet
): Eip1193Provider & { on: jest.Mock; removeListener: jest.Mock } {
  return {
    on: jest.fn(),
    removeListener: jest.fn(),
    async request({ method, params }: { method: string; params?: Array<unknown> }) {
      switch (method) {
        case "eth_requestAccounts":
          return [connected.address];
        case "eth_accounts":
          return [defaultSigner.address];
        case "eth_chainId":
          return "0x1";
        case "personal_sign":
          return defaultSigner.signMessage(getBytes(params?.[0] as string));
        case "eth_signTypedData_v4": {
          const typedData = JSON.parse(params?.[1] as string);
          const { EIP712Domain: _domainType, ...types } = typedData.types as Record<string, TypedDataField[]>;
          return defaultSigner.signTypedData(typedData.domain, types, typedData.message);
        }
        default:
          throw new Error(`Method not mocked: ${method}`);
      }
    }
  };
}

const multisigPayload = {
  quantity: "1",
  tokenInstances: [{ collection: "GALA", instance: "0" }],
  signerAddress: "eth|63580d94c574ad78b121c267",
  dtoOperation: "asset-channel_basic-asset_GalaChainToken:TransferToken",
  dtoExpiresAt: 4000000000000,
  uniqueKey: "multisig-1"
};

describe("BrowserConnectClient multisig", () => {
  it("adds a typed-data signature that verifies against the first signer's types and domain", async () => {
    // Given
    const first = new Wallet(firstKey);
    const second = new Wallet(secondKey);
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
    const client = new BrowserConnectClient(walletProvider(second), { network: "STG" });
    await client.connect();

    // When
    const signed = await client.sign("TransferToken", signedOnce);

    // Then
    expect(signed.signature).toBeUndefined();
    expect(signed.types).toEqual(types);
    expect(signed.domain).toEqual(domain);
    expect(signed.prefix).toBe("first-prefix");
    expect(signed.multisig?.[0]).toBe(firstSignature);
    expect(recoveredAddress(signed.multisig?.[0] as string, signed)).toBe(first.address);
    expect(recoveredAddress(signed.multisig?.[1] as string, signed)).toBe(second.address);
  });

  it("returns a types map consistent with the one it actually signed", async () => {
    // Given
    const first = new Wallet(firstKey);
    const second = new Wallet(secondKey);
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
    const client = new BrowserConnectClient(walletProvider(second), { network: "STG" });
    await client.connect();

    // When
    const signed = await client.sign("TransferToken", signedOnce);

    // Then
    expect(signed.types).toEqual(types);
    expect(recoveredAddress(signed.multisig?.[0] as string, signed)).toBe(first.address);
    expect(recoveredAddress(signed.multisig?.[1] as string, signed)).toBe(second.address);
  });

  it("adds a personal signature when the existing signatures use personal sign", async () => {
    // Given
    const first = new Wallet(firstKey);
    const second = new Wallet(secondKey);
    const message = signatures.personalSignMessage(multisigPayload);
    const prefix = signatures.ethereumPersonalSignPrefix(message);
    const firstSignature = await first.signMessage(message);
    const client = new BrowserConnectClient(walletProvider(second));
    await client.connect();

    // When
    const signed = await client.sign(
      "TransferToken",
      { ...multisigPayload, prefix, multisig: [firstSignature] },
      SigningType.SIGN_TYPED_DATA
    );

    // Then
    expect("types" in signed).toBe(false);
    expect(signed.prefix).toBe(prefix);
    expect(recoveredAddress(signed.multisig?.[0] as string, signed)).toBe(first.address);
    expect(recoveredAddress(signed.multisig?.[1] as string, signed)).toBe(second.address);
  });

  it("rejects a fresh signing request when no operation can be derived", async () => {
    // Given
    const client = new BrowserConnectClient(walletProvider(new Wallet(secondKey)));
    await client.connect();

    // When & Then
    await expect(client.sign("TransferToken", { quantity: "1", uniqueKey: "k" })).rejects.toThrow(
      "Cannot sign without an operation"
    );
  });

  it("rejects a payload whose signatures a wallet cannot match", async () => {
    // Given
    const client = new BrowserConnectClient(walletProvider(new Wallet(secondKey)));
    await client.connect();

    // When & Then
    await expect(
      client.sign("TransferToken", { ...multisigPayload, signature: "0xexisting" })
    ).rejects.toThrow("Cannot add a wallet signature");
    await expect(
      client.sign("TransferToken", { ...multisigPayload, prefix: "0x1234", signature: "0xexisting" })
    ).rejects.toThrow("Cannot add a wallet signature");
  });

  it("restores the trace context onto a fresh typed-data signature", async () => {
    // Given
    const wallet = new Wallet(firstKey);
    const trace = { traceId: "0123456789abcdef0123456789abcdef", spanId: "0123456789abcdef" };
    const client = new BrowserConnectClient(walletProvider(wallet), { network: "STG" });
    await client.connect();

    // When
    const signed = await client.sign("TransferToken", { ...multisigPayload, trace });

    // Then
    expect(signed.trace).toEqual(trace);
    expect(recoveredAddress(signed.signature as string, signed)).toBe(wallet.address);
  });

  it("restores the trace context onto a fresh personal-sign signature", async () => {
    // Given
    const wallet = new Wallet(firstKey);
    const trace = { traceId: "0123456789abcdef0123456789abcdef", spanId: "0123456789abcdef" };
    const client = new BrowserConnectClient(walletProvider(wallet));
    await client.connect();

    // When
    const signed = await client.sign(
      "TransferToken",
      { ...multisigPayload, trace },
      SigningType.PERSONAL_SIGN
    );

    // Then
    expect(signed.trace).toEqual(trace);
    expect(recoveredAddress(signed.signature as string, signed)).toBe(wallet.address);
  });

  it("restores the trace context onto an appended multisig signature", async () => {
    // Given
    const first = new Wallet(firstKey);
    const second = new Wallet(secondKey);
    const trace = { traceId: "0123456789abcdef0123456789abcdef", spanId: "0123456789abcdef" };
    const types = generateEIP712Types("TransferToken", multisigPayload);
    const domain = { name: "GalaChainDev" };
    const firstSignature = await first.signTypedData(domain, types, multisigPayload);
    const signedOnce = {
      ...multisigPayload,
      types,
      domain,
      prefix: "first-prefix",
      signature: firstSignature,
      trace
    };
    const client = new BrowserConnectClient(walletProvider(second), { network: "STG" });
    await client.connect();

    // When
    const signed = await client.sign("TransferToken", signedOnce);

    // Then
    expect(signed.trace).toEqual(trace);
    expect(recoveredAddress(signed.multisig?.[0] as string, signed)).toBe(first.address);
  });

  it("rejects signing when the wallet's default signer differs from the connected account", async () => {
    // Given
    const connected = new Wallet(firstKey);
    const defaultSigner = new Wallet(secondKey);
    const client = new BrowserConnectClient(mismatchedSignerProvider(connected, defaultSigner), {
      channel: "asset-channel",
      chaincode: "basic-asset",
      contract: "GalaChainToken"
    });
    await client.connect();

    // When & Then
    await expect(client.sign("TransferToken", { quantity: "1", uniqueKey: "k" })).rejects.toThrow(
      "Wallet signer does not match the connected account"
    );
  });

  it("rejects message signing when the wallet's default signer differs from the connected account", async () => {
    // Given
    const connected = new Wallet(firstKey);
    const defaultSigner = new Wallet(secondKey);
    const client = new BrowserConnectClient(mismatchedSignerProvider(connected, defaultSigner));
    await client.connect();

    // When & Then
    await expect(client.signMessage("hello")).rejects.toThrow(
      "Wallet signer does not match the connected account"
    );
  });
});

describe("BrowserConnectClient account change during signing", () => {
  /** Wallet-backed provider that switches the client's account while its signing prompt is open. */
  function switchingProvider(wallet: Wallet, switchAccount: () => void) {
    const provider = walletProvider(wallet);
    const request = provider.request.bind(provider);
    provider.request = async (args: { method: string; params?: Array<unknown> }) => {
      if (args.method === "personal_sign" || args.method === "eth_signTypedData_v4") {
        const signature = await request(args);
        switchAccount();
        return signature;
      }
      return request(args);
    };
    return provider;
  }

  function switchingClient() {
    const otherAddress = new Wallet(secondKey).address;
    let client: BrowserConnectClient | undefined = undefined;
    const provider = switchingProvider(new Wallet(firstKey), () =>
      (client as unknown as { onAccountsChanged(accounts: string[]): void }).onAccountsChanged([otherAddress])
    );
    client = new BrowserConnectClient(provider, {
      channel: "asset-channel",
      chaincode: "basic-asset",
      contract: "GalaChainToken"
    });
    return client;
  }

  it.each([SigningType.SIGN_TYPED_DATA, SigningType.PERSONAL_SIGN])(
    "rejects a %s signature when the account changes before it completes",
    async (signingType) => {
      // Given
      const client = switchingClient();
      await client.connect();

      // When
      const signing = client.sign("TransferToken", { quantity: "1", uniqueKey: "k" }, signingType);

      // Then
      await expect(signing).rejects.toThrow("The connected account changed while the wallet was signing");
    }
  );

  it("rejects public key recovery when the account changes before signing completes", async () => {
    // Given
    const client = switchingClient();
    await client.connect();

    // When
    const recovering = client.getPublicKey();

    // Then
    await expect(recovering).rejects.toThrow("The connected account changed while the wallet was signing");
  });
});

describe("BrowserConnectClient signing errors", () => {
  it("preserves a wallet rejection's structured code instead of wrapping it in a generic Error", async () => {
    // Given
    const wallet = new Wallet(firstKey);
    const provider: Eip1193Provider & { on: jest.Mock; removeListener: jest.Mock } = {
      on: jest.fn(),
      removeListener: jest.fn(),
      async request({ method }: { method: string }) {
        switch (method) {
          case "eth_requestAccounts":
          case "eth_accounts":
            return [wallet.address];
          case "eth_chainId":
            return "0x1";
          case "eth_signTypedData_v4": {
            const rejection = new Error("User rejected the request");
            (rejection as Error & { code: number }).code = 4001;
            throw rejection;
          }
          default:
            throw new Error(`Method not mocked: ${method}`);
        }
      }
    };
    const client = new BrowserConnectClient(provider, {
      network: "STG",
      channel: "asset-channel",
      chaincode: "basic-asset",
      contract: "GalaChainToken"
    });
    await client.connect();

    // When
    const result = client.sign("TransferToken", { quantity: "1" });

    // Then: ethers normalizes the raw rejection into its own ACTION_REJECTED error,
    // but the original wallet code (4001) must survive inside it rather than being
    // discarded by a `new Error(message)` wrapper.
    await expect(result).rejects.toMatchObject({
      code: "ACTION_REJECTED",
      info: { error: { code: 4001 } }
    });
  });
});

/** A client whose eth_requestAccounts resolution is controlled directly by the test. */
function clientWithControlledConnect() {
  const client = new BrowserConnectClient({
    on: jest.fn(),
    removeListener: jest.fn(),
    request: jest.fn()
  } as unknown as Eip1193Provider);
  let resolveAccounts!: (accounts: string[]) => void;
  const pendingAccounts = new Promise<string[]>((resolve) => {
    resolveAccounts = resolve;
  });
  jest
    .spyOn(client["provider"] as { send: unknown } as { send: jest.Mock }, "send")
    .mockImplementation(async (method: string) => {
      if (method === "eth_requestAccounts") {
        return pendingAccounts;
      }
      throw new Error(`Method not mocked: ${method}`);
    });
  return { client, resolveAccounts: (accounts: string[]) => resolveAccounts(accounts) };
}

describe("BrowserConnectClient stale connect completions", () => {
  it("does not restore the address when a connect() resolves after disconnect()", async () => {
    // Given
    const { client, resolveAccounts } = clientWithControlledConnect();
    const connecting = client.connect();

    // When
    client.disconnect();
    resolveAccounts([new Wallet(firstKey).address]);
    await connecting;

    // Then
    expect(client.ethereumAddress).toBe("");
  });

  it("does not overwrite a newer accountsChanged event with an older connect() response", async () => {
    // Given
    const { client, resolveAccounts } = clientWithControlledConnect();
    const connecting = client.connect();
    const newerAddress = new Wallet(secondKey).address;

    // When
    (client as unknown as { onAccountsChanged(accounts: string[]): void }).onAccountsChanged([newerAddress]);
    resolveAccounts([new Wallet(firstKey).address]);
    await connecting;

    // Then
    expect(client.ethereumAddress).toBe(newerAddress);
  });
});

describe("BrowserConnectClient provider replacement", () => {
  it("clears the previous account when a replacement provider is installed", async () => {
    // Given
    const client = new BrowserConnectClient(walletProvider(new Wallet(firstKey)));
    await client.connect();
    expect(client.ethereumAddress).not.toBe("");

    // When
    (client as unknown as { useEip1193Provider(provider: Eip1193Provider): void }).useEip1193Provider(
      walletProvider(new Wallet(secondKey))
    );

    // Then
    expect(client.ethereumAddress).toBe("");
  });

  it("stops the previous provider's listener from publishing account updates after replacement", async () => {
    // Given
    const firstProvider = walletProvider(new Wallet(firstKey));
    const client = new BrowserConnectClient(firstProvider);
    await client.connect();

    // When
    (client as unknown as { useEip1193Provider(provider: Eip1193Provider): void }).useEip1193Provider(
      walletProvider(new Wallet(secondKey))
    );

    // Then
    expect(firstProvider.removeListener).toHaveBeenCalledWith("accountsChanged", expect.any(Function));
  });
});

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
  LockTokenDto,
  TokenInstanceKey,
  TransferTokenDto,
  asValidUserRef,
  createValidDTO,
  createValidSubmitDTO,
  signatures
} from "@gala-chain/api";
import BigNumber from "bignumber.js";
import { instanceToPlain, plainToInstance } from "class-transformer";
import { ethers } from "ethers";
import { EventEmitter } from "events";

import { createRandomHash, mockFetch } from "../test/test-utils";
import { GalaChainProvider } from "./GalaChainClient";
import {
  BrowserConnectClient,
  TrustWalletConnectClient,
  getTrustWalletInjectedProvider
} from "./customClients";
import { SigningType } from "./types";
import { generateEIP712Types } from "./utils";

// https://privatekeys.pw/key/1d3cc061492016bcd5e7ea2c31b1cf3dec584e07a38e21df7ef3049c6b224e70#addresses
const sampleAddr = "0x3bb75c2Da3B669E253C338101420CC8dEBf0a777";

class EthereumMock extends EventEmitter {
  isTrust?: boolean;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  send(method: string): Promise<any> {
    if (method === "eth_requestAccounts") {
      return Promise.resolve([sampleAddr]);
    } else if (method === "eth_accounts") {
      return Promise.resolve([sampleAddr]);
    } else if (method === "personal_sign") {
      return Promise.resolve("sampleSignature");
    } else {
      throw new Error(`Method not mocked: ${method}`);
    }
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  request(request: { method: string; params?: Array<unknown> | Record<string, unknown> }): Promise<any> {
    if (request.method === "eth_requestAccounts") {
      return Promise.resolve([sampleAddr]);
    } else if (request.method === "eth_accounts") {
      return Promise.resolve([sampleAddr]);
    } else if (request.method === "personal_sign") {
      return Promise.resolve("sampleSignature");
    } else if (request.method === "eth_signTypedData_v4") {
      return Promise.resolve("sampleSignature");
    } else {
      throw new Error(`Method not mocked: ${request.method}`);
    }
  }
}
window.ethereum = new EthereumMock();

describe("BrowserConnectClient", () => {
  it("test full flow (success)", async () => {
    const dto: TransferTokenDto = await createValidDTO(TransferTokenDto, {
      quantity: new BigNumber("1"),
      to: asValidUserRef("client|63580d94c574ad78b121c267"),
      tokenInstance: plainToInstance(TokenInstanceKey, {
        additionalKey: "none",
        category: "Unit",
        collection: "GALA",
        instance: new BigNumber("0"),
        type: "none"
      }),
      uniqueKey: "26d4122e-34c8-4639-baa6-4382b398e68e"
    });

    // call connect
    const client = new BrowserConnectClient(undefined, {
      channel: "asset-channel",
      chaincode: "basic-asset",
      contract: "GalaChainToken"
    });
    await client.connect();

    const mockResponse = {
      Data: [
        {
          additionalKey: "none",
          category: "Unit",
          collection: "GALA",
          owner: "string",
          quantity: "1",
          type: "none"
        }
      ],
      Status: 1
    };
    const mockHash = createRandomHash();
    mockFetch(mockResponse, { "x-transaction-id": mockHash });

    // send dto payload in send function
    const response = await client.submit({
      method: "TransferToken",
      payload: dto,
      sign: true,
      url: "https://example.com"
    });

    expect(response).toEqual({
      Hash: mockHash,
      Data: mockResponse.Data,
      Status: mockResponse.Status
    });
  });
  it("keeps the transaction id when decoding a successful response fails", async () => {
    // Given a successful response and a response class that cannot be constructed
    class UndecodableResponse {
      constructor() {
        throw new Error("cannot decode");
      }
    }
    const client = new BrowserConnectClient(undefined, {
      channel: "asset-channel",
      chaincode: "basic-asset",
      contract: "GalaChainToken"
    });
    const mockHash = createRandomHash();
    mockFetch({ Status: 1, Data: { value: 1 } }, { "x-transaction-id": mockHash });

    // When
    const submission = client.submit({
      method: "FetchSomething",
      payload: {},
      url: "https://example.com",
      responseConstructor: UndecodableResponse
    });

    // Then
    await expect(submission).rejects.toMatchObject({
      message: "Failed to decode a successful chain response",
      Hash: mockHash
    });
  });

  it("test full flow (server error)", async () => {
    const dto: TransferTokenDto = await createValidDTO(TransferTokenDto, {
      quantity: new BigNumber("1"),
      to: asValidUserRef("client|63580d94c574ad78b121c267"),
      tokenInstance: plainToInstance(TokenInstanceKey, {
        additionalKey: "none",
        category: "Unit",
        collection: "GALA",
        instance: new BigNumber("0"),
        type: "none"
      }),
      uniqueKey: "26d4122e-34c8-4639-baa6-4382b398e68e"
    });

    // call connect
    const client = new BrowserConnectClient(undefined, {
      channel: "asset-channel",
      chaincode: "basic-asset",
      contract: "GalaChainToken"
    });
    await client.connect();

    const mockResponse = {
      statusCode: 400,
      message: "Unexpected token } in JSON at position 117",
      error: "Bad Request"
    };
    mockFetch(mockResponse, {}, false);

    // send dto payload in send function
    await expect(
      client.submit({
        method: "TransferToken",
        payload: dto,
        sign: true,
        url: "https://example.com"
      })
    ).rejects.toMatchObject({
      Error: mockResponse.error,
      Message: mockResponse.message,
      ErrorCode: mockResponse.statusCode
    });
    await expect(
      client.submit({
        method: "TransferToken",
        payload: dto,
        sign: true,
        url: "https://example.com"
      })
    ).rejects.toBeInstanceOf(Error);
  });
  it("test full flow (chain error)", async () => {
    const dto: TransferTokenDto = await createValidDTO(TransferTokenDto, {
      quantity: new BigNumber("1"),
      to: asValidUserRef("client|63580d94c574ad78b121c267"),
      tokenInstance: plainToInstance(TokenInstanceKey, {
        additionalKey: "none",
        category: "none",
        collection: "none",
        instance: new BigNumber("0"),
        type: "none"
      }),
      uniqueKey: "26d4122e-34c8-4639-baa6-4382b398e68e"
    });

    // call connect
    const client = new BrowserConnectClient(undefined, {
      channel: "asset-channel",
      chaincode: "basic-asset",
      contract: "GalaChainToken"
    });
    await client.connect();

    const mockResponse = {
      message: "Token class not found: none$none$none$none",
      dto: {
        tokenClasses: [
          {
            additionalKey: "none",
            category: "none",
            collection: "none",
            type: "none"
          }
        ]
      },
      method: "TransferToken",
      transactionId: createRandomHash(),
      error: {
        Status: 0,
        Message: "Token class not found: none$none$none$none",
        ErrorPayload: {
          tokenClassKey: "none$none$none$none"
        },
        ErrorCode: 404,
        ErrorKey: "TOKEN_CLASS_NOT_FOUND"
      }
    };
    const mockHash = createRandomHash();
    mockFetch(mockResponse, { "x-transaction-id": mockHash });

    // send dto payload in send function
    await expect(
      client.submit({
        method: "TransferToken",
        payload: dto,
        sign: true,
        url: "https://example.com"
      })
    ).rejects.toMatchObject({
      Error: mockResponse.error.ErrorKey,
      Message: mockResponse.message,
      ErrorCode: mockResponse.error.ErrorCode,
      ErrorPayload: mockResponse.error.ErrorPayload,
      Hash: mockHash
    });
  });

  test("should log accounts changed", () => {
    const consoleSpy = jest.spyOn(console, "log");
    const accounts = [sampleAddr];

    window.ethereum?.on("accountsChanged", () => {
      console.log("Accounts changed:", accounts);
    });
    // Trigger the accountsChanged event
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window.ethereum as any).emit("accountsChanged", accounts);

    expect(consoleSpy).toHaveBeenCalledWith("Accounts changed:", accounts);
    consoleSpy.mockRestore();
  });

  it("should properly recover signature for personal_sign", async () => {
    const dto: LockTokenDto = await createValidSubmitDTO(LockTokenDto, {
      quantity: new BigNumber("1"),
      tokenInstance: plainToInstance(TokenInstanceKey, {
        collection: "GALA",
        category: "Unit",
        additionalKey: "none",
        instance: new BigNumber("0"),
        type: "none"
      })
    });
    const params = instanceToPlain(dto);

    const client = new BrowserConnectClient();
    await client.connect();
    const prefix = client.calculatePersonalSignPrefix(params);

    const privateKey = "0x311e3750b1b698e70a2b37fd08b68fdcb389f955faea163f6ffa5be65cd0c251";
    const expectedEthAddress = "e737c4D3072DA526f3566999e0434EAD423d06ec";

    const wallet = new ethers.Wallet(privateKey);

    // When (sign with wallet)
    // wallet.signMessage() automatically adds the Ethereum message prefix
    const payloadToSign = signatures.getPayloadToSign(params).toString();
    const signature = await wallet.signMessage(payloadToSign);

    // When (sign with @gala-chain/api)
    // We need to pass the object with a prefix that matches what ethers.js added.
    const gcSignature = signatures.getSignature({ prefix, ...params }, privateKey);

    // When recover public key with @gala-chain/api from prefixed payload
    const recoveredPublicKey = signatures.recoverPublicKey(gcSignature, { prefix, ...params });
    const recoveredAddress = signatures.getEthAddress(recoveredPublicKey);

    // Then
    expect("0x" + gcSignature).toBe(signature);
    expect("0x" + recoveredAddress).toBe(wallet.address);
    expect(recoveredAddress).toBe(expectedEthAddress);
  });

  it("should properly recover signature for typed signing", async () => {
    const dto: LockTokenDto = await createValidSubmitDTO(LockTokenDto, {
      quantity: new BigNumber("1"),
      tokenInstance: plainToInstance(TokenInstanceKey, {
        collection: "GALA",
        category: "Unit",
        additionalKey: "none",
        instance: new BigNumber("0"),
        type: "none"
      })
    });

    await dto.validateOrReject();

    const params = instanceToPlain(dto);

    const privateKey = "0x311e3750b1b698e70a2b37fd08b68fdcb389f955faea163f6ffa5be65cd0c251";

    const client = new BrowserConnectClient();
    await client.connect();

    const prefix = client.calculatePersonalSignPrefix(params);
    const prefixedPayload = { prefix, ...params };
    const wallet = new ethers.Wallet(privateKey);

    const types = generateEIP712Types("LockTokenRequest", prefixedPayload);

    const signature = await wallet.signTypedData({}, types, prefixedPayload);

    const publicKey = ethers.verifyTypedData({}, types, prefixedPayload, signature);
    expect(publicKey).toBe("0xe737c4D3072DA526f3566999e0434EAD423d06ec");
  });
  it("should properly recover signature for typed signing using signature utils", async () => {
    const dto: LockTokenDto = await createValidSubmitDTO(LockTokenDto, {
      quantity: new BigNumber("1"),
      tokenInstance: plainToInstance(TokenInstanceKey, {
        collection: "GALA",
        category: "Unit",
        additionalKey: "none",
        instance: new BigNumber("0"),
        type: "none"
      })
    });

    await dto.validateOrReject();

    const params = instanceToPlain(dto);

    const privateKey = "0x311e3750b1b698e70a2b37fd08b68fdcb389f955faea163f6ffa5be65cd0c251";

    const client = new BrowserConnectClient();
    await client.connect();

    const prefix = client.calculatePersonalSignPrefix(params);
    const prefixedPayload = { prefix, ...params };
    const wallet = new ethers.Wallet(privateKey);

    const types = generateEIP712Types("LockTokenRequest", params);

    const domain = {};

    const signature = await wallet.signTypedData(domain, types, prefixedPayload);

    const publicKey = signatures.recoverPublicKey(signature, { ...prefixedPayload, types, domain });
    const ethAddress = signatures.getEthAddress(publicKey);
    expect(ethAddress).toBe("e737c4D3072DA526f3566999e0434EAD423d06ec");
  });

  it("should only attach listeners once", async () => {
    const client = new BrowserConnectClient();
    const spy = jest.spyOn(client, "emit");
    // connect multiple times to ensure that the listener is only attached once.
    await client.connect();
    await client.connect();
    await client.connect();
    // Trigger the accountsChanged event
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window.ethereum as any).emit("accountsChanged", [sampleAddr]);
    // the client should emit two events (accountChanged and accountsChanged)
    // for each window.ethereum accountsChanged event
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("should disconnect and remove listeners", async () => {
    const client = new BrowserConnectClient();
    const spy = jest.spyOn(client, "emit");
    await client.connect();
    client.disconnect();
    // Trigger the accountsChanged event
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window.ethereum as any).emit("accountsChanged", [sampleAddr]);
    expect(spy).toHaveBeenCalledTimes(0);
  });

  it("should set address to empty string when disconnecting", async () => {
    const client = new BrowserConnectClient();
    await client.connect();
    client.disconnect();
    expect(client.ethereumAddress).toBe("");
  });

  it("should attach listeners when connecting after disconnecting", async () => {
    const client = new BrowserConnectClient();
    const spy = jest.spyOn(client, "emit");
    await client.connect();
    client.disconnect();
    await client.connect();
    // Trigger the accountsChanged event
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window.ethereum as any).emit("accountsChanged", [sampleAddr]);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("tracks account changes on the provider it was given", async () => {
    const active = new EthereumMock();
    const other = new EthereumMock();
    const previous = window.ethereum;
    window.ethereum = other;
    const client = new BrowserConnectClient(active);
    await client.connect();

    active.emit("accountsChanged", ["0x8ba1f109551bD432803012645Ac136ddd64DBA72"]);
    expect(client.ethereumAddress).toBe("0x8ba1f109551bD432803012645Ac136ddd64DBA72");

    other.emit("accountsChanged", [sampleAddr]);
    expect(client.ethereumAddress).toBe("0x8ba1f109551bD432803012645Ac136ddd64DBA72");

    client.disconnect();
    active.emit("accountsChanged", [sampleAddr]);
    expect(client.ethereumAddress).toBe("");
    window.ethereum = previous;
  });

  it("uses the configured signing type when sign is called without one", async () => {
    const client = new BrowserConnectClient(undefined, {
      signingType: SigningType.PERSONAL_SIGN,
      channel: "asset-channel",
      chaincode: "basic-asset",
      contract: "GalaChainToken"
    });
    await client.connect();
    const request = jest.spyOn(window.ethereum as EthereumMock, "request");

    const signed = await client.sign("TransferToken", {
      quantity: "1",
      domain: { name: "GalaChain" },
      types: { TransferToken: [{ name: "quantity", type: "string" }] }
    });

    expect(signed.signature).toBe("sampleSignature");
    expect("domain" in signed).toBe(false);
    expect("types" in signed).toBe(false);
    expect(request.mock.calls.map((call) => call[0].method)).toContain("personal_sign");
    expect(request.mock.calls.map((call) => call[0].method)).not.toContain("eth_signTypedData_v4");
  });

  it("appends a wallet signature to an existing multisig list", async () => {
    const client = new BrowserConnectClient();
    await client.connect();

    const types = {
      TransferToken: [
        { name: "quantity", type: "string" },
        { name: "uniqueKey", type: "string" },
        { name: "signerAddress", type: "string" },
        { name: "dtoOperation", type: "string" },
        { name: "dtoExpiresAt", type: "uint256" }
      ]
    };
    const signed = await client.sign("TransferToken", {
      quantity: "1",
      uniqueKey: "k",
      multisig: ["0xexisting"],
      signerAddress: "eth|63580d94c574ad78b121c267",
      dtoOperation: "asset_channel_assets_TransferToken",
      dtoExpiresAt: 4000000000000,
      types,
      domain: { name: "GalaChainDev" }
    });

    expect(signed.signature).toBeUndefined();
    expect(signed.multisig).toEqual(["0xexisting", "sampleSignature"]);
    expect((signed as { types?: unknown }).types).toEqual(types);
  });
});

describe("TrustConnectClient", () => {
  it("test full flow", async () => {
    window.ethereum = new EthereumMock();
    window.ethereum.isTrust = true;
    const dto: TransferTokenDto = await createValidDTO(TransferTokenDto, {
      quantity: new BigNumber("1"),
      to: asValidUserRef("client|63580d94c574ad78b121c267"),
      tokenInstance: plainToInstance(TokenInstanceKey, {
        additionalKey: "none",
        category: "Unit",
        collection: "GALA",
        instance: new BigNumber("0"),
        type: "none"
      }),
      uniqueKey: "26d4122e-34c8-4639-baa6-4382b398e68e"
    });

    // call connect
    const client = new TrustWalletConnectClient({
      channel: "asset-channel",
      chaincode: "basic-asset",
      contract: "GalaChainToken"
    });
    await client.connect();

    const mockResponse = {
      Data: [
        {
          additionalKey: "none",
          category: "Unit",
          collection: "GALA",
          owner: "string",
          quantity: "1",
          type: "none"
        }
      ],
      Status: 1
    };
    const mockHash = createRandomHash();
    mockFetch(mockResponse, { "x-transaction-id": mockHash });

    // send dto payload in send function
    const response = await client.submit({
      method: "TransferToken",
      payload: dto,
      sign: true,
      url: "https://example.com"
    });

    expect(response).toEqual({
      Hash: mockHash,
      Data: mockResponse.Data,
      Status: mockResponse.Status
    });
  });

  it("waits for a Trust Wallet that initializes after the call starts", async () => {
    const previous = window.ethereum;
    delete (window as { ethereum?: EthereumMock }).ethereum;

    const pending = getTrustWalletInjectedProvider({ timeout: 1000 });
    const wallet = new EthereumMock();
    wallet.isTrust = true;
    window.ethereum = wallet;
    window.dispatchEvent(new Event("trustwallet#initialized"));

    await expect(pending).resolves.toBeDefined();
    window.ethereum = previous;
  });

  it("constructs before wallet injection without throwing", () => {
    // Given
    const previous = window.ethereum;
    delete (window as { ethereum?: EthereumMock }).ethereum;

    // When & Then
    expect(
      () =>
        new TrustWalletConnectClient({
          channel: "asset-channel",
          chaincode: "basic-asset",
          contract: "GalaChainToken"
        })
    ).not.toThrow();

    window.ethereum = previous;
  });

  it("resolves the global Trust Wallet object when window.ethereum is absent", async () => {
    // Given
    const previous = window.ethereum;
    delete (window as { ethereum?: EthereumMock }).ethereum;
    const globalTrust = new EthereumMock();
    globalTrust.isTrust = true;
    (window as unknown as { trustwallet?: EthereumMock }).trustwallet = globalTrust;

    // When
    const provider = await getTrustWalletInjectedProvider({ timeout: 100 });

    // Then
    expect(provider).toBeDefined();

    delete (window as unknown as { trustwallet?: EthereumMock }).trustwallet;
    window.ethereum = previous;
  });

  it("resolves the global Trust Wallet object when a providers array holds no Trust Wallet", async () => {
    // Given
    const previous = window.ethereum;
    const other = new EthereumMock();
    (other as unknown as { providers?: unknown[] }).providers = [];
    window.ethereum = other;
    const globalTrust = new EthereumMock();
    globalTrust.isTrust = true;
    (window as unknown as { trustwallet?: EthereumMock }).trustwallet = globalTrust;

    // When
    const provider = await getTrustWalletInjectedProvider({ timeout: 100 });

    // Then
    expect(provider).toBeDefined();

    delete (window as unknown as { trustwallet?: EthereumMock }).trustwallet;
    window.ethereum = previous;
  });

  it("leaves a clearly disconnected state when a reconnect finds no Trust Wallet", async () => {
    // Given
    const previous = window.ethereum;
    const wallet = new EthereumMock();
    wallet.isTrust = true;
    window.ethereum = wallet;
    const client = new TrustWalletConnectClient({
      channel: "asset-channel",
      chaincode: "basic-asset",
      contract: "GalaChainToken"
    });
    await client.connect();
    expect(client.ethereumAddress).not.toBe("");

    // When
    delete (window as { ethereum?: EthereumMock }).ethereum;
    jest.useFakeTimers();
    const reconnecting = client.connect();
    const assertion = expect(reconnecting).rejects.toThrow("Ethereum provider not found");
    await jest.advanceTimersByTimeAsync(3000);
    jest.useRealTimers();
    await assertion;

    // Then
    expect(client.ethereumAddress).toBe("");
    wallet.emit("accountsChanged", [sampleAddr]);
    expect(client.ethereumAddress).toBe("");

    window.ethereum = previous;
  });
});

describe("submit response envelope", () => {
  it("rejects a body without a numeric status", async () => {
    mockFetch({});
    const client = new BrowserConnectClient();

    await expect(
      client.submit({ method: "Ping", payload: {}, sign: false, url: "https://example.com" })
    ).rejects.toThrow("Chain response is missing a status");
  });

  it("rejects a body whose status is not a number", async () => {
    mockFetch({ Status: "1", Data: { ok: true } });
    const client = new BrowserConnectClient();

    await expect(
      client.submit({ method: "Ping", payload: {}, sign: false, url: "https://example.com" })
    ).rejects.toThrow("Chain response is missing a status");
  });

  it("keeps the transaction id when the status is missing", async () => {
    const mockHash = createRandomHash();
    mockFetch({}, { "x-transaction-id": mockHash });
    const client = new BrowserConnectClient();

    await expect(
      client.submit({ method: "Ping", payload: {}, sign: false, url: "https://example.com" })
    ).rejects.toMatchObject({ Hash: mockHash });
  });

  it("keeps the transaction id when the body is not valid JSON", async () => {
    const mockHash = createRandomHash();
    global.fetch = jest.fn(() =>
      Promise.resolve({
        ok: true,
        text: () => Promise.resolve("not json"),
        headers: {
          get: (key: string) => (key === "x-transaction-id" ? mockHash : null)
        }
      })
    ) as jest.Mock;
    const client = new BrowserConnectClient();

    await expect(
      client.submit({ method: "Ping", payload: {}, sign: false, url: "https://example.com" })
    ).rejects.toMatchObject({ message: "Invalid JSON response", Hash: mockHash });
  });
});

describe("validated submission", () => {
  class RecordingProvider extends GalaChainProvider {
    signCount = 0;
    signedPayload: unknown;

    async sign<T extends object>(_method: string, dto: T) {
      this.signCount += 1;
      this.signedPayload = dto;
      return { ...dto, signature: "signed-locally" };
    }
  }

  const transfer = {
    quantity: new BigNumber("1"),
    to: asValidUserRef("client|63580d94c574ad78b121c267"),
    tokenInstance: {
      additionalKey: "none",
      category: "Unit",
      collection: "GALA",
      instance: new BigNumber("0"),
      type: "none"
    },
    uniqueKey: "26d4122e-34c8-4639-baa6-4382b398e68e"
  };

  function mockOk() {
    mockFetch({ Data: {}, Status: 1 }, { "x-transaction-id": "abc" });
  }

  function sentBody(): { quantity: string; signature?: string; tokenInstance: { instance: string } } {
    return JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body);
  }

  it("signs and sends the validated request", async () => {
    const provider = new RecordingProvider();
    mockOk();

    await provider.submit({
      url: "https://example.com",
      method: "TransferToken",
      payload: transfer,
      sign: true,
      requestConstructor: TransferTokenDto
    });

    expect(provider.signedPayload).toMatchObject({
      quantity: "1",
      tokenInstance: { instance: "0" }
    });
    expect(sentBody().quantity).toBe("1");
    expect(sentBody().tokenInstance.instance).toBe("0");
    expect(sentBody().signature).toBe("signed-locally");
  });

  it("signs when signature is missing, undefined, or null", async () => {
    for (const signature of [undefined, null]) {
      const provider = new RecordingProvider();
      mockOk();
      await provider.submit({
        url: "https://example.com",
        method: "TransferToken",
        payload: { ...transfer, signature },
        sign: true,
        requestConstructor: TransferTokenDto
      });
      expect(provider.signCount).toBe(1);
    }
  });

  it("signs an empty signature when the payload is not validated first", async () => {
    const provider = new RecordingProvider();
    mockOk();
    await provider.submit({
      url: "https://example.com",
      method: "TransferToken",
      payload: { quantity: "1", signature: "" },
      sign: true
    });
    expect(provider.signCount).toBe(1);
  });

  it("keeps an existing signature string", async () => {
    const provider = new RecordingProvider();
    mockOk();

    await provider.submit({
      url: "https://example.com",
      method: "TransferToken",
      payload: { ...transfer, signature: "0xalready" },
      sign: true,
      requestConstructor: TransferTokenDto
    });

    expect(provider.signCount).toBe(0);
    expect(sentBody().signature).toBe("0xalready");
    expect(sentBody().quantity).toBe("1");
  });

  it("keeps a completed multisig list without re-signing", async () => {
    const provider = new RecordingProvider();
    mockOk();

    await provider.submit({
      url: "https://example.com",
      method: "TransferToken",
      payload: { quantity: "1", multisig: ["0xaaa", "0xbbb"] },
      sign: true
    });

    expect(provider.signCount).toBe(0);
    const body = JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body);
    expect(body.multisig).toEqual(["0xaaa", "0xbbb"]);
    expect(body.signature).toBeUndefined();
  });

  it("signs a payload that carries only a public key proof", async () => {
    // Given
    const provider = new RecordingProvider();
    mockOk();

    // When
    await provider.submit({
      url: "https://example.com",
      method: "UpdatePublicKey",
      payload: { quantity: "1", publicKeySignature: "0xproof" },
      sign: true
    });

    // Then
    expect(provider.signCount).toBe(1);
    const body = JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body);
    expect(body.publicKeySignature).toBe("0xproof");
  });
});

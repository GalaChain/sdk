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
import { Gateway } from "fabric-network";

import { GalaChainResponseType } from "../wire";
import { HFClient } from "./HFClient";
import { HFClientBuilder, loadGatewayContract } from "./HFClientBuilder";

const contractConfig = { channel: "product", chaincode: "assets", contract: "GalaChainToken" };

describe("Fabric client startup", () => {
  const builder = { orgMsp: "Org1MSP" } as HFClientBuilder;

  it("retries a failed gateway initialization and lets disconnect clear it", async () => {
    const gateway = { disconnect: jest.fn() };
    const connected = { contract: { name: "assets" }, gateway, network: {} };
    const createContractPromise = jest
      .fn()
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce(connected);

    const client = new HFClient(builder, "admin", contractConfig, createContractPromise);

    await expect(client.contract).rejects.toThrow("network down");
    await expect(client.disconnect()).resolves.toBeUndefined();
    await expect(client.contract).resolves.toEqual(connected.contract);
    expect(createContractPromise).toHaveBeenCalledTimes(2);
  });

  it("disconnects the gateway when contract setup fails", async () => {
    const gateway = {
      disconnect: jest.fn(),
      getNetwork: jest.fn().mockRejectedValue(new Error("missing channel"))
    };

    await expect(loadGatewayContract(gateway as unknown as Gateway, contractConfig)).rejects.toThrow(
      "missing channel"
    );
    expect(gateway.disconnect).toHaveBeenCalledTimes(1);
  });
});

describe("Fabric client request options", () => {
  const builder = { orgMsp: "Org1MSP" } as HFClientBuilder;

  const successBuffer = Buffer.from(JSON.stringify({ Status: GalaChainResponseType.Success, Data: "ok" }));

  const makeClient = (
    submit: jest.Mock,
    createTransaction = jest.fn(() => ({ submit, evaluate: submit }))
  ) => {
    const gateway = { disconnect: jest.fn() };
    const contract = { createTransaction };
    const createContractPromise = jest.fn().mockResolvedValue({ contract, gateway, network: {} });
    const client = new HFClient(builder, "admin", contractConfig, createContractPromise);
    return { client, createTransaction, submit };
  };

  it("rejects a submit whose signal is already aborted before dispatch", async () => {
    // Given
    const submit = jest.fn().mockResolvedValue(successBuffer);
    const { client, createTransaction } = makeClient(submit);
    const controller = new AbortController();
    controller.abort();

    // When & Then
    await expect(
      client.submitTransaction("TransferToken", undefined, undefined, { signal: controller.signal })
    ).rejects.toThrow();
    expect(createTransaction).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
  });

  it("rejects an evaluate whose signal is already aborted before dispatch", async () => {
    // Given
    const evaluate = jest.fn().mockResolvedValue(successBuffer);
    const { client, createTransaction } = makeClient(evaluate);
    const controller = new AbortController();
    controller.abort();

    // When & Then
    await expect(
      client.evaluateTransaction("FetchBalances", undefined, undefined, {
        signal: controller.signal
      })
    ).rejects.toThrow();
    expect(createTransaction).not.toHaveBeenCalled();
  });

  it("rejects a submit that exceeds the requested timeout", async () => {
    // Given
    const submit = jest.fn(() => new Promise<Buffer>(() => undefined));
    const { client } = makeClient(submit as jest.Mock);

    // When & Then
    await expect(
      client.submitTransaction("TransferToken", undefined, undefined, { timeoutMs: 10 })
    ).rejects.toThrow("Request timed out after 10 ms");
  });

  it("rejects a pending submit when the signal fires during the wait", async () => {
    // Given
    const submit = jest.fn(() => new Promise<Buffer>(() => undefined));
    const { client } = makeClient(submit as jest.Mock);
    const controller = new AbortController();

    // When
    const pending = client.submitTransaction("TransferToken", undefined, undefined, {
      signal: controller.signal
    });
    controller.abort();

    // Then
    await expect(pending).rejects.toThrow();
  });

  it("does not submit after the caller aborts while the contract is still connecting", async () => {
    // Given a contract that becomes ready only after the caller aborts
    const submit = jest.fn().mockResolvedValue(successBuffer);
    const createTransaction = jest.fn(() => ({ submit, evaluate: submit }));
    let connect: (value: unknown) => void = () => undefined;
    const connecting = new Promise((resolve) => (connect = resolve));
    const createContractPromise = jest.fn().mockReturnValue(connecting);
    const client = new HFClient(builder, "admin", contractConfig, createContractPromise);
    const controller = new AbortController();

    // When
    const pending = client.submitTransaction("TransferToken", undefined, undefined, {
      signal: controller.signal
    });
    controller.abort();
    await expect(pending).rejects.toThrow();
    connect({ contract: { createTransaction }, gateway: { disconnect: jest.fn() }, network: {} });
    await new Promise((resolve) => setImmediate(resolve));

    // Then
    expect(createTransaction).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
  });

  it("does not submit after a same-turn abort on a connected client", async () => {
    // Given
    const submit = jest.fn().mockResolvedValue(successBuffer);
    const { client, createTransaction } = makeClient(submit);
    await client.contract;
    const controller = new AbortController();

    // When
    const pending = client.submitTransaction("TransferToken", undefined, undefined, {
      signal: controller.signal
    });
    controller.abort();
    await expect(pending).rejects.toThrow();
    await new Promise((resolve) => setImmediate(resolve));

    // Then
    expect(createTransaction).not.toHaveBeenCalled();
  });

  it("treats a zero timeout as no timeout", async () => {
    // Given a submit that completes after a short delay
    const submit = jest.fn(
      () => new Promise<Buffer>((resolve) => setTimeout(() => resolve(successBuffer), 20))
    );
    const { client } = makeClient(submit as jest.Mock);

    // When
    const result = client.submitTransaction("TransferToken", undefined, undefined, { timeoutMs: 0 });

    // Then
    await expect(result).resolves.toEqual({ Status: GalaChainResponseType.Success, Data: "ok" });
  });

  it("rejects an invalid timeout before connecting", async () => {
    // Given
    const submit = jest.fn().mockResolvedValue(successBuffer);
    const { client, createTransaction } = makeClient(submit);

    // When & Then
    await expect(
      client.submitTransaction("TransferToken", undefined, undefined, { timeoutMs: -1 })
    ).rejects.toThrow("Invalid timeoutMs");
    expect(createTransaction).not.toHaveBeenCalled();
  });

  it("resolves a transaction that completes within the requested timeout", async () => {
    // Given
    const submit = jest.fn().mockResolvedValue(successBuffer);
    const { client } = makeClient(submit);

    // When
    const result = await client.submitTransaction("TransferToken", undefined, undefined, { timeoutMs: 1000 });

    // Then
    expect(result).toEqual({ Status: GalaChainResponseType.Success, Data: "ok" });
    expect(submit).toHaveBeenCalledTimes(1);
  });
});

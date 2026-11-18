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
import { WalletUtils } from "./WalletUtils";

function jsonResponse(status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => "2" },
    text: async () => JSON.stringify({ Status: 1, Data: {} })
  } as unknown as Response;
}

describe("wallet registration", () => {
  const fetchMock = jest.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("rejects when registration does not succeed", async () => {
    fetchMock.mockResolvedValue(jsonResponse(500));
    const created = {
      galachainAddress: "eth|abc",
      privateKey: "0x01",
      publicKey: "0x02",
      ethAddress: "0x3bb75c2Da3B669E253C338101420CC8dEBf0a777",
      mnemonic: null
    };
    jest.spyOn(WalletUtils, "createRandom").mockReturnValue(created);

    await expect(WalletUtils.createAndRegisterRandomWallet("https://example.test/register")).rejects.toThrow(
      "Unexpected response status: 500"
    );
  });

  it("rejects a remote http registration URI by default", async () => {
    // Given
    fetchMock.mockResolvedValue(jsonResponse(200));

    // When & Then
    await expect(WalletUtils.registerWallet("http://gateway:8080/register", "0x02")).rejects.toThrow(
      "Request URL must use https"
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("allows a remote http registration URI when allowInsecureHttp is set", async () => {
    // Given
    fetchMock.mockResolvedValue(jsonResponse(200));

    // When
    const result = await WalletUtils.registerWallet("http://gateway:8080/register", "0x02", {
      allowInsecureHttp: true
    });

    // Then
    expect(result).toBe("Wallet registered successfully");
    expect(fetchMock).toHaveBeenCalled();
  });

  it("returns the wallet after a successful registration", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200));
    const created = {
      galachainAddress: "eth|abc",
      privateKey: "0x01",
      publicKey: "0x02",
      ethAddress: "0x3bb75c2Da3B669E253C338101420CC8dEBf0a777",
      mnemonic: null
    };
    jest.spyOn(WalletUtils, "createRandom").mockReturnValue(created);

    await expect(WalletUtils.createAndRegisterRandomWallet("https://example.test/register")).resolves.toBe(
      created
    );
  });
});

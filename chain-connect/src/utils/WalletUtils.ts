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
import { ethers } from "ethers";

import { fetchWithTimeout } from "../fetchWithTimeout";
import { ethereumToGalaChainAddress } from "./CommonUtils";

/**
 * Utility class for wallet creation and registration operations.
 */
export class WalletUtils {
  /**
   * Creates a new random wallet with all necessary credentials.
   * @returns Object containing wallet addresses, keys, and mnemonic
   */
  static createRandom() {
    const wallet = ethers.Wallet.createRandom();
    return {
      galachainAddress: ethereumToGalaChainAddress(wallet.address),
      privateKey: wallet.privateKey,
      publicKey: wallet.publicKey,
      ethAddress: wallet.address,
      mnemonic: wallet.mnemonic
    };
  }

  /**
   * Registers a new wallet.
   *
   * @param {string} uri - The URI to register the wallet.
   * @param {string} walletPublicKey - The public key of the wallet to be registered.
   * @param {object} [options] - Registration options.
   * @param {boolean} [options.allowInsecureHttp] - Accept a remote http URI, not just https and loopback http. Off by default; set only for internal networks that terminate TLS elsewhere.
   *
   * Usage:
   *
   * - For Stage: `https://dex-api-platform-dex-stage-gala.gala.com/v1/CreateHeadlessWallet`
   * - For Prod: `https://api-galaswap.gala.com/v1/CreateHeadlessWallet`
   *
   * @returns {Promise<string>} - A promise that resolves to a success message after registration succeeds.
   */
  static async registerWallet(
    uri: string,
    walletPublicKey: string,
    options: { allowInsecureHttp?: boolean } = {}
  ): Promise<string> {
    const { response } = await fetchWithTimeout(
      uri,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ publicKey: walletPublicKey })
      },
      { allowInsecureHttp: options.allowInsecureHttp }
    );
    if (!response.ok) {
      throw new Error(`Unexpected response status: ${response.status}`);
    }
    return "Wallet registered successfully";
  }

  /**
   * Creates a new random wallet and registers it with the provided service.
   *
   * @param {string} uri - The URI to register the wallet.
   * @param {object} [options] - Registration options.
   * @param {boolean} [options.allowInsecureHttp] - Accept a remote http URI, not just https and loopback http. Off by default; set only for internal networks that terminate TLS elsewhere.
   *
   * Usage:
   *
   * - For Stage: `https://stage-galaswap.gala.com/v1/CreateHeadlessWallet`
   * - For Prod: `https://api-galaswap.gala.com/v1/CreateHeadlessWallet`
   *
   * @returns {Promise<object>} Promise resolving to the created wallet credentials
   */
  static async createAndRegisterRandomWallet(uri: string, options: { allowInsecureHttp?: boolean } = {}) {
    const wallet = WalletUtils.createRandom();
    await WalletUtils.registerWallet(uri, wallet.publicKey, options);
    return wallet;
  }
}

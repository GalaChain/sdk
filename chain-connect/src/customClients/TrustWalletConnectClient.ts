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
import { BrowserProvider } from "ethers";

import { GalaChainProviderOptions } from "../GalaChainClient";
import { ExtendedEip1193Provider } from "../helpers";
import { BrowserConnectClient } from "./BrowserConnectClient";

declare global {
  interface Window {
    ethereum?: ExtendedEip1193Provider;
  }
}

export async function getTrustWalletInjectedProvider({ timeout } = { timeout: 3000 }) {
  const injected = await resolveTrustWalletProvider({ timeout });
  return injected ? new BrowserProvider(injected) : undefined;
}

async function resolveTrustWalletProvider({ timeout } = { timeout: 3000 }) {
  const injected = getTrustWalletFromWindow();
  if (injected) {
    return injected;
  }
  return listenForTrustWalletInitialized({ timeout });
}

async function listenForTrustWalletInitialized(
  { timeout } = { timeout: 3000 }
): Promise<ExtendedEip1193Provider | null> {
  return new Promise((resolve) => {
    const handleInitialization = () => {
      resolve(getTrustWalletFromWindow());
    };

    window.addEventListener("trustwallet#initialized", handleInitialization, {
      once: true
    });

    setTimeout(() => {
      window.removeEventListener("trustwallet#initialized", handleInitialization, false);
      resolve(null);
    }, timeout);
  });
}

function getTrustWalletFromWindow() {
  const isTrustWallet = (ethereum: ExtendedEip1193Provider | undefined) => {
    // Identify if Trust Wallet injected provider is present.
    const trustWallet = !!ethereum?.isTrust;

    return trustWallet;
  };

  if (typeof window === "undefined") {
    return null;
  }

  // Trust Wallet was injected into window.ethereum.
  if (isTrustWallet(window.ethereum)) {
    return window.ethereum;
  }

  // Trust Wallet provider might be replaced by another
  // injected provider, check the providers array.
  // ethereum.providers array is a non-standard way to
  // preserve multiple injected providers. Eventually, EIP-5749
  // will become a living standard and we will have to update this.
  const fromProviders = window.ethereum?.providers?.find(isTrustWallet);
  if (fromProviders) {
    return fromProviders;
  }

  // Trust Wallet injected provider is available in the global scope.
  // There are cases where injected providers can replace window.ethereum
  // without updating the ethereum.providers array, and cases where
  // window.ethereum is absent entirely. Fall back to TW's global object
  // so the connector still recognizes the provider when TW is installed.
  return window["trustwallet"] ?? null;
}

export class TrustWalletConnectClient extends BrowserConnectClient {
  constructor(options?: GalaChainProviderOptions) {
    super(undefined, options, true);
    this.address = "";
  }

  public async connect() {
    const generation = ++this.connectionGeneration;
    const injected = await resolveTrustWalletProvider();
    if (generation !== this.connectionGeneration) {
      // A newer connect(), a disconnect(), or an authoritative account change
      // superseded this attempt; do not install a stale provider or account.
      return this.galaChainAddress;
    }
    if (injected) {
      this.useEip1193Provider(injected);
    } else {
      this.clearActiveProvider();
    }
    return super.connect(generation);
  }
}

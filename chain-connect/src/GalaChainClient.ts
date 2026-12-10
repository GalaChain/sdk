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
  ChainCallDTO,
  ClassConstructor,
  GalaChainResponseType,
  createValidDTO,
  serialize,
  signatures
} from "@gala-chain/api";
import { instanceToPlain, plainToInstance } from "class-transformer";
import { BrowserProvider } from "ethers";

import { eip712DomainName } from "./eip712DomainName";
import { FetchWithTimeoutError, fetchWithTimeout } from "./fetchWithTimeout";
import {
  EventEmitter,
  Listener,
  MetaMaskEvents,
  recoverPublicKeyFromPersonalSign,
  rethrowSigningError
} from "./helpers";
import { GalaChainResponseError, GalaChainResponseSuccess, SigningType } from "./types";
import { ConstructorArgs } from "./types/utils";
import { ethereumToGalaChainAddress, galaChainToEthereumAddress } from "./utils";

/**
 * Type utility that extracts the element type constructor from array types,
 * or returns the constructor for non-array types.
 */
type NonArrayClassConstructor<T> = T extends Array<unknown>
  ? ClassConstructor<T[number]>
  : ClassConstructor<T>;

/**
 * Configuration options for GalaChain providers.
 */
export interface GalaChainProviderOptions {
  /** The type of signing to use for transactions */
  signingType?: SigningType;
  /** Milliseconds to wait for a gateway response, including its body. Defaults to 30 seconds. 0 means no timeout; any negative or non-finite value is rejected. */
  timeoutMs?: number;
  /** Largest gateway response body accepted, in bytes. Defaults to 10 MB. Must be a positive, finite number; any other value is rejected and there is no unlimited mode. */
  maxResponseBytes?: number;
  /** Accept remote http gateway URLs, not just https and loopback http. Off by default; set only for internal networks that terminate TLS elsewhere. */
  allowInsecureHttp?: boolean;
  /**
   * EIP-712 domain name. Overrides network when set. chainId is left to the wallet.
   */
  domainName?: string;
  /**
   * Deployment selector used when domainName is omitted: MNT uses GalaChain, STG uses
   * GalaChainStage, and DEV or no value uses GalaChainDev. Mainnet apps must set MNT.
   */
  network?: "MNT" | "STG" | "DEV";
  /** Channel used to name dtoOperation when a payload is signed. */
  channel?: string;
  /** Chaincode used to name dtoOperation when a payload is signed. */
  chaincode?: string;
  /** Contract used to name dtoOperation when a payload is signed. An API contract overrides this. */
  contract?: string;
}

/**
 * Abstract base class for GalaChain providers that handle communication with GalaChain networks.
 * Provides common functionality for signing transactions and submitting requests.
 */
export abstract class GalaChainProvider {
  /**
   * Creates a new GalaChain provider instance.
   * @param options - Configuration options for the provider
   */
  constructor(protected options?: GalaChainProviderOptions) {}

  /** EIP-712 domain. The name selects the deployment. chainId is not set here. */
  public eip712Domain(): { name: string } {
    return { name: eip712DomainName(this.options) };
  }

  /**
   * Adds the deployment's signing domain to a payload signed with personal_sign, so the
   * signature is valid only on that deployment. Mainnet accepts payloads without it, so
   * mainnet payloads stay unchanged, as does a payload that already names a domain.
   */
  protected withSigningDomainName<T extends object>(body: T): T {
    const name = this.signingDomainName();
    if ((body as { domainName?: unknown }).domainName !== undefined || name === undefined) {
      return body;
    }
    return { ...body, domainName: name };
  }

  /**
   * domainName a payload names when it is not signed as EIP-712 typed data: the deployment's
   * signing domain, or undefined on mainnet, which accepts payloads without it.
   */
  public signingDomainName(): string | undefined {
    const name = this.eip712Domain().name;
    return name === "GalaChain" ? undefined : name;
  }

  /**
   * GalaChain address of the connected account, when the provider tracks one.
   * Unsigned query wrappers use it to fill identity fields that otherwise
   * default to the chaincode caller. Returns undefined when no account is known.
   */
  public get callingUser(): string | undefined {
    return undefined;
  }

  /** Channel, chaincode, and contract used to name a signed operation. */
  public operationParts(contractOverride?: string): {
    channel?: string;
    chaincode?: string;
    contract?: string;
  } {
    const override = contractOverride?.trim();
    return {
      channel: this.options?.channel,
      chaincode: this.options?.chaincode,
      contract: override ? override : this.options?.contract
    };
  }

  private requestHeaders(headers: Record<string, string>): Record<string, string> {
    return { "Content-Type": "application/json", ...headers };
  }

  /**
   * Signs a payload using the provider's signing mechanism.
   * @param method - The method name being called
   * @param dto - The data transfer object to sign
   * @param signingType - Optional signing type override
   * @returns The signed payload with signature and optional prefix
   */
  abstract sign<T extends object>(
    method: string,
    dto: T,
    signingType?: SigningType
  ): Promise<T & { signature?: string; multisig?: string[]; prefix?: string }>;
  /**
   * Submits a request to the GalaChain network.
   * @param params - The submission parameters
   * @param params.url - The base URL for the request
   * @param params.method - The method name to call
   * @param params.payload - The request payload
   * @param params.sign - Whether to sign the request
   * @param params.headers - Additional HTTP headers
   * @param params.requestConstructor - Constructor for request validation
   * @param params.responseConstructor - Constructor for response transformation
   * @param params.signingType - Type of signing to use
   * @param params.signal - Optional signal that cancels the request
   * @returns Promise resolving to a successful response
   * @throws {GalaChainResponseError} When the request fails
   */
  async submit<T, U extends object>({
    url,
    method,
    payload,
    sign,
    headers = {},
    requestConstructor,
    responseConstructor,
    signingType = this.options?.signingType ?? SigningType.SIGN_TYPED_DATA,
    signal
  }: {
    url: string;
    method: string;
    payload: ConstructorArgs<U>;
    sign?: boolean;
    headers?: Record<string, string>;
    requestConstructor?: ClassConstructor<ChainCallDTO>;
    responseConstructor?: NonArrayClassConstructor<T>;
    signingType?: SigningType;
    signal?: AbortSignal;
  }): Promise<GalaChainResponseSuccess<T>> {
    // Throws error if class validation fails. Signing and transport use the
    // validated instance so constructor transforms are not discarded.
    const validated = requestConstructor ? await createValidDTO(requestConstructor, payload) : payload;

    let newPayload = instanceToPlain(validated);

    if (sign === true && !hasMainSignature(validated)) {
      try {
        newPayload = await this.sign(method, newPayload, signingType);
      } catch (error: unknown) {
        rethrowSigningError(error);
      }
    }

    const fullUrl = `${url}/${method}`;
    let response: Response;
    let body: string;
    try {
      ({ response, body } = await fetchWithTimeout(
        fullUrl,
        {
          method: "POST",
          body: serialize(newPayload),
          headers: this.requestHeaders(headers)
        },
        {
          timeoutMs: this.options?.timeoutMs,
          maxResponseBytes: this.options?.maxResponseBytes,
          allowInsecureHttp: this.options?.allowInsecureHttp,
          signal
        }
      ));
    } catch (error: unknown) {
      if (error instanceof FetchWithTimeoutError && error.response) {
        const failureHash = error.response.headers.get("x-transaction-id") ?? undefined;
        throw Object.assign(new Error(error.message), { Hash: failureHash });
      }
      throw error;
    }

    const hash = response.headers.get("x-transaction-id") ?? undefined;

    // Check if the content-length is not zero and try to parse JSON
    if (response.headers.get("content-length") !== "0") {
      let data: any;
      try {
        data = JSON.parse(body);
      } catch (error) {
        throw Object.assign(new Error("Invalid JSON response"), { Hash: hash });
      }
      if (!response.ok || data?.error || data?.Status === GalaChainResponseType.Error) {
        throw new GalaChainResponseError<T>(data, hash, response.status);
      } else if (data?.Status !== GalaChainResponseType.Success) {
        throw Object.assign(new Error("Chain response is missing a status"), { Hash: hash });
      } else {
        let transformedDataResponse: T;
        try {
          transformedDataResponse = responseConstructor
            ? plainToInstance(responseConstructor, data.Data)
            : data.Data;
        } catch (error: unknown) {
          // The chain accepted the request; keep its transaction id so the caller can reconcile it.
          throw Object.assign(new Error("Failed to decode a successful chain response"), {
            cause: error,
            Hash: hash
          });
        }
        return new GalaChainResponseSuccess<T>({ ...data, Data: transformedDataResponse }, hash);
      }
    }
    throw Object.assign(new Error(`Unable to get data. Received response: ${JSON.stringify(response)}`), {
      Hash: hash
    });
  }
}

/**
 * Abstract custom client that extends GalaChain provider with additional client-specific functionality.
 * Provides methods for public key management and address handling.
 */
export abstract class CustomClient extends GalaChainProvider {
  /**
   * Creates a new custom client instance.
   * @param options - Configuration options for the provider
   */
  constructor(options?: GalaChainProviderOptions) {
    super(options);
  }

  /**
   * Retrieves the public key and recovered address for the client.
   * @returns Promise resolving to public key and recovered address
   */
  abstract getPublicKey(): Promise<{ publicKey: string; recoveredAddress: string }>;

  /** The Ethereum address associated with this client */
  abstract ethereumAddress: string;

  /** The GalaChain address associated with this client */
  abstract galaChainAddress: string;

  /** GalaChain address of the connected account, or undefined when none is set. */
  public get callingUser(): string | undefined {
    return this.galaChainAddress || undefined;
  }

  /**
   * Calculates the personal sign prefix for a given payload.
   * This is used for Ethereum personal_sign compatibility.
   * @param payload - The payload to calculate prefix for
   * @returns The calculated prefix string
   */
  public calculatePersonalSignPrefix(payload: object): string {
    return signatures.ethereumPersonalSignPrefix(signatures.personalSignMessage(payload));
  }
}

/**
 * Abstract web signer that provides browser-based signing capabilities.
 * Handles connection to web wallets and manages Ethereum addresses.
 */
export abstract class WebSigner extends CustomClient {
  protected address: string;
  protected provider: BrowserProvider | undefined;

  /**
   * Creates a new web signer instance.
   * @param options - Configuration options for the provider
   */
  constructor(options?: GalaChainProviderOptions) {
    super(options);
  }

  /**
   * Connects to the web wallet and returns the connected address.
   * @returns Promise resolving to the connected Ethereum address
   */
  abstract connect(): Promise<string>;

  /**
   * Sets the Ethereum address, converting from GalaChain format if needed.
   * @param val - The address to set
   */
  set ethereumAddress(val: string) {
    this.address = galaChainToEthereumAddress(val);
  }

  /**
   * Gets the current Ethereum address.
   * @returns The Ethereum address
   */
  get ethereumAddress(): string {
    return this.address;
  }

  /**
   * Gets the GalaChain address derived from the Ethereum address.
   * @returns The GalaChain address
   */
  get galaChainAddress() {
    return ethereumToGalaChainAddress(this.address);
  }

  private eventEmitter = new EventEmitter<MetaMaskEvents>();

  /**
   * Adds an event listener for MetaMask events.
   * @param event - The event type to listen for
   * @param listener - The callback function to execute
   * @returns This instance for method chaining
   */
  public on(event: keyof MetaMaskEvents, listener: Listener<string | string[] | null>): this {
    this.eventEmitter.on(event, listener);
    return this;
  }

  /**
   * Removes an event listener for MetaMask events.
   * @param event - The event type to stop listening for
   * @param listener - The callback function to remove
   * @returns This instance for method chaining
   */
  public off(event: keyof MetaMaskEvents, listener: Listener<string | string[] | null>): this {
    this.eventEmitter.off(event, listener);
    return this;
  }

  /**
   * Emits a MetaMask event to all registered listeners.
   * @param event - The event type to emit
   * @param data - The data to pass to listeners
   * @returns True if the event had listeners, false otherwise
   */
  public emit(event: keyof MetaMaskEvents, data: string[] | string | null): boolean {
    return this.eventEmitter.emit(event, data);
  }

  /**
   * Retrieves the public key by signing a message and recovering it from the signature.
   * @returns Promise resolving to the public key and recovered address
   */
  async getPublicKey() {
    return recoverPublicKeyFromPersonalSign((message) => this.signMessage(message));
  }

  /**
   * Confirms the wallet's signer is the account this client reports as connected. A
   * provider's default signer (index 0) is not guaranteed to be that account, so an
   * explicit check keeps a signature from being attributed to the wrong address.
   * @throws {Error} If the signer's address does not match the connected account
   */
  protected async requireConnectedSigner(signer: { getAddress(): Promise<string> }): Promise<void> {
    const signerAddress = await signer.getAddress();
    if (signerAddress.toLowerCase() !== this.address.toLowerCase()) {
      throw new Error("Wallet signer does not match the connected account");
    }
  }

  /**
   * Identifies the connected account when a signing request starts. Subclasses that track
   * account changes in more detail (for example a connection generation) extend it.
   */
  protected signingSession(): string {
    return this.address;
  }

  /**
   * Confirms the connected account did not change while the wallet was signing, so a
   * signature made by the earlier account is not returned while the client already
   * reports another one.
   * @throws {Error} If the connected account changed after `session` was taken
   */
  protected requireSameSigningSession(session: string): void {
    if (this.signingSession() !== session) {
      throw new Error(
        "The connected account changed while the wallet was signing. Sign again with the current account."
      );
    }
  }

  /**
   * Signs a message using the connected wallet.
   * @param message - The message to sign
   * @returns Promise resolving to the signature
   * @throws {Error} If no provider is found, no account is connected, or the account changed
   *   while signing
   */
  public async signMessage(message: string) {
    if (!this.provider) {
      throw new Error("Ethereum provider not found");
    }
    if (!this.address) {
      throw new Error("No account connected");
    }
    const session = this.signingSession();
    try {
      const signer = await this.provider.getSigner();
      await this.requireConnectedSigner(signer);
      const signature = await signer.signMessage(message);
      this.requireSameSigningSession(session);
      return signature;
    } catch (error: unknown) {
      rethrowSigningError(error);
    }
  }
}

/**
 * True when the payload already carries the caller's signature or a multisig set, so signing
 * again before submit would replace or duplicate it. A public key proof alone (from
 * withPublicKeySignedBy) is not the caller's signature: RegisterUser and UpdatePublicKey carry
 * one and still need to be signed.
 */
function hasMainSignature(value: unknown): boolean {
  if (value === null || typeof value !== "object") {
    return false;
  }
  const record = value as { signature?: unknown; multisig?: unknown };
  if (typeof record.signature === "string" && record.signature.length > 0) {
    return true;
  }
  return Array.isArray(record.multisig) && record.multisig.length > 0;
}

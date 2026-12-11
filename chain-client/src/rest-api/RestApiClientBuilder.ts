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
import { createHash } from "crypto";

import {
  ChainClient,
  ChainClientBuilder,
  ChainClientRequestOptions,
  ClassType,
  ContractConfig,
  Inferred,
  Serializable,
  validateTimeoutMs
} from "../generic";
import { GalaChainResponse } from "../wire";
import {
  RestApiAdminCredentials,
  RestApiStatus,
  SetContractApiParams,
  describeRestApiUrl,
  globalRestApiConfig,
  normalizeRestApiUrl,
  requireSecureRestApiUrl
} from "./GlobalRestApiConfig";
import { RestApiClient } from "./RestApiClient";
import { RestApiConfig } from "./loadRestApiConfig";

const REST_API_INIT_WAIT_MS = 10_000;

export class RestApiClientBuilder extends ChainClientBuilder {
  public readonly credentials: Readonly<RestApiAdminCredentials>;
  public readonly restApiConfig: Readonly<RestApiConfig>;

  // Computed once from frozen copies, so that later changes to the caller's credential or
  // config objects cannot make discovery publish under a scope other than the one clients use.
  private readonly scope: string;

  constructor(
    public readonly restApiUrl: string,
    public readonly orgMsp: string,
    credentials: RestApiAdminCredentials,
    restApiConfig: RestApiConfig
  ) {
    super();
    requireSecureRestApiUrl(restApiUrl);
    this.credentials = Object.freeze({ ...credentials });
    this.restApiConfig = deepFreeze(structuredClone(restApiConfig));
    this.scope = builderScopeKey(this.restApiUrl, this.orgMsp, this.credentials, this.restApiConfig);
  }

  private ensureInitializedRestApi(): Promise<void> {
    const scope = this.scope;
    const initialization = globalRestApiConfig.initialize(this.restApiUrl, scope, (signal) =>
      this.loadContractApis(signal)
    );
    return waitForInitialization(initialization, this.restApiUrl, scope, REST_API_INIT_WAIT_MS).then(
      async () => {
        if (globalRestApiConfig.getStatus(this.restApiUrl) === RestApiStatus.INITIALIZED) {
          await this.publishBuilderApis();
        }
      }
    );
  }

  private async loadContractApis(signal: AbortSignal): Promise<void> {
    await this.publishBuilderApis(signal);
  }

  private async publishBuilderApis(signal?: AbortSignal): Promise<void> {
    const scope = this.scope;
    await globalRestApiConfig.publishBuilderScopeApis(this.restApiUrl, scope, () =>
      this.getContractApisFromGCRestApi(signal)
    );
  }

  private async getContractApisFromGCRestApi(signal?: AbortSignal): Promise<SetContractApiParams[]> {
    return await RestApiClient.getContractApis(this.credentials, this.restApiUrl, this.restApiConfig, {
      signal
    });
  }

  public async refreshContractApis(): Promise<void> {
    const scope = this.scope;
    await globalRestApiConfig.refreshBuilderScopeApis(this.restApiUrl, scope, () =>
      this.getContractApisFromGCRestApi()
    );
  }

  public forContract(config: ContractConfig): ChainClient {
    const scope = this.scope;
    return new AsyncProxyClient(
      this,
      () => this.ensureInitializedRestApi(),
      this.credentials.adminKey,
      config,
      this.orgMsp,
      scope
    );
  }
}

class AsyncProxyClient extends ChainClient {
  private clientPromise?: Promise<ChainClient>;

  constructor(
    private readonly restApiBuilder: RestApiClientBuilder,
    private readonly ensureReady: () => Promise<void>,
    adminKey: string,
    contractConfig: ContractConfig,
    orgMsp: string,
    private readonly scope: string
  ) {
    super(Promise.resolve(restApiBuilder), adminKey, contractConfig, orgMsp);
    // Start initialization eagerly; a failed attempt is retried on the next call.
    void this.getClient();
  }

  private getClient(): Promise<ChainClient> {
    if (this.clientPromise === undefined) {
      const pending = this.ensureReady().then(() =>
        this.createClient(this.restApiBuilder, this.contractConfig)
      );
      // Drop a failed attempt so a later call can retry; concurrent calls share this one.
      pending.catch(() => {
        if (this.clientPromise === pending) {
          this.clientPromise = undefined;
        }
      });
      this.clientPromise = pending;
    }
    return this.clientPromise;
  }

  private createClient(builder: RestApiClientBuilder, contractConfig: ContractConfig): ChainClient {
    return new RestApiClient(
      Promise.resolve(builder),
      builder.restApiUrl,
      contractConfig,
      this.orgMsp,
      this.scope
    );
  }

  public async disconnect(): Promise<void> {
    const client = await this.getClient();
    await client.disconnect();
  }

  public async evaluateTransaction<T>(
    method: string,
    dtoOrResp?: Serializable | ClassType<Inferred<T>>,
    resp?: ClassType<Inferred<T>>,
    options?: ChainClientRequestOptions
  ): Promise<GalaChainResponse<T>> {
    const { client, options: remaining } = await awaitClientWithDeadline(this.getClient(), options);
    return await client.evaluateTransaction(method, dtoOrResp, resp, remaining);
  }

  public async submitTransaction<T>(
    method: string,
    dtoOrResp?: Serializable | ClassType<Inferred<T>>,
    resp?: ClassType<Inferred<T>>,
    options?: ChainClientRequestOptions
  ): Promise<GalaChainResponse<T>> {
    const { client, options: remaining } = await awaitClientWithDeadline(this.getClient(), options);
    return await client.submitTransaction(method, dtoOrResp, resp, remaining);
  }
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const nested of Object.values(value)) {
      deepFreeze(nested);
    }
  }
  return value;
}

export function builderScopeKey(
  apiUrl: string,
  orgMsp: string,
  credentials: RestApiAdminCredentials,
  restApiConfig: RestApiConfig
): string {
  // The scope separates builders with different credentials, so it is derived from the admin
  // key and secret. It is hashed so that the credentials never appear in a cache key, an
  // error message or a log line that includes the scope.
  const tuple = JSON.stringify([
    normalizeRestApiUrl(apiUrl),
    orgMsp,
    credentials.adminKey,
    credentials.adminSecret,
    restApiConfig
  ]);
  return createHash("sha256").update(tuple).digest("hex");
}

function abortError(signal: AbortSignal): Error {
  const reason = signal.reason;
  if (reason instanceof Error) {
    return reason;
  }
  const error = new Error(typeof reason === "string" ? reason : "The operation was aborted");
  error.name = "AbortError";
  return error;
}

// Bounds the caller's wait on the shared client readiness promise by the caller's own
// timeout and abort signal, without cancelling that shared readiness for other callers
// still waiting on it. The timeout budget already spent waiting on readiness is deducted
// before the remaining options are forwarded to the transport call.
async function awaitClientWithDeadline(
  clientPromise: Promise<ChainClient>,
  options?: ChainClientRequestOptions
): Promise<{ client: ChainClient; options?: ChainClientRequestOptions }> {
  const signal = options?.signal;
  // 0 means no timeout: no readiness timer, and 0 is forwarded to the transport as is.
  const timeoutMs = validateTimeoutMs(options?.timeoutMs) || undefined;

  if (signal?.aborted) {
    throw abortError(signal);
  }

  if (timeoutMs === undefined && signal === undefined) {
    return { client: await clientPromise, options };
  }

  const start = Date.now();

  const client = await new Promise<ChainClient>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const finish = (settle: () => void) => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      if (signal !== undefined) {
        signal.removeEventListener("abort", onAbort);
      }
      settle();
    };

    function onAbort() {
      finish(() => reject(abortError(signal as AbortSignal)));
    }

    if (timeoutMs !== undefined) {
      timer = setTimeout(
        () => finish(() => reject(new Error(`Request timed out after ${timeoutMs} ms`))),
        timeoutMs
      );
    }
    if (signal !== undefined) {
      signal.addEventListener("abort", onAbort);
    }

    clientPromise.then(
      (result) => finish(() => resolve(result)),
      (error: unknown) => finish(() => reject(error))
    );
  });

  if (timeoutMs === undefined) {
    return { client, options };
  }

  const remainingMs = timeoutMs - (Date.now() - start);
  if (remainingMs <= 0) {
    throw new Error(`Request timed out after ${timeoutMs} ms`);
  }

  return { client, options: { ...options, timeoutMs: remainingMs } };
}

function waitForInitialization(
  initialization: Promise<void>,
  apiUrl: string,
  scope: string,
  waitMs: number
): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      globalRestApiConfig.abortInitialization(apiUrl, scope);
      reject(
        new Error(`Rest API at ${describeRestApiUrl(apiUrl)} did not finish initializing within ${waitMs} ms`)
      );
    }, waitMs);

    initialization.then(
      () => {
        clearTimeout(timer);
        resolve();
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

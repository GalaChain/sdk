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
  ChainClient,
  ChainClientBuilder,
  ChainClientRequestOptions,
  ClassType,
  ContractConfig,
  Inferred,
  Serializable
} from "../generic";
import { GalaChainResponse } from "../wire";
import {
  RestApiAdminCredentials,
  RestApiStatus,
  SetContractApiParams,
  globalRestApiConfig,
  normalizeRestApiUrl,
  requireSecureRestApiUrl
} from "./GlobalRestApiConfig";
import { RestApiClient } from "./RestApiClient";
import { RestApiConfig } from "./loadRestApiConfig";

const REST_API_INIT_WAIT_MS = 10_000;

export class RestApiClientBuilder extends ChainClientBuilder {
  constructor(
    public readonly restApiUrl: string,
    public readonly orgMsp: string,
    public readonly credentials: RestApiAdminCredentials,
    public readonly restApiConfig: RestApiConfig
  ) {
    super();
    requireSecureRestApiUrl(restApiUrl);
  }

  private ensureInitializedRestApi(): Promise<void> {
    const initialization = globalRestApiConfig.initialize(this.restApiUrl, (signal) =>
      this.loadContractApis(signal)
    );
    return waitForInitialization(initialization, this.restApiUrl, REST_API_INIT_WAIT_MS).then(async () => {
      if (globalRestApiConfig.getStatus(this.restApiUrl) === RestApiStatus.INITIALIZED) {
        await this.publishBuilderApis();
      }
    });
  }

  private async loadContractApis(signal: AbortSignal): Promise<void> {
    await this.publishBuilderApis(signal);
  }

  private async publishBuilderApis(signal?: AbortSignal): Promise<void> {
    const scope = builderScopeKey(this.restApiUrl, this.orgMsp, this.credentials, this.restApiConfig);
    if (globalRestApiConfig.hasPublishedBuilderScope(scope)) {
      return;
    }

    const apis = await this.getContractApisFromGCRestApi(signal);

    for (const api of apis) {
      globalRestApiConfig.setContractApi(this.restApiUrl, api, scope);
    }

    globalRestApiConfig.markBuilderScopePublished(scope);
  }

  private async getContractApisFromGCRestApi(signal?: AbortSignal): Promise<SetContractApiParams[]> {
    return await RestApiClient.getContractApis(this.credentials, this.restApiUrl, this.restApiConfig, {
      signal
    });
  }

  public forContract(config: ContractConfig): ChainClient {
    const scope = builderScopeKey(this.restApiUrl, this.orgMsp, this.credentials, this.restApiConfig);
    const readyBuilder = this.ensureInitializedRestApi().then(() => this);
    return new AsyncProxyClient(readyBuilder, this.credentials.adminKey, config, this.orgMsp, scope);
  }
}

class AsyncProxyClient extends ChainClient {
  private clientPromise: Promise<ChainClient>;

  constructor(
    private readonly readyBuilder: Promise<RestApiClientBuilder>,
    adminKey: string,
    contractConfig: ContractConfig,
    orgMsp: string,
    private readonly scope: string
  ) {
    super(readyBuilder, adminKey, contractConfig, orgMsp);
    this.clientPromise = readyBuilder.then((b) => this.createClient(b, contractConfig));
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
    const client = await this.clientPromise;
    await client.disconnect();
  }

  public async evaluateTransaction<T>(
    method: string,
    dtoOrResp?: Serializable | ClassType<Inferred<T>>,
    resp?: ClassType<Inferred<T>>,
    options?: ChainClientRequestOptions
  ): Promise<GalaChainResponse<T>> {
    const client = await this.clientPromise;
    return await client.evaluateTransaction(method, dtoOrResp, resp, options);
  }

  public async submitTransaction<T>(
    method: string,
    dtoOrResp?: Serializable | ClassType<Inferred<T>>,
    resp?: ClassType<Inferred<T>>,
    options?: ChainClientRequestOptions
  ): Promise<GalaChainResponse<T>> {
    const client = await this.clientPromise;
    return await client.submitTransaction(method, dtoOrResp, resp, options);
  }
}

function builderScopeKey(
  apiUrl: string,
  orgMsp: string,
  credentials: RestApiAdminCredentials,
  restApiConfig: RestApiConfig
): string {
  return JSON.stringify([
    normalizeRestApiUrl(apiUrl),
    orgMsp,
    credentials.adminKey,
    credentials.adminSecret,
    restApiConfig
  ]);
}

function waitForInitialization(initialization: Promise<void>, apiUrl: string, waitMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      globalRestApiConfig.abortInitialization(apiUrl);
      reject(new Error(`Failed to initialize Rest API at ${apiUrl} after 50 retries`));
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

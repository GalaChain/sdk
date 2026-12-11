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
import axios from "axios";

import {
  ChainClient,
  ChainClientBuilder,
  ChainClientRequestOptions,
  ClassType,
  ContractConfig,
  Inferred,
  Serializable,
  isClassType
} from "../generic";
import { GalaChainResponse, serialize } from "../wire";
import { ContractAPI } from "./GlobalRestApiConfig";
import {
  RestApiAdminCredentials,
  SetContractApiParams,
  globalRestApiConfig,
  requireSecureRestApiUrl,
  validateContractApi
} from "./GlobalRestApiConfig";
import { catchAxiosError } from "./catchAxiosError";
import { RestApiConfig } from "./loadRestApiConfig";
import { awaitWithinDeadline, withRequestTimeout } from "./requestTimeout";

interface OwnedContractApi {
  contractPath: string;
  api: ContractAPI;
}

async function getPath(
  restApiUrl: string,
  cfg: ContractConfig,
  method: string,
  isWrite: boolean,
  ownedApi?: OwnedContractApi
): Promise<string> {
  const { api, contractPath } = ownedApi ?? globalRestApiConfig.getContractApi(restApiUrl, cfg);

  const methodApi = api.methods.find((m) => m.methodName === method);

  if (!methodApi) {
    throw new Error(`Cannot find method API for method ${method} and contract ${contractPath}`);
  }

  if (isWrite && !methodApi.isWrite) {
    throw new Error(`Method ${method} is read-only`);
  }

  if (!isWrite && methodApi.isWrite) {
    throw new Error(`Method ${method} is not read-only`);
  }

  const type = isWrite ? "invoke" : "query";

  return `${restApiUrl}/${type}/${cfg.channel}/${cfg.chaincode}`;
}

// A chain error at the top level stays an error even if the body also carries a nested
// Fablo response; otherwise the nested response is the chaincode result.
function unwrapFabloBody(data: unknown): Record<string, unknown> | undefined {
  if (data === null || typeof data !== "object") {
    return undefined;
  }
  const record = data as Record<string, unknown>;
  if (record.Status === 0) {
    return record;
  }
  const nested = record.response;
  return nested !== null && typeof nested === "object" ? (nested as Record<string, unknown>) : record;
}

export class FabloRestClient extends ChainClient {
  private readonly restApiUrl: Promise<string>;
  private readonly apiUrl: string;
  private ownedContractApi?: Promise<OwnedContractApi>;

  constructor(
    builder: Promise<ChainClientBuilder>,
    restApiUrl: string,
    contractConfig: ContractConfig,
    private readonly credentials: RestApiAdminCredentials,
    private readonly token: Promise<string>,
    orgMsp: string,
    userId = credentials.adminKey,
    private readonly discoverContractApi?: (options?: ChainClientRequestOptions) => Promise<OwnedContractApi>
  ) {
    super(builder, userId, contractConfig, orgMsp);
    requireSecureRestApiUrl(restApiUrl);
    this.apiUrl = restApiUrl;
    this.restApiUrl = builder.then(() => restApiUrl);
    // Observe the derived promise and the token so a failure is not reported as an
    // unhandled rejection before anything awaits it; callers awaiting them still
    // receive the error.
    void this.restApiUrl.catch(() => undefined);
    void token.catch(() => undefined);
  }

  public async isReady(): Promise<true> {
    await this.builder;
    await this.token;
    return true;
  }

  async disconnect(): Promise<void> {
    // ensure all promises end, then do nothing
    await this.isReady();
  }

  async submitTransaction<T>(
    method: string,
    dtoOrResp?: Serializable | ClassType<Inferred<T>>,
    resp?: ClassType<Inferred<T>>,
    options?: ChainClientRequestOptions
  ): Promise<GalaChainResponse<T>> {
    return this.post(method, true, dtoOrResp, resp, options);
  }

  async evaluateTransaction<T>(
    method: string,
    dtoOrResp?: Serializable | ClassType<Inferred<T>>,
    resp?: ClassType<Inferred<T>>,
    options?: ChainClientRequestOptions
  ): Promise<GalaChainResponse<T>> {
    return this.post(method, false, dtoOrResp, resp, options);
  }

  private async post<T>(
    methodName: string,
    isWrite: boolean,
    dtoOrResp?: Serializable | ClassType<Inferred<T>>,
    resp?: ClassType<Inferred<T>>,
    options?: ChainClientRequestOptions
  ): Promise<GalaChainResponse<T>> {
    const [dto, responseType] = isClassType(dtoOrResp) ? [undefined, dtoOrResp] : [dtoOrResp, resp];
    const args = dto ? [serialize(dto)] : [];
    const payload = { method: `${this.contractConfig.contract}:${methodName}`, args };

    // The caller's deadline covers waiting for the builder and token as well as the request.
    const { config, release } = withRequestTimeout({}, options);
    let response;
    try {
      const restApiUrl = await awaitWithinDeadline(this.restApiUrl, config.signal);
      const token = await awaitWithinDeadline(this.token, config.signal);
      const ownedApi = await this.getOwnedContractApi(config.signal);
      const path = await getPath(restApiUrl, this.contractConfig, methodName, isWrite, ownedApi);
      const headers = { Authorization: `Bearer ${token}` };
      response = await axios.post(path, payload, { ...config, headers }).catch((e) => catchAxiosError(e));
    } finally {
      release();
    }

    return GalaChainResponse.deserialize<T>(responseType, unwrapFabloBody(response?.data) ?? {});
  }

  // Metadata discovered for this client alone, when it was created by FabloRestClientBuilder.
  // Concurrent calls share one discovery; a failed discovery is retried on the next call.
  private async getOwnedContractApi(signal: AbortSignal): Promise<OwnedContractApi | undefined> {
    if (this.discoverContractApi === undefined) {
      return undefined;
    }
    if (this.ownedContractApi === undefined) {
      const pending = this.discoverContractApi();
      pending.catch(() => {
        if (this.ownedContractApi === pending) {
          this.ownedContractApi = undefined;
        }
      });
      this.ownedContractApi = pending;
    }
    return await awaitWithinDeadline(this.ownedContractApi, signal);
  }

  public static async getContractApis(
    token: string,
    restApiUrl: string,
    restApiConfig: RestApiConfig,
    options?: ChainClientRequestOptions
  ): Promise<SetContractApiParams[]> {
    requireSecureRestApiUrl(restApiUrl);
    const headers = {
      Authorization: `Bearer ${token}`
    };

    const contractApis: SetContractApiParams[] = [];

    for (const channel of restApiConfig.channels) {
      for (const contract of channel.contracts) {
        const contractPath = `${channel.channelName}/${contract.chaincodeName}`;
        const getApiPath = `${restApiUrl}/query/${contractPath}`;
        const payload = { method: `${contract.contractName}:GetContractAPI`, args: [] };

        const { config, release } = withRequestTimeout({ headers }, options);
        let apiResponse;
        try {
          apiResponse = await axios.post(getApiPath, payload, config).catch((e) => catchAxiosError(e));
        } finally {
          release();
        }

        const apiBody = unwrapFabloBody(apiResponse?.data) as GalaChainResponse<ContractAPI> | undefined;
        if (apiBody === undefined || !GalaChainResponse.isSuccess<ContractAPI>(apiBody)) {
          throw new Error(`Failed to get ${payload.method} for ${contractPath}: ${JSON.stringify(apiBody)}`);
        }

        contractApis.push({
          channelName: channel.channelName,
          chaincodeName: contract.chaincodeName,
          contractName: contract.contractName,
          contractPath: contractPath,
          api: validateContractApi(apiBody.Data, contractPath)
        });
      }
    }

    return contractApis;
  }
}

/**
 * Creates clients for a Fablo REST endpoint. Each client waits for the bearer token, then
 * discovers the metadata of its own contract before its first request, and keeps that metadata
 * to itself instead of sharing it through the process-wide registry.
 */
export class FabloRestClientBuilder extends ChainClientBuilder {
  public readonly credentials: Readonly<RestApiAdminCredentials>;

  constructor(
    public readonly restApiUrl: string,
    public readonly orgMsp: string,
    credentials: RestApiAdminCredentials,
    private readonly token: Promise<string>
  ) {
    super();
    requireSecureRestApiUrl(restApiUrl);
    this.credentials = Object.freeze({ ...credentials });
    void token.catch(() => undefined);
  }

  public forContract(config: ContractConfig): FabloRestClient {
    const contract = Object.freeze({ ...config });
    const discover = async (options?: ChainClientRequestOptions): Promise<OwnedContractApi> => {
      const token = await this.token;
      const restApiConfig = {
        channels: [
          {
            channelName: contract.channel,
            pathFragment: contract.channel,
            contracts: [
              {
                chaincodeName: contract.chaincode,
                contractName: contract.contract,
                pathFragment: contract.contract
              }
            ]
          }
        ]
      };
      const [discovered] = await FabloRestClient.getContractApis(
        token,
        this.restApiUrl,
        restApiConfig,
        options
      );
      return { contractPath: discovered.contractPath, api: discovered.api };
    };

    return new FabloRestClient(
      Promise.resolve(this),
      this.restApiUrl,
      contract,
      this.credentials,
      this.token,
      this.orgMsp,
      this.credentials.adminKey,
      discover
    );
  }
}

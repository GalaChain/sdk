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
import { RequestDeadline, awaitWithinDeadline, withRequestTimeout } from "./requestTimeout";

async function getPath(
  restApiUrl: string,
  cfg: ContractConfig,
  method: string,
  isWrite: boolean,
  scope: string
): Promise<string> {
  const { api, contractPath } = globalRestApiConfig.getContractApi(restApiUrl, cfg, scope);

  const methodApi = api.methods.find((m) => m.methodName === method);

  if (!methodApi) {
    throw new Error(`Cannot find method API for method ${method} and contract ${contractPath}`);
  }

  if (isWrite && !methodApi.isWrite) {
    throw new Error(`Method ${method} from contract ${contractPath} is read-only`);
  }

  if (!isWrite && methodApi.isWrite) {
    throw new Error(`Method ${method} from contract ${contractPath} is not read-only`);
  }

  return `${restApiUrl}/${contractPath}/${methodApi.apiMethodName ?? methodApi.methodName}`;
}

export class RestApiClient extends ChainClient {
  private readonly restApiUrl: Promise<string>;

  constructor(
    builder: Promise<ChainClientBuilder>,
    restApiUrl: string,
    contractConfig: ContractConfig,
    orgMsp: string,
    private readonly scope = ""
  ) {
    super(builder, "default-user", contractConfig, orgMsp);
    requireSecureRestApiUrl(restApiUrl);
    this.restApiUrl = builder.then(() => restApiUrl);
    // Observe the derived promise so a failed builder is not reported as an
    // unhandled rejection; callers awaiting it still receive the error.
    void this.restApiUrl.catch(() => undefined);
  }

  public async isReady(): Promise<true> {
    await this.builder;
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
    // The caller's deadline covers waiting for the builder as well as the request itself.
    const deadline = withRequestTimeout(undefined, options);
    try {
      const restApiUrl = await awaitWithinDeadline(this.restApiUrl, deadline.config.signal);
      const path = await getPath(restApiUrl, this.contractConfig, method, true, this.scope);
      return await this.postWithin(path, dtoOrResp, resp, deadline.config);
    } finally {
      deadline.release();
    }
  }

  async evaluateTransaction<T>(
    method: string,
    dtoOrResp?: Serializable | ClassType<Inferred<T>>,
    resp?: ClassType<Inferred<T>>,
    options?: ChainClientRequestOptions
  ): Promise<GalaChainResponse<T>> {
    // The caller's deadline covers waiting for the builder as well as the request itself.
    const deadline = withRequestTimeout(undefined, options);
    try {
      const restApiUrl = await awaitWithinDeadline(this.restApiUrl, deadline.config.signal);
      const path = await getPath(restApiUrl, this.contractConfig, method, false, this.scope);
      return await this.postWithin(path, dtoOrResp, resp, deadline.config);
    } finally {
      deadline.release();
    }
  }

  public async post<T>(
    path: string,
    dtoOrResp?: Serializable | ClassType<Inferred<T>>,
    resp?: ClassType<Inferred<T>>,
    options?: ChainClientRequestOptions
  ): Promise<GalaChainResponse<T>> {
    const { config, release } = withRequestTimeout(undefined, options);
    try {
      return await this.postWithin(path, dtoOrResp, resp, config);
    } finally {
      release();
    }
  }

  private async postWithin<T>(
    path: string,
    dtoOrResp: Serializable | ClassType<Inferred<T>> | undefined,
    resp: ClassType<Inferred<T>> | undefined,
    config: RequestDeadline<object>["config"]
  ): Promise<GalaChainResponse<T>> {
    const [dto, responseType] = isClassType(dtoOrResp) ? [undefined, dtoOrResp] : [dtoOrResp, resp];
    const serialized = JSON.parse(dto ? serialize(dto) : "{}");

    const response = await axios
      .post<Record<string, unknown>>(path, serialized, config)
      .catch((e) => catchAxiosError(e));

    return GalaChainResponse.deserialize<T>(responseType, response.data ?? {});
  }

  public static async getContractApis(
    credentials: RestApiAdminCredentials,
    restApiUrl: string,
    restApiConfig: RestApiConfig,
    options?: ChainClientRequestOptions
  ): Promise<SetContractApiParams[]> {
    requireSecureRestApiUrl(restApiUrl);
    const contractApis: SetContractApiParams[] = [];

    for (const channel of restApiConfig.channels) {
      for (const contract of channel.contracts) {
        const contractPath = `${channel.pathFragment}/${contract.pathFragment}`;
        const getApiPath = `${restApiUrl}/${contractPath}/GetContractAPI`;
        const { config, release } = withRequestTimeout(undefined, options);
        let apiResponse;
        try {
          apiResponse = await axios.post(getApiPath, undefined, config);
        } finally {
          release();
        }

        if (!GalaChainResponse.isSuccess<ContractAPI>(apiResponse.data)) {
          throw new Error(
            `Failed to load ContractAPI for ${contractPath}: ${JSON.stringify(apiResponse.data)}`
          );
        }

        contractApis.push({
          channelName: channel.channelName,
          chaincodeName: contract.chaincodeName,
          contractName: contract.contractName,
          contractPath: contractPath,
          api: validateContractApi(apiResponse.data.Data, contractPath)
        });
      }
    }

    return contractApis;
  }
}

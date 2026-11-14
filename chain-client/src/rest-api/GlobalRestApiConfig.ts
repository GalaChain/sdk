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
import { ContractConfig } from "../generic";

export interface ContractAPI {
  methods: Array<{ methodName: string; isWrite: boolean; apiMethodName?: string }>;
}

// A route is built by joining path segments with "/", so each segment must not contain
// characters that could introduce extra segments, dot-segments, or query/fragment text.
export const SAFE_PATH_SEGMENT = /^[A-Za-z0-9_-]+$/;

export function isSafeRoutePathSegment(value: string): boolean {
  return SAFE_PATH_SEGMENT.test(value);
}

export function validateContractApi(data: unknown, contractPath: string): ContractAPI {
  const reject = (reason: string): never => {
    throw new Error(`Invalid ContractAPI for ${contractPath}: ${reason}`);
  };

  if (typeof data !== "object" || data === null || !Array.isArray((data as { methods?: unknown }).methods)) {
    return reject("methods must be an array");
  }

  const seenNames = new Set<string>();

  for (const method of (data as { methods: unknown[] }).methods) {
    if (
      typeof method !== "object" ||
      method === null ||
      typeof (method as { methodName?: unknown }).methodName !== "string" ||
      (method as { methodName: string }).methodName.length === 0 ||
      typeof (method as { isWrite?: unknown }).isWrite !== "boolean" ||
      ((method as { apiMethodName?: unknown }).apiMethodName !== undefined &&
        typeof (method as { apiMethodName?: unknown }).apiMethodName !== "string")
    ) {
      return reject("each method needs a non-empty methodName and a boolean isWrite flag");
    }

    const methodName = (method as { methodName: string }).methodName;
    const apiMethodName = (method as { apiMethodName?: string }).apiMethodName;
    if (
      !isSafeRoutePathSegment(methodName) ||
      (apiMethodName !== undefined && !isSafeRoutePathSegment(apiMethodName))
    ) {
      return reject(`methodName and apiMethodName must be a single path segment, found ${methodName}`);
    }

    if (seenNames.has(methodName)) {
      return reject(`duplicate method name ${methodName}`);
    }
    seenNames.add(methodName);
  }

  return data as ContractAPI;
}

export interface RestApiAdminCredentials {
  adminKey: string;
  adminSecret: string;
}

interface ContractApiValue {
  contractPath: string;
  api: ContractAPI;
}

interface RestApiInitialization {
  promise: Promise<void>;
  controller: AbortController;
}
export interface ContractApiConfig {
  readonly channelName: string;
  readonly chaincodeName: string;
  readonly contractName: string;
}

export type SetContractApiParams = ContractApiValue & ContractApiConfig;

export enum RestApiStatus {
  NONE = "NONE",
  PENDING = "PENDING",
  INITIALIZED = "INITIALIZED"
}

export class GlobalRestApiConfig {
  private isRestApiInitializedAndHealthy: Record<string, RestApiStatus | Error> = {};
  private initialization: Record<string, RestApiInitialization> = {};
  private contractApis: Record<string, ContractApiValue> = {};
  private contractApiKeysByScope: Record<string, Set<string>> = {};
  private authorizedFabloRest: Record<string, string> = {};
  private usesFabloRestByUrl: Record<string, boolean> = {};
  private publishedBuilderScopes = new Set<string>();
  private publishingBuilderScopes: Record<string, Promise<void>> = {};

  public getStatus(apiUrl: string): RestApiStatus {
    const result = this.isRestApiInitializedAndHealthy[apiUrl];

    if (result === RestApiStatus.INITIALIZED || result === RestApiStatus.PENDING) {
      return result;
    }

    if (result instanceof Error) {
      delete this.isRestApiInitializedAndHealthy[apiUrl];
    }

    return RestApiStatus.NONE;
  }

  public initialize(
    apiUrl: string,
    scope: string,
    load: (signal: AbortSignal) => Promise<void>
  ): Promise<void> {
    const key = initializationKey(apiUrl, scope);
    const current = this.initialization[key];
    if (Object.prototype.hasOwnProperty.call(this.initialization, key)) {
      return current.promise;
    }

    if (this.getStatus(apiUrl) === RestApiStatus.INITIALIZED) {
      return Promise.resolve();
    }

    this.markPending(apiUrl);

    const controller = new AbortController();
    const pending = load(controller.signal)
      .then(() => {
        this.markInitialized(apiUrl);
      })
      .catch((error: unknown) => {
        this.forgetInitialization(apiUrl);
        throw error;
      })
      .finally(() => {
        if (this.initialization[key]?.promise === pending) {
          delete this.initialization[key];
        }
      });

    this.initialization[key] = { promise: pending, controller };
    return pending;
  }

  public abortInitialization(apiUrl: string, scope: string): void {
    this.initialization[initializationKey(apiUrl, scope)]?.controller.abort();
  }

  public markInitialized(apiUrl: string) {
    this.isRestApiInitializedAndHealthy[apiUrl] = RestApiStatus.INITIALIZED;
  }

  public markPending(apiUrl: string) {
    this.isRestApiInitializedAndHealthy[apiUrl] = RestApiStatus.PENDING;
  }

  public markFailed(apiUrl: string, _error: Error) {
    if (Object.prototype.hasOwnProperty.call(this.initialization, apiUrl)) {
      return;
    }

    this.forgetInitialization(apiUrl);
  }

  private forgetInitialization(apiUrl: string) {
    if (this.isRestApiInitializedAndHealthy[apiUrl] !== RestApiStatus.INITIALIZED) {
      delete this.isRestApiInitializedAndHealthy[apiUrl];
    }
  }

  public setContractApi(restApiUrl: string, params: SetContractApiParams, scope = "") {
    const key = contractApiKey(
      restApiUrl,
      params.channelName,
      params.chaincodeName,
      params.contractName,
      scope
    );
    this.contractApis[key] = { contractPath: params.contractPath, api: params.api };

    let keysForScope = this.contractApiKeysByScope[scope];
    if (!keysForScope) {
      keysForScope = new Set<string>();
      this.contractApiKeysByScope[scope] = keysForScope;
    }
    keysForScope.add(key);
  }

  public getContractApi(restApiUrl: string, params: ContractConfig, scope = "") {
    const key = contractApiKey(restApiUrl, params.channel, params.chaincode, params.contract, scope);
    if (!Object.prototype.hasOwnProperty.call(this.contractApis, key)) {
      throw new Error(`Cannot find contract API for key ${key}`);
    }

    return this.contractApis[key];
  }

  public setAuthorizedFabloRest(
    apiUrl: string,
    credentials: RestApiAdminCredentials,
    orgMsp: string,
    token: string
  ) {
    this.authorizedFabloRest[fabloAuthKey(apiUrl, credentials, orgMsp)] = token;
  }

  public getAuthorizedFabloRest(
    apiUrl: string,
    credentials: RestApiAdminCredentials,
    orgMsp: string
  ): string | undefined {
    return this.authorizedFabloRest[fabloAuthKey(apiUrl, credentials, orgMsp)];
  }

  public setUsesFabloRest(apiUrl: string, usesFabloRest: boolean) {
    this.usesFabloRestByUrl[normalizeRestApiUrl(apiUrl)] = usesFabloRest;
  }

  public usesFabloRest(apiUrl: string): boolean {
    return this.usesFabloRestByUrl[normalizeRestApiUrl(apiUrl)] === true;
  }

  public hasPublishedBuilderScope(scope: string): boolean {
    return this.publishedBuilderScopes.has(scope);
  }

  public markBuilderScopePublished(scope: string) {
    this.publishedBuilderScopes.add(scope);
  }

  // Shares one in-flight publish call between concurrent callers for the same scope,
  // so that overlapping publication attempts issue a single discovery sweep.
  public publishBuilderScope(scope: string, publish: () => Promise<void>): Promise<void> {
    if (this.hasPublishedBuilderScope(scope)) {
      return Promise.resolve();
    }

    const current = this.publishingBuilderScopes[scope];
    if (current !== undefined) {
      return current;
    }

    const pending = publish().finally(() => {
      if (this.publishingBuilderScopes[scope] === pending) {
        delete this.publishingBuilderScopes[scope];
      }
    });

    this.publishingBuilderScopes[scope] = pending;
    return pending;
  }

  public invalidateBuilderScope(scope: string) {
    this.publishedBuilderScopes.delete(scope);

    const keysForScope = this.contractApiKeysByScope[scope];
    if (keysForScope) {
      for (const key of keysForScope) {
        delete this.contractApis[key];
      }
      delete this.contractApiKeysByScope[scope];
    }
  }
}

const LOCAL_HTTP_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

export function normalizeRestApiUrl(apiUrl: string): string {
  return apiUrl.replace(/\/+$/, "");
}

export function requireSecureRestApiUrl(apiUrl: string): void {
  let url: URL;
  try {
    url = new URL(apiUrl);
  } catch {
    throw new Error(`Invalid REST API URL: ${apiUrl}`);
  }

  if (url.search !== "" || url.hash !== "") {
    throw new Error(`REST API URL must not include a query string or fragment: ${apiUrl}`);
  }

  if (url.protocol === "https:") {
    return;
  }

  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (url.protocol === "http:" && LOCAL_HTTP_HOSTS.has(host)) {
    return;
  }

  throw new Error("REST API URL must use https. http is allowed only for localhost.");
}

function initializationKey(apiUrl: string, scope: string): string {
  return JSON.stringify([normalizeRestApiUrl(apiUrl), scope]);
}

function contractApiKey(
  apiUrl: string,
  channel: string,
  chaincode: string,
  contract: string,
  scope: string
): string {
  return JSON.stringify([normalizeRestApiUrl(apiUrl), channel, chaincode, contract, scope]);
}

function fabloAuthKey(apiUrl: string, credentials: RestApiAdminCredentials, orgMsp: string): string {
  return JSON.stringify([normalizeRestApiUrl(apiUrl), orgMsp, credentials.adminKey, credentials.adminSecret]);
}

export const globalRestApiConfig = new GlobalRestApiConfig();

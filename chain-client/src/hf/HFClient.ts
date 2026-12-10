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
import { Contract, Gateway, Network } from "fabric-network";

import {
  ChainClient,
  ChainClientRequestOptions,
  ClassType,
  ContractConfig,
  Inferred,
  Serializable,
  isClassType,
  validateTimeoutMs
} from "../generic";
import { GalaChainResponse, serialize } from "../wire";
import { HFClientBuilder } from "./HFClientBuilder";

function abortError(signal: AbortSignal): Error {
  const reason = signal.reason;
  if (reason instanceof Error) {
    return reason;
  }
  const error = new Error(typeof reason === "string" ? reason : "The operation was aborted");
  error.name = "AbortError";
  return error;
}

// Bounds the caller's wait on provisioning and the Fabric operation by the requested
// timeout and abort signal. The Fabric SDK cannot stop an already-dispatched operation,
// so a submitted write may still commit after the caller stops waiting; the returned
// promise only reflects when the caller stops waiting, not the final ledger state.
// The operation receives ensureStillWanted, which throws once the caller has stopped
// waiting; call it after any wait and right before dispatching to Fabric, so a request
// that was cancelled or timed out before dispatch is never dispatched later.
async function runWithRequestOptions<R>(
  operation: (ensureStillWanted: () => void) => Promise<R>,
  options?: ChainClientRequestOptions
): Promise<R> {
  const signal = options?.signal;
  if (signal?.aborted) {
    throw abortError(signal);
  }

  // 0 means no timeout; the abort signal still applies.
  const timeoutMs = validateTimeoutMs(options?.timeoutMs) || undefined;
  if (timeoutMs === undefined && signal === undefined) {
    return operation(() => undefined);
  }

  return new Promise<R>((resolve, reject) => {
    let settled = false;
    const ensureStillWanted = () => {
      if (signal?.aborted) {
        throw abortError(signal);
      }
      if (settled) {
        throw new Error("The request was cancelled before it was dispatched");
      }
    };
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

    operation(ensureStillWanted).then(
      (result) => finish(() => resolve(result)),
      (error: unknown) => finish(() => reject(error))
    );
  });
}

export class HFClient extends ChainClient {
  private contractPromise: Promise<{ contract: Contract; gateway: Gateway; network: Network }> | undefined;

  constructor(
    private resolvedBuilder: HFClientBuilder,
    userId: string,
    contractConfig: ContractConfig,
    private readonly createContractPromise: (userId: string) => Promise<{
      contract: Contract;
      gateway: Gateway;
      network: Network;
    }>
  ) {
    super(Promise.resolve(resolvedBuilder), userId, contractConfig, resolvedBuilder.orgMsp);
  }

  public get contract(): Promise<Contract> {
    if (this.contractPromise === undefined) {
      const pending = this.createContractPromise(this.userId).then(
        (connected) => connected,
        (error: unknown) => {
          if (this.contractPromise === pending) {
            this.contractPromise = undefined;
          }
          return Promise.reject(error);
        }
      );
      this.contractPromise = pending;
    }

    return this.contractPromise.then((connected) => connected.contract);
  }

  /**
   * Closes the gateway connection and drops this client's cached contract/network handles.
   * It does not evict the connecting identity from the Fabric CA wallet: that wallet is a
   * process-global cache shared by CA/wallet scope (see `CAClient`), and other clients built
   * from the same connection profile may still be using it. Use `CAClient.invalidateIdentity`
   * or `CAClient.retireWallet` to explicitly refresh or retire cached identities.
   */
  public async disconnect(): Promise<void> {
    const pending = this.contractPromise;

    try {
      if (pending === undefined) {
        return;
      }

      const { gateway } = await pending;
      gateway.disconnect();
    } catch {
      // Initialization failed before a gateway was returned. Drop the cached attempt below.
    } finally {
      if (this.contractPromise === pending) {
        this.contractPromise = undefined;
      }
    }
  }

  public async submitTransaction<T>(
    method: string,
    dtoOrResp?: Serializable | ClassType<Inferred<T>>,
    resp?: ClassType<Inferred<T>>,
    options?: ChainClientRequestOptions
  ): Promise<GalaChainResponse<T>> {
    const [dto, responseType] = isClassType(dtoOrResp) ? [undefined, dtoOrResp] : [dtoOrResp, resp];
    const serialized = dto ? serialize(dto) : undefined;

    const responseString = await runWithRequestOptions(async (ensureStillWanted) => {
      const contract = await this.contract;
      ensureStillWanted();
      const transaction = contract.createTransaction(method);

      const responseBuffer =
        serialized === undefined ? await transaction.submit() : await transaction.submit(serialized);

      return responseBuffer.toString();
    }, options);

    return GalaChainResponse.deserialize<T>(responseType, responseString);
  }

  public async evaluateTransaction<T>(
    method: string,
    dtoOrResp?: Serializable | ClassType<Inferred<T>>,
    resp?: ClassType<Inferred<T>>,
    options?: ChainClientRequestOptions
  ): Promise<GalaChainResponse<T>> {
    const [dto, responseType] = isClassType(dtoOrResp) ? [undefined, dtoOrResp] : [dtoOrResp, resp];
    const serialized = dto ? serialize(dto) : undefined;

    const responseString = await runWithRequestOptions(async (ensureStillWanted) => {
      const contract = await this.contract;
      ensureStillWanted();
      const transaction = contract.createTransaction(method);

      const responseBuffer =
        serialized === undefined ? await transaction.evaluate() : await transaction.evaluate(serialized);

      return responseBuffer.toString();
    }, options);

    return GalaChainResponse.deserialize<T>(responseType, responseString);
  }
}

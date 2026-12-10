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
  AppliedRequest,
  ApplyRequestsDto,
  ChainError,
  ConflictError,
  GalaChainResponse,
  HasPendingApplyRequestsDto,
  NotImplementedError,
  RangedChainObject,
  RuntimeError,
  UserAlias,
  UserRole,
  serialize
} from "@gala-chain/api";
import { instanceToPlain } from "class-transformer";

import { UniqueTransactionService } from "../services";
import { GalaChainContext } from "../types";

/**
 * A deferred request is accepted in one transaction and applied in a later one.
 * The two phases have different, intentional semantics; callers and handler
 * authors must not assume the application phase repeats the admission checks.
 *
 * Admission (the decorated Request* method that calls {@link saveRequest}):
 *  - Runs the full submit pipeline for that method: signature verification, role
 *    and org checks, DTO validation and transformation, uniqueKey replay
 *    protection, and any business-method hooks declared on the method.
 *  - Records durable accepted intent. The authorization proven here is the only
 *    authorization the request carries; it is not re-evaluated at application.
 *  - The submit DTO's signature expiry bounds submission, not completion. It is
 *    not persisted and is not re-checked when the request is applied.
 *
 * Application ({@link applySavedRequests} / {@link applySavedRequest}):
 *  - Invokes the raw handler registered for requestMethodKey with the stored
 *    params. DTO validation, transformation, and business-method hooks are not
 *    re-run, so each handler must perform its own current balance, allowance,
 *    and state checks.
 *  - Reconstructs the original caller with a synthetic SUBMIT role rather than
 *    the caller's current profile, signer set, or quorum. The Fabric
 *    organization and proposal identity remain those of the applier, not the
 *    requester.
 *  - Applies no handler-version binding and no maximum request age beyond the
 *    minimum delay; a request stays eligible until it is applied.
 *
 * Failure, ordering, and recovery:
 *  - A row that fails or cannot be parsed is removed and reported as a per-row
 *    error; there is no automatic retry. A failure that follows an external
 *    chaincode call instead fails the whole transaction, because it cannot be
 *    rolled back locally.
 *  - Rows are swept in stored-key order (time, then method key and transaction
 *    id) and each is applied at most once per transaction. This is not a FIFO
 *    guarantee across requests queued at the same time.
 */
export const REQUEST_QUEUE_INDEX_KEY = "GCRQ";

/** Default minimum age (ms) before a queued request may be applied. */
export const MIN_DELAY_MS = 2000;

const REQUEST_TIME_KEY_LENGTH = 16;

function getRequestTimeKeyPart(unixTime: number): string {
  return `${unixTime}`.padStart(REQUEST_TIME_KEY_LENGTH, "0");
}

function getApplyRequestsKeyRange(
  contractName: string,
  cutoffTime: number
): { startKey: string; stopKey: string } {
  const startKey = RangedChainObject.getRangedKeyFromParts(REQUEST_QUEUE_INDEX_KEY, [contractName]);
  const stopKey = RangedChainObject.getRangedKeyFromParts(REQUEST_QUEUE_INDEX_KEY, [
    contractName,
    getRequestTimeKeyPart(cutoffTime + 1)
  ]);
  return { startKey, stopKey };
}

export type RequestMethodHandler = (
  ctx: GalaChainContext,
  params: Record<string, unknown>
) => Promise<unknown>;

export interface SavedRequest {
  requestMethodKey: string;
  callingUser: UserAlias;
  txUnixTime: number;
  params: Record<string, unknown>;
  /** uniqueKey of the original Request* submit DTO. Absent on items queued before this field existed. */
  uniqueKey?: string;
}

/**
 * Records accepted intent for a request admitted through a decorated Request*
 * method. See the file overview for how admission and application semantics
 * differ; the authorization proven at admission is not re-checked at application.
 */
export async function saveRequest(
  ctx: GalaChainContext,
  contractName: string,
  requestMethodKey: string,
  params: Record<string, unknown>,
  uniqueKey: string
): Promise<unknown> {
  const txTimeKey = getRequestTimeKeyPart(ctx.txUnixTime);

  const rangedKey = RangedChainObject.getRangedKeyFromParts(REQUEST_QUEUE_INDEX_KEY, [
    contractName,
    txTimeKey,
    requestMethodKey,
    ctx.stub.getTxID()
  ]);

  // The queue key is derived from the transaction id, time and method key, so a second save
  // of the same method within one transaction would target this same key and silently replace
  // the request already staged in this transaction. Reject the duplicate instead of overwriting.
  if (rangedKey in ctx.stub.getWrites()) {
    throw new ConflictError(`A request for '${requestMethodKey}' is already scheduled in this transaction`);
  }

  const requestData: SavedRequest = {
    requestMethodKey,
    callingUser: ctx.callingUser,
    txUnixTime: ctx.txUnixTime,
    params: instanceToPlain(params),
    uniqueKey
  };

  await ctx.stub.putState(rangedKey, Buffer.from(serialize(requestData)));
  return { scheduled: true };
}

async function applySavedRequest(
  ctx: GalaChainContext,
  request: SavedRequest,
  requestMethodHandlers: Record<string, RequestMethodHandler>
): Promise<GalaChainResponse<unknown>> {
  // Look up only own registered handlers. A plain object inherits callable properties such as
  // toString or constructor from Object.prototype, so an unregistered key must not resolve to one
  // of those; require an own, callable registration and reject anything else as unregistered.
  const handler = Object.prototype.hasOwnProperty.call(requestMethodHandlers, request.requestMethodKey)
    ? requestMethodHandlers[request.requestMethodKey]
    : undefined;

  if (typeof handler !== "function") {
    throw new NotImplementedError(`No request handler for request method key '${request.requestMethodKey}'`);
  }

  ctx.resetCallingUser();
  ctx.callingUserData = {
    alias: request.callingUser,
    roles: [UserRole.SUBMIT],
    signedBy: [request.callingUser],
    signatureQuorum: 1,
    allowedSigners: [request.callingUser],
    isMultisig: false
  };

  // Normalize the way the transaction decorator does: a handler that returns an error
  // envelope has failed, so its writes must not be merged as a success.
  const result = await handler(ctx, request.params);
  const response = result instanceof GalaChainResponse ? result : GalaChainResponse.Success(result);
  if (!GalaChainResponse.isSuccess(response) && !GalaChainResponse.isError(response)) {
    throw new RuntimeError(
      `Request handler returned a response with an unsupported status: ${response.Status}`
    );
  }
  return response;
}

export async function hasPendingApplyRequests(
  ctx: GalaChainContext,
  contractName: string,
  dto: HasPendingApplyRequestsDto
): Promise<boolean> {
  const minDelayMs = dto.minDelayMs ?? MIN_DELAY_MS;
  const cutoffTime = Math.max(0, ctx.txUnixTime - minDelayMs);
  const { startKey, stopKey } = getApplyRequestsKeyRange(contractName, cutoffTime);
  // A range scan reads committed rows, so skip rows already deleted earlier in this
  // transaction to keep the pending check consistent with what a sweep would apply.
  const stagedDeletes = ctx.stub.getDeletes();
  for await (const kv of ctx.stub.getStateByRange(startKey, stopKey)) {
    if (kv.key in stagedDeletes) {
      continue;
    }
    if (kv.value) {
      return true;
    }
  }
  return false;
}

/**
 * Applies eligible queued requests by invoking their raw handlers. See the file
 * overview for the application-time semantics: handlers run under a synthetic
 * SUBMIT caller with the applier's Fabric identity, without re-running DTO
 * validation or business-method hooks, and each handler must perform its own
 * current-state checks.
 */
export async function applySavedRequests(
  ctx: GalaChainContext,
  contractName: string,
  dto: ApplyRequestsDto,
  requestMethodHandlers: Record<string, RequestMethodHandler>
): Promise<AppliedRequest[]> {
  const maxRequests = dto.maxRequests ?? 500;
  const minDelayMs = dto.minDelayMs ?? MIN_DELAY_MS;
  const cutoffTime = Math.max(0, ctx.txUnixTime - minDelayMs);

  const { startKey, stopKey } = getApplyRequestsKeyRange(contractName, cutoffTime);
  const iterator = ctx.stub.getStateByRange(startKey, stopKey);

  // A range scan reads committed rows, so a row already deleted earlier in this
  // transaction (for example by an earlier sweep in the same batch) would be read
  // again. Skip rows staged for deletion so a saved request is applied at most once
  // per transaction.
  const stagedDeletes = ctx.stub.getDeletes();

  const responses: AppliedRequest[] = [];

  for await (const kv of iterator) {
    if (responses.length >= maxRequests) {
      break;
    }

    const requestKey = kv.key;
    if (requestKey in stagedDeletes) {
      continue;
    }

    let request: SavedRequest;
    try {
      request = JSON.parse(Buffer.from(kv.value).toString("utf8")) as SavedRequest;
      // Parseable JSON such as null or an array is still not a request; reject it here so it
      // is removed like unparseable JSON instead of failing later outside this recovery.
      if (
        request === null ||
        typeof request !== "object" ||
        Array.isArray(request) ||
        typeof request.requestMethodKey !== "string" ||
        typeof request.callingUser !== "string"
      ) {
        throw new Error("Queued request does not have the expected shape");
      }
    } catch (error) {
      // A row that cannot be parsed can never be applied. Remove it and record a per-row
      // error so one malformed row does not abort the sweep and block later eligible requests.
      await ctx.stub.deleteState(requestKey);
      ctx.logger.warn(`Removed malformed queued request ${requestKey}: ${(error as Error).message}`);
      responses.push({ requestKey, result: GalaChainResponse.Error(error as Error) });
      continue;
    }

    const sandboxCtx = ctx.createReadOnlyContext(responses.length);
    sandboxCtx.stub.setWrites(ctx.stub.getWrites());
    sandboxCtx.stub.setDeletes(ctx.stub.getDeletes());

    let response: GalaChainResponse<unknown>;
    try {
      response = await applySavedRequest(sandboxCtx, request, requestMethodHandlers);
    } catch (error) {
      // A handler can throw any value, including null, so read it only through ChainError.
      const chainError = ChainError.from(error as object);
      response = GalaChainResponse.Error(chainError);
      ctx.logger.warn(`Failed to apply request ${requestKey}: ${chainError.message}`);
    }

    UniqueTransactionService.copyUniqueTransactionWrites(sandboxCtx, ctx);

    // A failed request that already invoked external chaincode cannot be rolled back by
    // discarding the local write cache, so it must fail the whole transaction instead of
    // being recorded as an item-only error.
    if (GalaChainResponse.isError(response) && sandboxCtx.stub.externalChaincodeWasInvoked) {
      throw new RuntimeError(
        "External chaincode call succeeded, but applying the queued request failed with: " +
          `${response.Message ?? "unknown error"}`
      );
    }

    if (GalaChainResponse.isSuccess(response)) {
      ctx.stub.setWrites(sandboxCtx.stub.getWrites());
      ctx.stub.setDeletes(sandboxCtx.stub.getDeletes());
    }

    await ctx.stub.deleteState(requestKey);
    responses.push({
      requestKey,
      callingUser: request.callingUser,
      uniqueKey: request.uniqueKey,
      result: response
    });
  }

  return responses;
}

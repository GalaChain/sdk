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
  BatchDto,
  ChainCallDTO,
  ChainError,
  ContractAPI,
  DryRunDto,
  DryRunResultDto,
  ErrorCode,
  GalaChainErrorResponse,
  GalaChainResponse,
  GalaChainResponseType,
  GetObjectDto,
  GetObjectHistoryDto,
  HasPendingApplyRequestsDto,
  UnauthorizedError,
  UserAlias,
  ValidationFailedError,
  createValidDTO,
  isValidUserAlias,
  serialize,
  signatures
} from "@gala-chain/api";
import { Contract } from "fabric-contract-api";

import {
  PublicKeyService,
  UniqueTransactionService,
  escapeControlCharacters,
  invalidatedUserAlias
} from "../services";
import { setSpanFailed } from "../tracing";
import { GalaChainContext, GalaChainContextConfig, GalaChainStub } from "../types";
import { getObjectHistory, getPlainObjectByKey } from "../utils";
import { assertDirectDispatchIsDecorated, getApiMethod, getDispatchableApiMethods } from "./GalaContractApi";
import { EVALUATE, GalaTransaction, SUBMIT, Submit } from "./GalaTransaction";
import { applySavedRequests, hasPendingApplyRequests } from "./GalaTransactionRequest";
import type { RequestMethodHandler } from "./GalaTransactionRequest";
import { curatorOrgMsp } from "./authorize";

export class BatchWriteLimitExceededError extends ValidationFailedError {
  constructor(writesLimit: number) {
    super(
      `Batch writes limit of ${writesLimit} keys exceeded. ` +
        `This operation can be repeated with a smaller batch.`
    );
  }
}

export class BatchReadLimitExceededError extends ValidationFailedError {
  constructor(readsLimit: number) {
    super(
      `Batch reads limit of ${readsLimit} keys exceeded. ` +
        `This operation can be repeated with a smaller batch.`
    );
  }
}

export class BatchResponseSizeLimitExceededError extends ValidationFailedError {
  constructor(bytesLimit: number) {
    super(
      `Batch evaluate response size limit of ${bytesLimit} bytes exceeded. ` +
        `This operation can be repeated with a smaller batch.`
    );
  }
}

export class BatchPartialSuccessRequiredError extends ChainError {
  public readonly code: ErrorCode;

  constructor(index: number, error: GalaChainErrorResponse<unknown>, retainedUniqueKeys: string[] = []) {
    // The batch rolls back its business writes, but replay reservations consumed
    // before the failure are kept. List them so a caller can reconcile a retry
    // and knows which unique keys can no longer be reused. The keys are caller
    // supplied, so escape control characters in the rendered message while
    // keeping the raw values in the structured payload.
    const retained =
      retainedUniqueKeys.length > 0
        ? ` Rolled back, but these replay reservations are kept: ${retainedUniqueKeys
            .map(escapeControlCharacters)
            .join(", ")}.`
        : "";
    const message =
      `Batch operation with index ${index} failed with error: ${error.ErrorKey}: ${error.Message}.` +
      retained;
    super(message, { index, error, retainedUniqueKeys });
    this.code = error.ErrorCode;
  }
}

const REQUEST_APPLIER_ROLE = "REQUEST_APPLIER";

export abstract class GalaContract extends Contract {
  protected readonly requestMethodHandlers: Record<string, RequestMethodHandler> = {};

  /**
   * @param name Contract name
   * @param version Contract version. The actual value should be defined in the child
   *    * class, and should be taken from package.json. If you extend contract class
   *    * that extends GalaContract, you should also override version.
   */
  constructor(
    name: string,
    private readonly version: string,
    private readonly config: GalaChainContextConfig = {}
  ) {
    super(name);
  }

  public getVersion(): string {
    return this.version;
  }

  public createContext(): GalaChainContext {
    return new GalaChainContext(this.config);
  }

  /**
   * SERVER span covering the full Fabric lifecycle (before → around → after).
   * Safe to call multiple times; only the first call starts the span.
   */
  private ensureOtelTransactionSpan(ctx: GalaChainContext, methodName: string, dtoPlain: unknown): void {
    ctx.otel.start(`${this.getName()}:${methodName}`, dtoPlain, {
      "gala.contract": this.getName(),
      "gala.method": methodName,
      "fabric.channel_id": ctx.stub?.getChannelID?.() ?? "",
      "fabric.tx_id": ctx.stub?.getTxID?.() ?? ""
    });
  }

  public async beforeTransaction(ctx: GalaChainContext): Promise<void> {
    const { fcn, params } = ctx.stub.getFunctionAndParameters();
    const colon = fcn.lastIndexOf(":");
    const methodName = colon >= 0 ? fcn.slice(colon + 1) : fcn || "unknown";

    this.ensureOtelTransactionSpan(ctx, methodName, params[0]);

    await ctx.otel.sendBound("fabric.beforeTransaction", { "gala.method": methodName }, () =>
      super.beforeTransaction(ctx)
    );
  }

  // eslint-disable-next-line @typescript-eslint/ban-types
  public async aroundTransaction(ctx: GalaChainContext, fn: Function, parameters: unknown): Promise<void> {
    // Fabric passes `fn` as the transaction name string (not a Function).
    const methodName = typeof fn === "string" ? fn : (fn as { name?: string })?.name ?? "unknown";
    const params = Array.isArray(parameters) ? parameters : [];
    assertDirectDispatchIsDecorated(this, methodName);

    // Fallback when beforeTransaction did not run (direct/unit calls, nested batch).
    this.ensureOtelTransactionSpan(ctx, methodName, params[0]);

    try {
      // note: Fabric uses Promise<void> type, but actually it returns transaction result
      return await ctx.otel.run(() => super.aroundTransaction(ctx, fn, parameters));
    } catch (err) {
      // Fabric skips afterTransaction when the transaction throws (for example a rethrow
      // after an external chaincode call), so finalize the SERVER span here as failed
      // instead of leaving it unended.
      await ctx.otel.end(true);
      throw err;
    }
  }

  public async afterTransaction(ctx: GalaChainContext, result: unknown): Promise<void> {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
    let failed = typeof result === "object" && result?.["Status"] === GalaChainResponseType.Error;

    try {
      await super.afterTransaction(ctx, result);

      await ctx.otel.sendBound("fabric.afterTransaction", {}, async () => {
        if (!ctx.isDryRun && typeof result === "object") {
          // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
          const status = result?.["Status"];

          if (status === GalaChainResponseType.Success) {
            await (ctx.stub as unknown as GalaChainStub).flushWrites();
          } else if (status === GalaChainResponseType.Error) {
            const stub = ctx.stub as unknown as GalaChainStub;
            if (typeof stub.getWrites === "function") {
              // Consume the request-attempt uniqueKey even when the business handler
              // failed, so the same uniqueKey cannot be reused. Proofs flagged to roll
              // back with their effect are left out, so they stay available for a retry.
              const uniqueKeyWrites = UniqueTransactionService.pickUniqueTransactionWrites(stub.getWrites());
              if (Object.keys(uniqueKeyWrites).length > 0) {
                stub.setWrites(uniqueKeyWrites);
                stub.setDeletes({});
                await stub.flushWrites();
              }
            }
          }
        }

        ctx?.logger?.logTimeline(
          "End Transaction",
          ctx.stub.getFunctionAndParameters()?.fcn ?? this.getName(),
          [{ chaincodeResult: result }]
        );
      });
    } catch (err) {
      // Fabric does not catch errors thrown from afterTransaction, so finalize the
      // SERVER span here as failed before rethrowing instead of leaving it unended.
      failed = true;
      throw err;
    } finally {
      await ctx.otel.end(failed);
    }
  }

  @GalaTransaction({
    type: EVALUATE,
    out: "string"
  })
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  public async GetContractVersion(ctx: GalaChainContext): Promise<string> {
    return this.version;
  }

  @GalaTransaction({
    type: EVALUATE,
    out: "string",
    description: "Gets the contract version. Deprecated. Use GetContractVersion instead.",
    deprecated: true
  })
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  public async GetChaincodeVersion(ctx: GalaChainContext): Promise<string> {
    return this.version;
  }

  @GalaTransaction({
    type: EVALUATE,
    out: "object"
  })
  public async GetContractAPI(ctx: GalaChainContext): Promise<ContractAPI> {
    const api = this.getContractAPI() as ContractAPI & Record<string, unknown>;
    api.channelId = ctx.operationCtx.channelId;
    api.chaincodeId = ctx.operationCtx.chaincodeId;
    return api;
  }

  public getContractAPI(): ContractAPI {
    const methods = getDispatchableApiMethods(this);
    const contractName = this.getName();
    return { contractName, methods, contractVersion: this.version };
  }

  @GalaTransaction({
    type: EVALUATE,
    in: GetObjectDto,
    out: "object",
    allowedOrgs: [curatorOrgMsp]
  })
  public GetObjectByKey(ctx: GalaChainContext, dto: GetObjectDto): Promise<Record<string, unknown>> {
    return getPlainObjectByKey(ctx, dto.objectId);
  }

  @GalaTransaction({
    type: EVALUATE,
    in: GetObjectHistoryDto,
    out: "object",
    allowedOrgs: [curatorOrgMsp]
  })
  public GetObjectHistory(ctx: GalaChainContext, dto: GetObjectHistoryDto): Promise<Record<string, unknown>> {
    return getObjectHistory(ctx, dto.objectId, dto.limit ?? GetObjectHistoryDto.DEFAULT_LIMIT, dto.bookmark);
  }

  @GalaTransaction({
    type: EVALUATE,
    in: DryRunDto,
    out: DryRunResultDto,
    allowedOrgs: [curatorOrgMsp]
  })
  public async DryRun(ctx: GalaChainContext, dto: DryRunDto): Promise<DryRunResultDto> {
    const method = getApiMethod(this, dto.method);

    // A nested dry run would record its simulated writes in this dry run's write cache and
    // report them as this simulation's effects. Simulate the target method directly instead.
    if (method.methodName === "DryRun") {
      throw new ValidationFailedError("A dry run cannot simulate another dry run");
    }

    // We need to deserialize the internal dto again to avoid issues with deserialization of nested classes.
    const internalDto = dto.dto
      ? ChainCallDTO.deserialize(ChainCallDTO, dto.dto as unknown as Record<string, unknown>)
      : undefined;

    // Only the curator organization can call DryRun. The caller names who to simulate.
    // A fee estimate runs here before that user signs and submits.
    // The inner dto stays unsigned, so that signature is not available to submit later.
    if (internalDto && internalDto.getAllSignatures().length > 0) {
      throw new ValidationFailedError("The dto should have no signature for dry run execution");
    }

    // If the caller public key is provided, we use it to set the dry run on behalf of the user.
    if (dto.callerPublicKey) {
      const ethAddr = signatures.getEthAddress(signatures.getNonCompactHexPublicKey(dto.callerPublicKey));
      const savedProfile = await PublicKeyService.getUserProfile(ctx, ethAddr);
      // A signature by a retired key does not authenticate, so neither does its preview.
      if (savedProfile?.alias === invalidatedUserAlias) {
        throw new UnauthorizedError("The public key used to sign this preview has been retired.");
      }
      const userProfile = savedProfile ?? PublicKeyService.getDefaultUserProfile(ethAddr);
      ctx.setDryRunOnBehalfOf({
        ...userProfile
      });
    }

    // If the signer address is provided, we use it to set the dry run on behalf of the user. The
    // preview loads the profile a real authenticated call would use, so it runs with the same
    // alias, roles, signers and quorum.
    else if (dto.signerAddress && isValidUserAlias(dto.signerAddress)) {
      ctx.setDryRunOnBehalfOf({ ...(await dryRunProfileFor(ctx, dto.signerAddress)) });
    }

    // If neither callerPublicKey nor signerAddress is provided, we throw an error.
    else {
      throw new ValidationFailedError("Either callerPublicKey or signerAddress must be provided");
    }

    // Bind the operation to the simulated method so the inner authorization
    // checks the inner dto against that method, not the outer DryRun call.
    // The outer DryRun operation is restored afterwards.
    const outerOperation = ctx.operationCtx.methodName;
    ctx.bindOperationMethod(`${this.getName()}:${method.methodName}`);

    // method needs to be executed first to populate reads, writes and deletes
    let response: GalaChainResponse<unknown>;
    try {
      response = await this[method.methodName](ctx, internalDto);
    } finally {
      ctx.bindOperationMethod(outerOperation);
    }

    const gcStub = ctx.stub as unknown as GalaChainStub;

    // A failed simulated method keeps only the replay reservations that a real failed
    // transaction would keep (see afterTransaction's Error branch); its business writes
    // and deletes are discarded, so report the same effective set here.
    const stagedWrites = GalaChainResponse.isError(response)
      ? UniqueTransactionService.pickUniqueTransactionWrites(gcStub.getWrites())
      : gcStub.getWrites();
    const effectiveDeletes: Record<string, true> = GalaChainResponse.isError(response)
      ? {}
      : { ...gcStub.getDeletes() };

    // Fabric treats a put of an empty value as a delete, so report it as one.
    const effectiveWrites: Record<string, Uint8Array> = {};
    for (const [key, value] of Object.entries(stagedWrites)) {
      if (value.length === 0) {
        effectiveDeletes[key] = true;
      } else {
        effectiveWrites[key] = value;
      }
    }

    return await createValidDTO(DryRunResultDto, {
      response,
      writes: Object.fromEntries(Object.entries(effectiveWrites).map(([k, v]) => [k, v.toString()])),
      reads: Object.fromEntries(Object.entries(gcStub.getReads()).map(([k, v]) => [k, v.toString()])),
      deletes: effectiveDeletes
    });
  }

  @GalaTransaction({
    type: SUBMIT,
    in: BatchDto,
    out: { arrayOf: "object" },
    enforceUniqueKey: true,
    description: "Submit a batch of transactions",
    allowedOrgs: [process.env.CURATOR_ORG_MSP ?? "CuratorOrg"]
  })
  public async BatchSubmit(ctx: GalaChainContext, batchDto: BatchDto): Promise<GalaChainResponse<unknown>[]> {
    const responses: GalaChainResponse<unknown>[] = [];
    const softWritesLimit = batchDto.writesLimit ?? BatchDto.WRITES_DEFAULT_LIMIT;
    const writesLimit = Math.min(softWritesLimit, BatchDto.WRITES_HARD_LIMIT);
    let writesCount = ctx.stub.getWritesCount();

    for (const [index, op] of batchDto.operations.entries()) {
      const response = await ctx.otel.send(
        "batch.operation",
        {
          "gala.batch.index": index,
          "gala.batch.method": op.method,
          "gala.batch.type": "submit",
          "gala.batch.writes_count": writesCount
        },
        async (span) => {
          // Use sandboxed context to avoid flushes of writes and deletes, and populate
          // the stub with current writes and deletes.
          const sandboxCtx = ctx.createReadOnlyContext(index);
          sandboxCtx.stub.setWrites(ctx.stub.getWrites());
          sandboxCtx.stub.setDeletes(ctx.stub.getDeletes());

          // Execute the operation. Collect both successful and failed responses.
          let opResponse: GalaChainResponse<unknown>;
          try {
            if (writesCount >= writesLimit) {
              throw new BatchWriteLimitExceededError(writesLimit);
            }

            const method = getApiMethod(this, op.method, (m) => m.isWrite && m.methodName !== "BatchSubmit");
            sandboxCtx.bindOperationMethod(`${this.getName()}:${method.methodName}`);
            opResponse = await this[method.methodName](sandboxCtx, op.dto);
          } catch (error) {
            // An external invoke cannot be rolled back by discarding the local
            // write cache, so the whole transaction has to fail. End the nested
            // span first, since the code below that ends it is skipped.
            if (sandboxCtx.stub.externalChaincodeWasInvoked) {
              await sandboxCtx.otel.end(true);
              throw error;
            }
            opResponse = GalaChainResponse.Error(error);
          }

          // Nested decorated methods start their own span on sandboxCtx; end it here
          // because afterTransaction only runs for the outer BatchSubmit invoke.
          // Do not flush — outer afterTransaction flushes once.
          const nestedFailed = GalaChainResponse.isError(opResponse);
          span?.setAttribute("gala.batch.op_success", !nestedFailed);
          if (nestedFailed) {
            setSpanFailed(span, GalaChainResponse.isError(opResponse) ? opResponse.Message : undefined);
          }
          await sandboxCtx.otel.end(nestedFailed);

          // Always keep the inner uniqueKey. Business writes still merge only
          // on success so a failed op cannot leave partial state.
          UniqueTransactionService.copyUniqueTransactionWrites(sandboxCtx, ctx);

          if (GalaChainResponse.isSuccess(opResponse)) {
            ctx.stub.setWrites(sandboxCtx.stub.getWrites());
            ctx.stub.setDeletes(sandboxCtx.stub.getDeletes());

            // Inner operations check their own fee ceilings. The ceiling signed on the batch
            // bounds what the whole batch charges, including any fee on the batch call itself.
            ctx.feeCharged = ctx.feeCharged.plus(sandboxCtx.feeCharged);
            if (
              batchDto.maxAcceptableFee !== undefined &&
              ctx.feeCharged.isGreaterThan(batchDto.maxAcceptableFee)
            ) {
              throw new ValidationFailedError(
                `Fees of ${ctx.feeCharged.toFixed()} charged by this batch exceed the maximum acceptable ` +
                  `fee of ${batchDto.maxAcceptableFee.toFixed()} specified for it.`
              );
            }
          }

          writesCount = ctx.stub.getWritesCount();

          return opResponse;
        }
      );

      responses.push(response);

      // Store the first error if it's the first error we encounter.
      if (batchDto.noPartialSuccess === true && GalaChainResponse.isError(response)) {
        // After an external call the transaction aborts instead of committing the error, so
        // the staged reservations are discarded too and must not be reported as kept.
        const retainedUniqueKeys = ctx.stub.externalChaincodeWasInvoked
          ? []
          : UniqueTransactionService.retainedUniqueKeys(ctx.stub.getWrites());
        throw new BatchPartialSuccessRequiredError(index, response, retainedUniqueKeys);
      }
    }

    return responses;
  }

  @Submit({
    in: ApplyRequestsDto,
    out: { arrayOf: AppliedRequest },
    description: "Apply queued internal requests",
    allowedRoles: [REQUEST_APPLIER_ROLE]
  })
  public async ApplyRequests(ctx: GalaChainContext, dto: ApplyRequestsDto): Promise<AppliedRequest[]> {
    return applySavedRequests(ctx, this.getName(), dto, this.requestMethodHandlers);
  }

  @GalaTransaction({
    type: EVALUATE,
    in: HasPendingApplyRequestsDto,
    out: "boolean",
    description:
      "Returns true if this contract has at least one queued request old enough to apply (same delay semantics as ApplyRequests)."
  })
  public async HasPendingApplyRequests(
    ctx: GalaChainContext,
    dto: HasPendingApplyRequestsDto
  ): Promise<boolean> {
    return hasPendingApplyRequests(ctx, this.getName(), dto);
  }

  @GalaTransaction({
    type: EVALUATE,
    in: BatchDto,
    out: { arrayOf: "object" },
    description: "Evaluate a batch of transactions"
  })
  public async BatchEvaluate(
    ctx: GalaChainContext,
    batchDto: BatchDto
  ): Promise<GalaChainResponse<unknown>[]> {
    const responses: GalaChainResponse<unknown>[] = [];
    const softReadsLimit = batchDto.readsLimit ?? BatchDto.READS_DEFAULT_LIMIT;
    const readsLimit = Math.min(softReadsLimit, BatchDto.READS_HARD_LIMIT);
    let readsCount = 0;
    const responseBytesLimit = BatchDto.EVALUATE_RESPONSE_BYTES_LIMIT;
    let responseBytes = 0;
    let responseBytesExceeded = false;

    for (const [index, op] of batchDto.operations.entries()) {
      const response = await ctx.otel.send(
        "batch.operation",
        {
          "gala.batch.index": index,
          "gala.batch.method": op.method,
          "gala.batch.type": "evaluate",
          "gala.batch.reads_count": readsCount
        },
        async (span) => {
          // Create a new context for each operation. A batch evaluate never commits its
          // writes, so reject same-channel external calls that would otherwise join the
          // enclosing transaction.
          const sandboxCtx = ctx.createReadOnlyContext(index);
          sandboxCtx.stub.setSimulation(true);

          // Execute the operation. Collect both successful and failed responses.
          let opResponse: GalaChainResponse<unknown>;
          try {
            if (readsCount >= readsLimit) {
              throw new BatchReadLimitExceededError(readsLimit);
            }
            if (responseBytesExceeded) {
              throw new BatchResponseSizeLimitExceededError(responseBytesLimit);
            }

            const method = getApiMethod(
              this,
              op.method,
              (m) => !m.isWrite && m.methodName !== "BatchEvaluate"
            );
            sandboxCtx.bindOperationMethod(`${this.getName()}:${method.methodName}`);
            opResponse = await this[method.methodName](sandboxCtx, op.dto);
          } catch (error) {
            // An operation that aborts after an external invoke must abort the whole
            // evaluation, as it does in a batch submit, rather than become an item error.
            if (sandboxCtx.stub.externalChaincodeWasInvoked) {
              await sandboxCtx.otel.end(true);
              throw error;
            }
            opResponse = GalaChainResponse.Error(error);
          }

          // Each operation gets a fresh sandbox, so its read set reflects only the
          // rows that operation read. Sum it into the running total across the batch.
          readsCount += sandboxCtx.stub.getReadRowCount();

          // Measure the response before keeping it. A response that would take the batch
          // past its response size budget is dropped and replaced with an error, and every
          // later operation fails without running, so the kept responses never exceed it.
          if (!responseBytesExceeded) {
            const size = Buffer.byteLength(serialize(opResponse));
            if (responseBytes + size > responseBytesLimit) {
              responseBytesExceeded = true;
              opResponse = GalaChainResponse.Error(
                new BatchResponseSizeLimitExceededError(responseBytesLimit)
              );
            } else {
              responseBytes += size;
            }
          }

          const nestedFailed = GalaChainResponse.isError(opResponse);
          span?.setAttribute("gala.batch.op_success", !nestedFailed);
          if (nestedFailed) {
            setSpanFailed(span, GalaChainResponse.isError(opResponse) ? opResponse.Message : undefined);
          }
          await sandboxCtx.otel.end(nestedFailed);

          return opResponse;
        }
      );

      responses.push(response);
    }
    return responses;
  }
}

/**
 * The profile an authenticated call by this alias would run with: an eth| alias's profile by its
 * address (following the key registered under the alias after a rotation) or the default profile
 * of an unregistered address; a multisig profile stored under the alias; or the profile of the
 * key registered under a client alias. A service| alias runs with no roles, as a chaincode caller
 * does. Any other alias is not registered, so the preview fails as the real call would, instead of
 * running with default roles.
 */
async function dryRunProfileFor(ctx: GalaChainContext, alias: UserAlias) {
  const profileOfKeyUnder = async (keyAlias: UserAlias) => {
    const publicKey = await PublicKeyService.getPublicKey(ctx, keyAlias);
    return publicKey === undefined
      ? undefined
      : await PublicKeyService.getUserProfile(ctx, PublicKeyService.getUserAddress(publicKey.publicKey));
  };

  if (alias.startsWith("eth|")) {
    const ethAddress = alias.slice("eth|".length);
    const saved = await PublicKeyService.getUserProfile(ctx, ethAddress);
    if (saved?.alias === invalidatedUserAlias) {
      return (await profileOfKeyUnder(alias)) ?? saved;
    }
    return saved ?? PublicKeyService.getDefaultUserProfile(ethAddress);
  }

  if (alias.startsWith("service|")) {
    return { alias, roles: [], signers: [], signatureQuorum: 0 };
  }

  const profile = (await PublicKeyService.getUserProfile(ctx, alias)) ?? (await profileOfKeyUnder(alias));
  if (profile === undefined) {
    throw new ValidationFailedError(`User ${alias} is not registered.`, { userId: alias });
  }
  return profile;
}

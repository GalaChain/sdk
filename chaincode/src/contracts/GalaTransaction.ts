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
  ChainError,
  ClassConstructor,
  ExpiredError,
  GalaChainResponse,
  Inferred,
  MethodAPI,
  NotImplementedError,
  PERMISSIVE_VALIDATION_OPTIONS,
  Primitive,
  RuntimeError,
  STRICT_VALIDATION_OPTIONS,
  SubmitCallDTO,
  UserProfile,
  UserRole,
  generateResponseSchema,
  generateSchema,
  parseValidDTO
} from "@gala-chain/api";
import { Object as DTOObject, Transaction } from "fabric-contract-api";
import { inspect } from "util";

import { UniqueTransactionService } from "../services";
import { setSpanFailed } from "../tracing";
import { GalaChainContext } from "../types";
import { GalaContract } from "./GalaContract";
import { DECORATED_TRANSACTION_METHOD, updateApi } from "./GalaContractApi";
import { authenticate } from "./authenticate";
import { authorize } from "./authorize";

// All DTOs need to be registered in the application, including super classes. Otherwise, chaincode
// containers will fail to start. Below we register just some base classes. Actual DTO classes are
// registered inside decorator factory.
//
DTOObject()(ChainCallDTO);
DTOObject()(SubmitCallDTO);

// Note: it is just a metadata, you cannot effectively forbid to submit the transaction
// (you can, however make it readonly by passing random value to the result or manipulating the context)
export enum GalaTransactionType {
  EVALUATE,
  SUBMIT
}

const { SUBMIT, EVALUATE } = GalaTransactionType;

type GalaTransactionDecoratorFunction = (
  target: GalaContract,
  propertyKey: string,
  // eslint-disable-next-line @typescript-eslint/ban-types
  descriptor: TypedPropertyDescriptor<Function>
) => void;

type OutType<T> = ClassConstructor<T> | Primitive;
type OutArrType<T> = { arrayOf: OutType<T> };

export type GalaTransactionBeforeFn<In extends ChainCallDTO> = (
  ctx: GalaChainContext,
  dto: In
) => Promise<void>;

export type GalaTransactionAfterFn<In extends ChainCallDTO, Out> = (
  ctx: GalaChainContext,
  dto: In,
  result: GalaChainResponse<Out>
) => Promise<unknown>;

export interface CommonTransactionOptions<In extends ChainCallDTO, Out> {
  deprecated?: true;
  description?: string;
  in?: ClassConstructor<Inferred<In>>;
  out?: OutType<Out> | OutArrType<Out>;
  /** @deprecated */
  allowedOrgs?: string[];
  allowedRoles?: string[];
  allowedOriginChaincodes?: string[];
  quorum?: number;
  /**
   * Optional alias for this method's REST API route name. `methodName` in the contract
   * method API is always the canonical name (the decorated method's name); this alias,
   * when set, is also usable to select the method in a BatchSubmit/BatchEvaluate
   * operation's `method` field and in DryRun's `method` field. GetContractAPI reports
   * both the canonical method name and, when set, this alias. A signed call must always
   * use the canonical method name as its `dtoOperation`; a `dtoOperation` built from this
   * alias is rejected.
   */
  apiMethodName?: string;
  sequence?: MethodAPI[];
  before?: GalaTransactionBeforeFn<In>;
  after?: GalaTransactionAfterFn<In, Out | Out[]>;
}

export interface GalaTransactionOptions<In extends ChainCallDTO, Out>
  extends CommonTransactionOptions<In, Out> {
  type: GalaTransactionType;
  verifySignature?: true;
  enforceUniqueKey?: true;
}

export type GalaSubmitOptions<In extends SubmitCallDTO, Out> = CommonTransactionOptions<In, Out>;

export interface GalaEvaluateOptions<In extends ChainCallDTO, Out> extends CommonTransactionOptions<In, Out> {
  verifySignature?: true;
}

function isArrayOut<Out>(x: OutType<Out> | OutArrType<Out> | undefined): x is OutArrType<Out> {
  return typeof x === "object" && "arrayOf" in x;
}

function Submit<In extends SubmitCallDTO, Out>(
  options: GalaSubmitOptions<In, Out>
): GalaTransactionDecoratorFunction {
  return GalaTransaction({ ...options, type: SUBMIT, verifySignature: true, enforceUniqueKey: true });
}

function Evaluate<In extends ChainCallDTO, Out>(
  options: GalaEvaluateOptions<In, Out>
): GalaTransactionDecoratorFunction {
  return GalaTransaction({ ...options, type: EVALUATE, verifySignature: true });
}

function UnsignedEvaluate<In extends ChainCallDTO, Out>(
  options: CommonTransactionOptions<In, Out>
): GalaTransactionDecoratorFunction {
  return GalaTransaction({ ...options, type: EVALUATE });
}

function GalaTransaction<In extends ChainCallDTO, Out>(
  options: GalaTransactionOptions<In, Out>
): GalaTransactionDecoratorFunction {
  return (target, propertyKey, descriptor): void => {
    // Register the DTO class to be passed
    if (options.in !== undefined) {
      DTOObject()(options.in);
    }

    if (options.type === SUBMIT && !options.verifySignature && !options.allowedOrgs?.length) {
      const message = `SUBMIT transaction '${propertyKey}' must have either verifySignature or allowedOrgs defined`;
      throw new NotImplementedError(message);
    }

    if (options.allowedRoles !== undefined && options.allowedOrgs !== undefined) {
      const message = `Transaction '${propertyKey}': allowedRoles and allowedOrgs cannot be defined at the same time`;
      throw new NotImplementedError(message);
    }

    if (options.allowedOriginChaincodes !== undefined && options.allowedOriginChaincodes.length === 0) {
      const message = `Transaction '${propertyKey}': allowedOriginChaincodes cannot be empty`;
      throw new NotImplementedError(message);
    }

    options.allowedRoles = options.allowedRoles ?? [
      options.type === SUBMIT ? UserRole.SUBMIT : UserRole.EVALUATE
    ];

    if (options.type === SUBMIT && !options.enforceUniqueKey) {
      const message = `SUBMIT transaction '${propertyKey}' must have enforceUniqueKey defined`;
      throw new NotImplementedError(message);
    }

    if (options.type === EVALUATE && options.enforceUniqueKey) {
      const message = `EVALUATE transaction '${propertyKey}' cannot have enforceUniqueKey defined`;
      throw new NotImplementedError(message);
    }

    // Takes the method to wrap
    const method = descriptor.value;
    const className = target.constructor?.name ?? "UnknownContractClass";

    if (method?.name === undefined) {
      throw new RuntimeError("Undefined method name for descriptor.value: " + inspect(method));
    }

    const loggingContext = `${className}:${method.name ?? "UnknownMethod"}`;

    // Creates the new method. The first parameter is always ctx, the second,
    // optional one, is a plain dto object. We ignore the rest. This is our
    // convention.
    // eslint-disable-next-line no-param-reassign
    descriptor.value = async function (ctx: GalaChainContext, dtoPlain) {
      const contractName = (this as { getName?: () => string } | undefined)?.getName?.();
      if (contractName && typeof ctx.setContractName === "function") {
        ctx.setContractName(contractName);
      }

      // Top-level invokes already have a SERVER span from GalaContract.aroundTransaction.
      // Nested batch ops use a fresh ctx — start one here.
      ctx.otel.start(loggingContext, dtoPlain, {
        "gala.contract": className,
        "gala.method": method.name,
        "fabric.channel_id": ctx.stub?.getChannelID?.() ?? "",
        "fabric.tx_id": ctx.stub?.getTxID?.() ?? ""
      });

      const galaTxSpanName =
        options.type === GalaTransactionType.SUBMIT ? "GalaTransaction.SUBMIT" : "GalaTransaction.EVALUATE";

      // ALS = SERVER so nested batch EVALUATE does not parent to batch.operation.
      return ctx.otel.run(async () => {
        try {
          const metadata = [{ dto: dtoPlain }];
          ctx?.logger?.logTimeline("Begin Transaction", loggingContext, metadata);

          return await ctx.otel.sendBound(
            galaTxSpanName,
            {
              "gala.contract": className,
              "gala.method": method.name,
              "gala.tx_type": options.type === GalaTransactionType.SUBMIT ? "SUBMIT" : "EVALUATE"
            },
            async (txSpan) => {
              // Parse & validate - may throw an exception
              const dtoClass = options.in ?? (ChainCallDTO as unknown as ClassConstructor<Inferred<In>>);
              const validationOptions =
                dtoClass === (ChainCallDTO as unknown as ClassConstructor<Inferred<In>>)
                  ? PERMISSIVE_VALIDATION_OPTIONS
                  : STRICT_VALIDATION_OPTIONS;
              const dto = !dtoPlain
                ? undefined
                : await parseValidDTO<In>(
                    dtoClass,
                    dtoPlain as string | Record<string, unknown>,
                    validationOptions
                  );

              if (dto?.dtoExpiresAt !== undefined && dto.dtoExpiresAt < ctx.txUnixTime) {
                throw new ExpiredError(`DTO expired at ${new Date(dto.dtoExpiresAt).toISOString()}`);
              }

              await ctx.otel.send("gala.authorize", {}, async () => {
                // Authenticate the user
                if (ctx.isDryRun) {
                  // Do not authenticate in dry run mode
                } else if (
                  options?.verifySignature ||
                  dto?.getAllSignatures().length ||
                  (options.allowedOriginChaincodes?.length && dto?.signerAddress?.startsWith("service|"))
                ) {
                  // Authenticate if this is explicitly enabled, if there are any signatures in
                  // the DTO, or if origin-chaincode authorization is configured and the DTO
                  // presents a service identity to resolve from the signed proposal.
                  ctx.callingUserData = await authenticate(ctx, dto, options.quorum);
                } else {
                  // it means a request where authorization is not required. If there is org-based authorization,
                  // default roles are applied. If not, then only evaluate is possible. Alias is intentionally
                  // missing.
                  const roles = !options.allowedOrgs?.length
                    ? [UserRole.EVALUATE]
                    : [...UserProfile.DEFAULT_ROLES];
                  ctx.callingUserData = {
                    roles,
                    signedBy: [],
                    signatureQuorum: 0,
                    allowedSigners: [],
                    isMultisig: false
                  };
                }

                // Authorize the user
                await authorize(ctx, options, dto);

                // Record uniqueKey before the handler so a later business failure
                // still consumes the key (flushed on error by afterTransaction).
                if (options.enforceUniqueKey) {
                  if (dto?.uniqueKey) {
                    await UniqueTransactionService.ensureUniqueTransaction(ctx, dto.uniqueKey);
                  } else {
                    const message = `Missing uniqueKey in transaction dto for method '${method.name}'`;
                    throw new RuntimeError(message);
                  }
                }
              });

              const argArray: [GalaChainContext, In] | [GalaChainContext] = dto ? [ctx, dto] : [ctx];

              if (options?.before !== undefined) {
                await ctx.otel.send("gala.before", {}, async () => options.before?.apply(this, argArray));
              }

              // Business handler — separate from auth/parse so traces show where time goes.
              const result = await ctx.otel.send(
                "gala.handle",
                { "gala.contract": className, "gala.method": method.name },
                async (handleSpan) => {
                  const handled = await method?.apply(this, argArray);
                  // A returned error response is a failure even though nothing was thrown.
                  if (handled instanceof GalaChainResponse && GalaChainResponse.isError(handled)) {
                    setSpanFailed(handleSpan, handled.Message);
                  }
                  return handled;
                }
              );

              // Only an actual response envelope passes through unchanged. A plain
              // business payload (including null, or one that happens to carry a
              // Status field) is wrapped as success data, so its fields cannot
              // control commit routing.
              const normalizedResult =
                result instanceof GalaChainResponse ? result : GalaChainResponse.Success(result);

              // Finalization only handles success and error envelopes. Reject any
              // other status here so it fails with a clear error instead of reaching
              // finalization with neither business writes nor a controlled rejection.
              if (
                !GalaChainResponse.isSuccess(normalizedResult) &&
                !GalaChainResponse.isError(normalizedResult)
              ) {
                throw new RuntimeError(
                  `Handler returned a response with an unsupported status: ${normalizedResult.Status}`
                );
              }

              if (options?.after !== undefined) {
                await ctx.otel.send(
                  "gala.after",
                  {},
                  async () => options.after?.apply(this, [ctx, dto, normalizedResult])
                );
              }

              // A handler may return an error response instead of throwing. If the handler or
              // the after hook invoked external chaincode, discarding the local write cache
              // cannot undo the external state change, so the whole transaction must fail.
              // Rethrow so the catch below applies the same abort rule used for thrown failures.
              if (GalaChainResponse.isError(normalizedResult) && ctx.stub.externalChaincodeWasInvoked) {
                throw new RuntimeError(
                  normalizedResult.Message ?? "Transaction failed after an external chaincode call"
                );
              }

              if (GalaChainResponse.isError(normalizedResult)) {
                setSpanFailed(txSpan, normalizedResult.Message);
              }

              return normalizedResult;
            }
          );
        } catch (err) {
          const chainError = ChainError.from(err);
          ctx.otel.recordError(err);

          if (ctx.logger) {
            chainError.logWarn(ctx.logger);
            ctx.logger.logTimeline("Failed Transaction", loggingContext, [dtoPlain], chainError);
            ctx.logger.debug(chainError.message);
            ctx.logger.debug(chainError.stack ?? "");
          }

          // if external chaincode call succeeded, but the remaining part of the
          // chaincode failed, we need to throw an error to prevent from the state
          // being updated by the external chaincode. There seems to be no other
          // way to rollback the state changes.
          if (ctx.stub.externalChaincodeWasInvoked) {
            const message =
              "External chaincode call succeeded, but the remaining part of the chaincode failed with: " +
              `${chainError.key}: ${chainError.message}`;
            throw new RuntimeError(message);
          }

          // Note: since it does not end with an exception, failed transactions are also saved
          // on chain in transaction history.
          return GalaChainResponse.Error(err as Error);
        }
      });
    };

    // Mark the installed wrapper so dispatch can tell it apart from an
    // undecorated override that a subclass might bind under the same name.
    Object.defineProperty(descriptor.value, DECORATED_TRANSACTION_METHOD, {
      value: true,
      enumerable: false
    });

    // Update API of contract object
    const isWrite = options.type === GalaTransactionType.SUBMIT;

    let description = options.description ? options.description : "";

    if (options.type === GalaTransactionType.SUBMIT) {
      description += ` Transaction updates the chain (submit).`;
    } else {
      description += ` Transaction is read only (evaluate).`;
    }

    if (options.allowedRoles && options.allowedRoles.length > 0) {
      description += ` Allowed roles: ${options.allowedRoles.join(", ")}.`;
    }

    if (options.allowedOrgs && options.allowedOrgs.length > 0) {
      description += ` Allowed orgs: ${options.allowedOrgs.join(", ")}.`;
    }

    const responseSchema = isArrayOut(options.out)
      ? generateResponseSchema(options.out.arrayOf, "array")
      : generateResponseSchema(options.out);

    updateApi(target, {
      isWrite,
      methodName: method.name,
      ...(options.apiMethodName === undefined ? {} : { apiMethodName: options.apiMethodName }),
      ...(options.in === undefined ? {} : { dtoSchema: generateSchema(options.in) }),
      description,
      responseSchema,
      ...(options.deprecated === undefined ? {} : { deprecated: options.deprecated }),
      ...(options.sequence === undefined ? {} : { sequence: options.sequence })
    });

    // Ensure this is an actual HLF transaction.
    // If this annotation is missing, you cannot call the chaincode method
    Transaction(isWrite)(target, propertyKey);

    // Overwrite all Reflect metadata types. Fabric stores them by method name,
    // so duplicate method names across contracts can get the wrong type.
    // Strict serialization is applied in GalaTransaction via parseValidDTO.
    // Fabric's generic object schema is sufficient here.
    const transactions =
      (Reflect.getMetadata("fabric:transactions", target) as
        | { name?: string; parameters?: { schema?: unknown }[] }[]
        | undefined) ?? [];
    const transaction = transactions.find((entry) => entry.name === propertyKey);
    for (const parameter of transaction?.parameters ?? []) {
      parameter.schema = { type: "object" };
    }
  };
}

export { Submit, Evaluate, UnsignedEvaluate, SUBMIT, EVALUATE, GalaTransaction };

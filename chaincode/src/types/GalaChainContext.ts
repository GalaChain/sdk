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
  OtelTraceContext,
  UnauthorizedError,
  UserAlias,
  UserProfile,
  UserRole,
  assertCanonicalOperationMethod
} from "@gala-chain/api";
import { Attributes, Span } from "@opentelemetry/api";
import BigNumber from "bignumber.js";
import { Context } from "fabric-contract-api";
import { ChaincodeStub, Timestamp } from "fabric-shim";

import {
  endTransactionSpan,
  recordTransactionSpanError,
  runInSpanContext,
  startTransactionSpan,
  withSpan
} from "../tracing";
import { extractOtelTrace } from "../utils/extractOtelTrace";
import { GalaChainStub, createGalaChainStub } from "./GalaChainStub";
import { GalaLoggerInstance, GalaLoggerInstanceImpl } from "./GalaLoggerInstance";
import { OperationContext, getOperationContext } from "./OperationContext";

const NANOS_PER_MILLISECOND = 1_000_000;

function getTxUnixTime(ctx: Context): number {
  const txTimestamp: Timestamp = ctx.stub.getTxTimestamp();
  // Convert time to milliseconds by multiplying seconds and dividing nanoseconds
  const txUnixTime = txTimestamp.seconds.toNumber() * 1000 + txTimestamp.nanos / NANOS_PER_MILLISECOND;
  return Math.floor(txUnixTime);
}

export interface GalaChainContextConfig {
  readonly adminPublicKey?: string;
  readonly adminUserId?: string;
}

class GalaChainContextConfigImpl implements GalaChainContextConfig {
  constructor(private readonly config: GalaChainContextConfig) {}

  get adminPublicKey(): string | undefined {
    return this.config.adminPublicKey ?? process.env.DEV_ADMIN_PUBLIC_KEY;
  }

  get adminUserId(): string | undefined {
    return this.config.adminUserId ?? process.env.DEV_ADMIN_USER_ID;
  }
}

/**
 * OTEL facade for a transaction context.
 * Export is async (BatchSpanProcessor); `send` / `end` never wait on OTLP.
 */
export class GalaChainOtel {
  constructor(private readonly ctx: GalaChainContext) {}

  /** DTO parent trace — log correlation and SERVER parenting. */
  trace?: OtelTraceContext;

  private server?: Span;
  private active?: Span;

  /** SERVER span for this Fabric invoke (before → after). */
  get current(): Span | undefined {
    return this.server;
  }

  /**
   * Stub-bound recording span, else SERVER.
   * Used when Fabric drops AsyncLocalStorage (getState). Never `gala.handle`.
   */
  private get fallback(): Span | undefined {
    if (this.active?.isRecording()) {
      return this.active;
    }
    return this.server;
  }

  /** Run `fn` with SERVER as the active OTEL ALS span. */
  async run<T>(fn: () => Promise<T>): Promise<T> {
    return runInSpanContext(this.server, fn);
  }

  /** Record an error on the SERVER span. */
  recordError(err: unknown): void {
    // A dry run simulates a method and reports its failure in the dry run result,
    // not as a failure of this invoke. Do not mark the SERVER span failed for it,
    // so a successful dry run of a failing method does not end with an error status.
    if (this.ctx.isDryRun) {
      return;
    }
    recordTransactionSpanError(this.server, err);
  }

  /**
   * Record `fn` as an INTERNAL child span.
   * Parents to ALS when intact; otherwise to `fallback`.
   * Does not change the stub parent (`gala.handle` must not steal it).
   * Telemetry failures never propagate; errors from `fn` do.
   */
  async send<T>(
    name: string,
    attributes: Attributes,
    fn: (span: Span | undefined) => Promise<T>
  ): Promise<T> {
    return withSpan(name, attributes, fn, this.fallback);
  }

  /**
   * Like `send`, and binds the child as stub parent for the duration of `fn`.
   * Does not reset ALS to `this.active` — overlapping calls (loops / Promise.all)
   * must stay siblings under the current ALS span, not a staircase.
   */
  async sendBound<T>(
    name: string,
    attributes: Attributes,
    fn: (span: Span | undefined) => Promise<T>
  ): Promise<T> {
    return this.send(name, attributes, (span) => this.withActive(span, () => fn(span)));
  }

  /**
   * Bind the stub fallback parent for Fabric I/O that drops ALS.
   * Omitting `span` (or passing undefined) binds SERVER.
   */
  private setActive(span?: Span): void {
    this.bind(span ?? this.server);
  }

  private async withActive<T>(span: Span | undefined, fn: () => Promise<T>): Promise<T> {
    const prev = this.active;
    this.setActive(span);
    try {
      return await fn();
    } finally {
      this.bind(prev);
    }
  }

  private bind(span: Span | undefined): void {
    this.active = span;
    this.ctx.stub?.setActiveOtelSpan?.(span);
  }

  /** Start the SERVER span once. Safe to call again (no-op if `current` exists). */
  start(name: string, dtoPlain: unknown, attributes: Attributes): void {
    if (!this.trace) {
      this.trace = extractOtelTrace(dtoPlain);
    }
    if (this.server) {
      return;
    }
    this.server = startTransactionSpan(name, this.trace, attributes);
    this.setActive();
  }

  /** End SERVER and drop span state. */
  async end(failed = false): Promise<void> {
    await endTransactionSpan(this.server, failed);
    this.server = undefined;
    this.bind(undefined);
  }

  /**
   * Sandbox ctx: share caller trace and stub parent, not SERVER.
   * Nested decorated methods start their own SERVER via `start()`.
   */
  attachFrom(parent: GalaChainOtel): void {
    this.trace = parent.trace;
    this.bind(parent.fallback);
  }
}

export class GalaChainContext extends Context {
  stub: GalaChainStub;
  private callingUserValue?: UserAlias;
  private callingUserEthAddressValue?: string;
  private callingUserRolesValue?: string[];
  private callingUserSignedByValue?: UserAlias[];
  private callingUserSignatureQuorumValue?: number;
  private callingUserAllowedSignersValue?: UserAlias[];
  private isMultisigValue?: boolean;
  private operationCtxValue?: OperationContext;
  private contractNameValue?: string;
  private txUnixTimeValue?: number;
  private loggerInstance?: GalaLoggerInstance;

  public isDryRun = false;

  // Fees charged through this context, so a batch can check the combined charge of its
  // operations against the ceiling signed on the batch itself.
  public feeCharged = new BigNumber(0);
  public config: GalaChainContextConfig;
  /** Tracing for this invoke. Use `otel.send` / `otel.run` / `otel.end`. */
  public readonly otel: GalaChainOtel;

  constructor(config: GalaChainContextConfig) {
    super();
    this.config = new GalaChainContextConfigImpl(config);
    this.otel = new GalaChainOtel(this);
  }

  get logger(): GalaLoggerInstance {
    if (this.loggerInstance === undefined) {
      this.loggerInstance = new GalaLoggerInstanceImpl(this);
    }
    return this.loggerInstance;
  }

  get hasCallingUser(): boolean {
    return this.callingUserValue !== undefined;
  }

  get callingUser(): UserAlias {
    if (this.callingUserValue === undefined) {
      const message =
        "No calling user set. " +
        "It usually means that chaincode tried to get ctx.callingUser for unauthorized call (no DTO signature).";
      throw new UnauthorizedError(message);
    }
    return this.callingUserValue;
  }

  get callingUserAddress(): string {
    if (this.callingUserEthAddressValue !== undefined) {
      return this.callingUserEthAddressValue;
    }
    throw new UnauthorizedError(`No address known for user ${this.callingUserValue}`);
  }

  get callingUserRoles(): string[] {
    if (this.callingUserRolesValue === undefined) {
      throw new UnauthorizedError(`No roles known for user ${this.callingUserValue}`);
    }
    return this.callingUserRolesValue;
  }

  get callingUserSignedBy(): UserAlias[] {
    if (this.callingUserSignedByValue === undefined) {
      const msg = this.isDryRun
        ? `A dry run carries no signatures, so the signers of ${this.callingUserValue} are unknown`
        : `No signed by users known for user ${this.callingUserValue}`;
      const error = new UnauthorizedError(msg);
      this.loggerInstance?.log("error", error?.stack ?? msg);
      throw error;
    }
    return this.callingUserSignedByValue;
  }

  get callingUserSignatureQuorum(): number {
    if (this.callingUserSignatureQuorumValue === undefined) {
      throw new UnauthorizedError(`No signature quorum known for user ${this.callingUserValue}`);
    }
    return this.callingUserSignatureQuorumValue;
  }

  get callingUserAllowedSigners(): UserAlias[] {
    if (this.callingUserAllowedSignersValue === undefined) {
      throw new UnauthorizedError(`No allowed signers known for user ${this.callingUserValue}`);
    }
    return this.callingUserAllowedSignersValue;
  }

  get isMultisig(): boolean {
    if (this.isMultisigValue === undefined) {
      throw new UnauthorizedError(`No multisig known for user ${this.callingUserValue}`);
    }
    return this.isMultisigValue;
  }

  get callingUserProfile(): UserProfile {
    const profile = new UserProfile();
    profile.alias = this.callingUser;
    profile.ethAddress = this.callingUserEthAddressValue;
    profile.roles = this.callingUserRoles;
    profile.signatureQuorum = this.callingUserSignatureQuorum;
    profile.signers = this.callingUserAllowedSigners;

    return profile;
  }

  set callingUserData(d: {
    alias?: UserAlias;
    ethAddress?: string;
    roles: string[];
    signedBy: UserAlias[];
    signatureQuorum: number;
    allowedSigners: UserAlias[];
    isMultisig: boolean;
  }) {
    if (this.callingUserValue !== undefined) {
      throw new Error("Calling user already set to " + this.callingUserValue);
    }

    this.callingUserValue = d.alias;
    this.callingUserRolesValue = d.roles ?? [UserRole.EVALUATE]; // default if `roles` is undefined
    this.callingUserSignedByValue = d.signedBy;
    this.callingUserSignatureQuorumValue = d.signatureQuorum;
    this.callingUserAllowedSignersValue = d.allowedSigners;
    this.isMultisigValue = d.isMultisig;

    if (d.ethAddress !== undefined) {
      this.callingUserEthAddressValue = d.ethAddress;
    }
  }

  resetCallingUser() {
    this.callingUserValue = undefined;
    this.callingUserRolesValue = undefined;
    this.callingUserEthAddressValue = undefined;
    this.callingUserSignedByValue = undefined;
    this.callingUserSignatureQuorumValue = undefined;
    this.callingUserAllowedSignersValue = undefined;
    this.isMultisigValue = undefined;
  }

  get operationCtx(): OperationContext {
    if (this.operationCtxValue === undefined) {
      this.operationCtxValue = getOperationContext(this, this.contractNameValue);
    }
    return { ...this.operationCtxValue }; // prevent mutation
  }

  /** Name of the contract handling the call, used to resolve a method name without a contract prefix. */
  public setContractName(contractName: string): void {
    this.contractNameValue = contractName;
    if (this.operationCtxValue !== undefined && !this.operationCtxValue.methodName.includes(":")) {
      this.operationCtxValue = undefined;
    }
  }

  // The batch stub still names the outer call. An inner DTO is checked against Contract:method,
  // the same name a direct call uses.
  public bindOperationMethod(methodName: string): void {
    if (methodName.includes(":")) {
      assertCanonicalOperationMethod(methodName);
    }
    const current = this.operationCtx;
    this.operationCtxValue = {
      channelId: current.channelId,
      chaincodeId: current.chaincodeId,
      methodName,
      fullOperationId: `${current.channelId}_${current.chaincodeId}_${methodName}`
    };
  }

  public setDryRunOnBehalfOf(d: {
    alias: UserAlias;
    ethAddress?: string;
    roles: string[];
    signers?: UserAlias[];
    signatureQuorum?: number;
  }): void {
    this.callingUserValue = d.alias;
    this.callingUserRolesValue = d.roles ?? [];
    this.callingUserEthAddressValue = d.ethAddress;
    // Mirror what authentication would report for this profile.
    // - A service| caller authenticates as a chaincode: no signers and no quorum.
    // - A single-key profile is signed by its own key, so that key is the signer.
    // - A multisig profile keeps its quorum and allowed signers, but a preview carries
    //   no signatures, so which of them would sign is unknown. Leave the signed-by set
    //   unset, so a handler that depends on it fails clearly instead of treating the
    //   whole roster as having signed.
    if (d.alias.startsWith("service|")) {
      this.callingUserSignedByValue = [];
      this.callingUserSignatureQuorumValue = 0;
      this.callingUserAllowedSignersValue = [];
      this.isMultisigValue = false;
    } else if (d.signers === undefined) {
      this.callingUserSignedByValue = [d.alias];
      this.callingUserSignatureQuorumValue = d.signatureQuorum ?? 1;
      this.callingUserAllowedSignersValue = [d.alias];
      this.isMultisigValue = false;
    } else {
      this.callingUserSignedByValue = undefined;
      this.callingUserSignatureQuorumValue = d.signatureQuorum ?? 0;
      this.callingUserAllowedSignersValue = d.signers;
      this.isMultisigValue = true;
    }
    this.isDryRun = true;
    // The stub was created before dry run was known. Mark it as a simulation now so a
    // simulated handler cannot join same-channel external writes to the transaction.
    this.stub.setSimulation(true);
  }

  get txUnixTime(): number {
    if (this.txUnixTimeValue === undefined) {
      this.txUnixTimeValue = getTxUnixTime(this);
    }
    return this.txUnixTimeValue;
  }

  /**
   * @returns a new, empty context that uses the same chaincode stub as
   * the current context, but with dry run set (disables writes and deletes).
   */
  public createReadOnlyContext(index: number | undefined): GalaChainContext {
    const ctx = new GalaChainContext(this.config);
    ctx.clientIdentity = this.clientIdentity;
    ctx.setChaincodeStub(createGalaChainStub(this.stub, true, index));
    ctx.otel.attachFrom(this.otel);

    // A dry run simulates the whole call tree. Keep the simulation flag and the
    // simulated caller so nested operations (for example a batch dispatched by a
    // dry run) skip authentication and run as that caller, matching a direct dry
    // run of the same method. Ordinary live batch items keep authenticating
    // independently because their parent context is not a dry run.
    if (this.isDryRun) {
      ctx.isDryRun = true;
      ctx.stub.setSimulation(true);
      ctx.callingUserValue = this.callingUserValue;
      ctx.callingUserRolesValue = this.callingUserRolesValue;
      ctx.callingUserEthAddressValue = this.callingUserEthAddressValue;
      ctx.callingUserSignedByValue = this.callingUserSignedByValue;
      ctx.callingUserSignatureQuorumValue = this.callingUserSignatureQuorumValue;
      ctx.callingUserAllowedSignersValue = this.callingUserAllowedSignersValue;
      ctx.isMultisigValue = this.isMultisigValue;
    }

    return ctx;
  }

  setChaincodeStub(stub: ChaincodeStub) {
    const galaChainStub = createGalaChainStub(stub, this.isDryRun, undefined);
    // eslint-disable-next-line @typescript-eslint/ban-ts-comment
    // @ts-ignore - missing typings for `setChaincodeStub` in `fabric-contract-api`
    // eslint-disable-next-line @typescript-eslint/ban-ts-comment
    super.setChaincodeStub(galaChainStub);
  }
}

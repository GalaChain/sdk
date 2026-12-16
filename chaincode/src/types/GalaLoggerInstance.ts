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
import { IContextDetails, ILoggerCommons, IProcessDetails, ITimeLogData } from "@gala-chain/api";
import { Context } from "fabric-contract-api";
import { nanoid } from "nanoid";
import os from "os";
import { hrtime } from "process";
import * as winston from "winston";
import { Logger } from "winston";

import { GalaChainContext } from ".";
import { escapeControlCharacters } from "../services/UniqueTransactionError";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const logger = require("fabric-contract-api/lib/logger") as {
  setLevel: (level: string) => void;
  getLogger: (name?: string) => Logger;
};

// Message, stack and context can carry caller-controlled text. Escape control characters
// so one entry stays one line and cannot add apparent records or terminal commands. The
// level is left as is: colorize adds its terminal colors there.
const readable = (value: unknown): string => escapeControlCharacters(String(value));

const print = winston.format.printf((param: winston.Logform.TransformableInfo) => {
  const { level, message } = param;
  const timestamp = param.timestamp as string;
  const context = readable(param.context);
  const stack = param.stack as string | string[] | undefined;

  // If an error and has a stack trace, print it whether it arrives as an array
  // (winston's errors format) or as a plain string (supplied by logTimeline).
  if (stack instanceof Array && stack.length) {
    return `${timestamp} ${level} [${context}] ${readable(stack[0])}`;
  }

  if (typeof stack === "string" && stack.length) {
    return `${timestamp} ${level} [${context}] ${readable(stack)}`;
  }

  return `${timestamp} ${level} [${context}] ${readable(message)}`;
});

const readableFormat = winston.format.combine(
  winston.format.timestamp(),
  winston.format.colorize(),
  winston.format.errors({ stack: true }),
  winston.format.align(),
  print
);

export function createReadableLogger(logLevel = "info"): winston.LoggerOptions {
  return {
    level: logLevel,
    format: readableFormat,
    transports: [new winston.transports.Console()]
  };
}

export function createJsonLogger(logLevel = "warn"): winston.LoggerOptions {
  return {
    level: logLevel,
    format: winston.format.json(),
    transports: [new winston.transports.Console()],
    exceptionHandlers: [new winston.transports.Console()],
    rejectionHandlers: [new winston.transports.Console()],
    handleExceptions: true,
    handleRejections: true
  };
}

function determineLogLevel(): string {
  const LOG_LEVEL = process.env?.LOG_LEVEL?.toLowerCase();

  const logLevels = ["error", "warn", "info", "verbose", "debug"];

  if (typeof LOG_LEVEL === "string" && logLevels.includes(LOG_LEVEL)) {
    return LOG_LEVEL;
  }

  return "debug";
}

export function winstonConfig(): winston.LoggerOptions {
  const { JSON_LOGS } = process.env;
  const LOG_LEVEL: string = determineLogLevel();

  let logger: winston.LoggerOptions;

  if (JSON_LOGS?.toLowerCase() === "true") {
    logger = createJsonLogger(LOG_LEVEL);
  } else {
    logger = createReadableLogger(LOG_LEVEL);
  }

  return logger;
}

/**
 * Opt-in redaction for the transaction logs written through GalaLoggerInstance.
 *
 * Off by default, so existing log output is unchanged. Deployments whose log audience should
 * not see request content set `LOG_REDACTION=true`. Then:
 *
 * - DTO and result metadata in timeline records keeps its structure, but every value whose
 *   field name is not in the allowlist is replaced with `[redacted]`. The allowlist is
 *   `LOG_REDACTION_ALLOWED_FIELDS` (comma-separated field names), or
 *   {@link DEFAULT_LOG_REDACTION_ALLOWED_FIELDS} when that is not set.
 * - Raw transaction parameters are replaced with their length.
 * - Identifiers are masked in every message and error text, including exception messages
 *   and stacks: user aliases (`eth|…`, `client|…`, `service|…`, `ton|…`), Ethereum
 *   addresses, and long hex or base64 values such as public keys and signatures.
 *   Transaction ids (64 hex characters) are kept so records can still be correlated.
 *
 * Access to and retention of the logs remain the deployment's responsibility.
 */
export interface LogRedactionConfig {
  enabled: boolean;
  allowedFields: ReadonlySet<string>;
}

export const DEFAULT_LOG_REDACTION_ALLOWED_FIELDS: ReadonlyArray<string> = ["dtoOperation", "dtoExpiresAt"];

export const REDACTED = "[redacted]";

// Redaction stops descending past this depth and replaces the rest with REDACTED, so a
// deeply nested value cannot make redaction itself expensive.
const MAX_REDACTION_DEPTH = 16;

export function logRedactionConfig(
  env: Record<string, string | undefined> = process.env
): LogRedactionConfig {
  const enabled = env.LOG_REDACTION?.toLowerCase() === "true";
  const configured = env.LOG_REDACTION_ALLOWED_FIELDS;
  const allowedFields = new Set(
    configured === undefined
      ? DEFAULT_LOG_REDACTION_ALLOWED_FIELDS
      : configured
          .split(",")
          .map((field) => field.trim())
          .filter((field) => field.length > 0)
  );
  return { enabled, allowedFields };
}

/**
 * Keep the structure of a logged value but replace every value whose field name is not
 * allowed. Objects and arrays are descended into, so a wrapper such as `{ dto: … }` shows its
 * nested field names; a value outside any allowed field becomes REDACTED.
 */
export function redactFields(value: unknown, allowedFields: ReadonlySet<string>, depth = 0): unknown {
  if (value === null || value === undefined) {
    return value;
  }
  if (depth >= MAX_REDACTION_DEPTH) {
    return REDACTED;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactFields(item, allowedFields, depth + 1));
  }
  if (typeof value === "object") {
    const redacted: Record<string, unknown> = {};
    for (const [key, field] of Object.entries(value as Record<string, unknown>)) {
      if (allowedFields.has(key)) {
        redacted[key] = field;
      } else if (field !== null && typeof field === "object") {
        redacted[key] = redactFields(field, allowedFields, depth + 1);
      } else {
        redacted[key] = field === undefined ? undefined : REDACTED;
      }
    }
    return redacted;
  }
  return REDACTED;
}

const identifierPatterns: ReadonlyArray<[RegExp, string]> = [
  // User aliases. The prefix stays, so the kind of identity remains visible.
  [/\b(eth|client|service|ton)\|[^\s"'`,;()[\]{}<>]+/g, `$1|${REDACTED}`],
  // Ethereum addresses with a 0x prefix.
  [/\b0x[0-9a-fA-F]{40,}\b/g, `0x${REDACTED}`],
  // Long hex values: public keys (66 or 130 characters), signatures and similar. Exactly
  // 64 characters is left alone, because that is the length of a transaction id.
  [/\b(?:[0-9a-fA-F]{65,}|[0-9a-fA-F]{40,63})\b/g, REDACTED],
  // Long base64 values (public keys, signatures). Requiring a digit or '+' keeps ordinary
  // long words and file paths in stack traces (letters and '/') from matching.
  [/(?<![A-Za-z0-9+/])(?=[A-Za-z0-9+/]*[0-9+])[A-Za-z0-9+/]{43,}={0,2}/g, REDACTED]
];

/** Mask user aliases, addresses, keys and signatures in free text. */
export function maskIdentifiers(text: string): string {
  return identifierPatterns.reduce(
    (masked, [pattern, replacement]) => masked.replace(pattern, replacement),
    text
  );
}

export const createLoggerInstance = (ctx: Context): Logger =>
  logger.getLogger(ctx.stub.getFunctionAndParameters().fcn);

export interface GalaLoggerInstance {
  getLogger(name?: string): Logger;
  error(message: string): void;
  warn(message: string): void;
  info(message: string): void;
  debug(message: string): void;
  log(
    level: "debug" | "info" | "warn" | "error",
    msg: string | (Record<string, unknown> & { message: string })
  ): void;
  logTimeline(timelineActionDescription: string, context: string, metaData?: unknown[], error?: Error): void;
}

export class GalaLoggerInstanceImpl implements GalaLoggerInstance {
  public instance: Logger;
  private readonly prefix: string;
  private readonly ctx: GalaChainContext;

  private readonly redaction: LogRedactionConfig = logRedactionConfig();

  private readonly uniqueId: string = nanoid();
  private readonly createdAt: bigint = hrtime.bigint();
  private readonly createdAtEpochMs: number = Date.now();

  constructor(ctx: GalaChainContext) {
    this.ctx = ctx;
    this.instance = createLoggerInstance(ctx);
    this.instance.configure(winstonConfig());

    const channelId = ctx.stub.getChannelID();
    const shortTxId = ctx.stub.getTxID().substring(0, 8);
    this.prefix = `[${channelId}-${shortTxId}]`;
  }

  private get commonProcess(): IProcessDetails {
    return {
      host: os.hostname(),
      uptime: this.uptime,
      loadAvg: os.loadavg()
    };
  }

  private get commonContext(): IContextDetails {
    const fcn = this.ctx?.stub?.getFunctionAndParameters?.();
    // A nested batch operation shares the outer stub, so getFunctionAndParameters
    // returns the whole batch request rather than this item. Repeating those
    // parameters in every item's record grows with the batch size, so keep them
    // out of nested records; the per-item dto is carried in the record metadata
    // and txId already references the outer request.
    const batchIndex = this.ctx?.stub?.getBatchIndex?.();
    return {
      uniqueId: this.uniqueId,
      channelId: this.ctx.stub?.getChannelID(),
      creator: this.ctx.stub?.getCreator()?.mspid,
      txId: this.ctx?.stub?.getTxID(),
      chaincode: fcn?.fcn,
      parameters: this.loggedParameters(batchIndex === undefined ? fcn?.params : []),
      createdAt: this.createdAtDate
    };
  }

  private loggedParameters(params: string[]): string[] {
    if (!this.redaction.enabled || !Array.isArray(params)) {
      return params;
    }
    return params.map((param) => `${REDACTED} (${String(param).length} chars)`);
  }

  private get commonMeta(): ILoggerCommons {
    return {
      context: this.commonContext,
      process: this.commonProcess
    };
  }

  private get timeElapsed(): string {
    const elapsed = this.getElapsedNanos();
    return `${elapsed / BigInt(1e6)}ms`;
  }

  private get uptime(): string {
    return `${(process.hrtime.bigint() / BigInt(1e9))?.toString()}s`;
  }

  private get createdAtDate(): Date {
    // createdAt is a monotonic hrtime counter with no epoch relationship, so it
    // cannot be converted to a wall-clock date. Use the separately captured
    // creation time instead and keep createdAt for elapsed-duration math.
    return new Date(this.createdAtEpochMs);
  }

  setLevel(level: string): void {
    logger.setLevel(level);
  }

  getLogger(name?: string): Logger {
    return logger.getLogger(name);
  }

  error(message: string) {
    this.log("error", message);
  }

  warn(message: string) {
    this.log("warn", message);
  }

  info(message: string) {
    this.log("info", message);
  }

  debug(message: string) {
    this.log("debug", message);
  }

  log(
    level: "debug" | "info" | "warn" | "error",
    msg: string | (Record<string, unknown> & { message: string })
  ) {
    const timestamp = Date.now();
    const record: Record<string, unknown> & { level: string; message: string } =
      typeof msg === "string"
        ? { timestamp, level, message: `${this.prefix} ${msg}` }
        : { timestamp, ...msg, level, message: msg["message"] };

    if (this.redaction.enabled) {
      record.message = maskIdentifiers(String(record.message));
      if (typeof record.stack === "string") {
        record.stack = maskIdentifiers(record.stack);
      }
    }

    this.instance.log(record);
  }

  getElapsedNanos(): bigint {
    return hrtime.bigint() - this.createdAt;
  }

  logTimeline(
    timelineActionDescription: string,
    context: string,
    metaData?: unknown[],
    error: Error | null = null
  ): void {
    // Timeline logging is best-effort diagnostics. Serializing the metadata or
    // writing to the transport can fail synchronously (for example a value that
    // JSON.stringify rejects, or a transport error). Keep any such failure here
    // so it cannot change the transaction outcome by escaping to the caller.
    try {
      // Begin/End timelines are debug; failures stay error for alerting.
      const level = error ? "error" : "debug";

      // Skip building and serializing the payload when the level is disabled, so
      // turning a level off removes the serialization work and not only the output.
      if (!this.instance.isLevelEnabled(level)) {
        return;
      }

      const args: ITimeLogData = {
        description: timelineActionDescription,
        requestId: this.uniqueId,
        elapsed: `${this.timeElapsed}`,
        method: [this.ctx?.stub?.getChannelID(), this.ctx?.stub?.getFunctionAndParameters?.().fcn].join(":")
      };

      // special case for cron call to prevent bloated logs
      const isContractAPIRequest = this.ctx?.stub?.getFunctionAndParameters()?.fcn.endsWith("GetContractAPI");
      if (!isContractAPIRequest) {
        args.metaData = this.redaction.enabled
          ? (redactFields(metaData, this.redaction.allowedFields) as unknown[] | undefined)
          : metaData;
        args.info = this.commonMeta;
      }

      if (this.ctx.otel.trace) {
        args.trace = this.ctx.otel.trace;
      }

      const logData: Record<string, unknown> & { message: string } = {
        timestamp: Date.now(),
        context,
        message: JSON.stringify(args),
        stack: error?.stack
      };

      // Top-level OTEL fields for log↔trace correlation in collectors.
      // Prefer the active chaincode span; fall back to the caller's dto.trace.
      const activeSpanCtx = this.ctx.otel.current?.spanContext();
      if (activeSpanCtx?.traceId) {
        logData.trace_id = activeSpanCtx.traceId;
        logData.span_id = activeSpanCtx.spanId;
      } else if (this.ctx.otel.trace) {
        logData.trace_id = this.ctx.otel.trace.traceId;
        logData.span_id = this.ctx.otel.trace.spanId;
      }

      this.log(level, logData);
    } catch {
      // Intentionally ignored: diagnostic logging must not affect the result.
    }
  }
}

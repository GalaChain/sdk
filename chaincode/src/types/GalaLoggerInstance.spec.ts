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
import { fixture } from "@gala-chain/test";
import { Writable } from "stream";
import * as winston from "winston";

import TestGalaContract from "../__test__/TestGalaContract";
import {
  GalaLoggerInstanceImpl,
  REDACTED,
  createReadableLogger,
  logRedactionConfig,
  maskIdentifiers,
  redactFields
} from "./GalaLoggerInstance";

it("should not throw when timeline metadata cannot be serialized", () => {
  // Given
  const { ctx } = fixture(TestGalaContract);
  // A BigInt cannot be serialized by JSON.stringify and would otherwise escape.
  const metadata = [{ amount: BigInt(1) }];

  // When
  const call = () => ctx.logger.logTimeline("Begin Transaction", "ctx", metadata);

  // Then
  expect(call).not.toThrow();
});

it("should keep nested batch timeline parameters item-local", () => {
  // Given
  const { ctx } = fixture(TestGalaContract);
  const nestedCtx = ctx.createReadOnlyContext(0);
  jest
    .spyOn(nestedCtx.stub, "getFunctionAndParameters")
    .mockReturnValue({ fcn: "Submit", params: ["one", "two", "three"] });

  const instance = (nestedCtx.logger as GalaLoggerInstanceImpl).instance;
  instance.level = "debug";
  const records: Record<string, unknown>[] = [];
  jest.spyOn(instance, "log").mockImplementation((record: unknown) => {
    records.push(record as unknown as Record<string, unknown>);
    return instance;
  });

  // When
  nestedCtx.logger.logTimeline("Begin Transaction", "ctx", [{ dto: "item-0" }]);

  // Then
  const logged = JSON.parse(records[0].message as string);
  expect(logged.info.context.parameters).toEqual([]);
  expect(logged.metaData).toEqual([{ dto: "item-0" }]);
});

it("should keep direct-call timeline parameters", () => {
  // Given
  const { ctx } = fixture(TestGalaContract);
  jest
    .spyOn(ctx.stub, "getFunctionAndParameters")
    .mockReturnValue({ fcn: "Submit", params: ["one", "two", "three"] });

  const instance = (ctx.logger as GalaLoggerInstanceImpl).instance;
  instance.level = "debug";
  const records: Record<string, unknown>[] = [];
  jest.spyOn(instance, "log").mockImplementation((record: unknown) => {
    records.push(record as unknown as Record<string, unknown>);
    return instance;
  });

  // When
  ctx.logger.logTimeline("Begin Transaction", "ctx", [{ dto: "item" }]);

  // Then
  const logged = JSON.parse(records[0].message as string);
  expect(logged.info.context.parameters).toEqual(["one", "two", "three"]);
});

it("should not build a timeline record when its level is disabled", () => {
  // Given
  const { ctx } = fixture(TestGalaContract);
  const instance = (ctx.logger as GalaLoggerInstanceImpl).instance;
  instance.level = "warn";
  const logSpy = jest.spyOn(instance, "log").mockImplementation(() => instance);

  // When
  ctx.logger.logTimeline("Begin Transaction", "ctx", [{ dto: "item" }]);

  // Then
  expect(logSpy).not.toHaveBeenCalled();
});

it("should build a timeline record when its level is enabled", () => {
  // Given
  const { ctx } = fixture(TestGalaContract);
  const instance = (ctx.logger as GalaLoggerInstanceImpl).instance;
  instance.level = "debug";
  const logSpy = jest.spyOn(instance, "log").mockImplementation(() => instance);

  // When
  ctx.logger.logTimeline("Begin Transaction", "ctx", [{ dto: "item" }]);

  // Then
  expect(logSpy).toHaveBeenCalled();
});

it("should record a valid wall-clock creation date", () => {
  // Given
  const before = Date.now();
  const { ctx } = fixture(TestGalaContract);
  const instance = (ctx.logger as GalaLoggerInstanceImpl).instance;
  instance.level = "debug";
  const records: Record<string, unknown>[] = [];
  jest.spyOn(instance, "log").mockImplementation((record: unknown) => {
    records.push(record as unknown as Record<string, unknown>);
    return instance;
  });

  // When
  ctx.logger.logTimeline("Begin Transaction", "ctx", [{ dto: "item" }]);

  // Then
  const after = Date.now();
  const logged = JSON.parse(records[0].message as string);
  const createdAt = new Date(logged.info.context.createdAt);
  expect(Number.isNaN(createdAt.getTime())).toBe(false);
  expect(createdAt.getTime()).toBeGreaterThanOrEqual(before);
  expect(createdAt.getTime()).toBeLessThanOrEqual(after);
});

it("should print a string error stack in readable output", () => {
  // Given
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding: string, callback: () => void) {
      chunks.push(chunk.toString());
      callback();
    }
  });
  const logger = winston.createLogger({
    level: "error",
    format: createReadableLogger().format,
    transports: [new winston.transports.Stream({ stream })]
  });

  // When
  logger.log({
    level: "error",
    message: "short",
    context: "ctx",
    stack: "Error: boom\n    at somewhere"
  });

  // Then
  const output = chunks.join("");
  expect(output).toContain("Error: boom");
  expect(output).toContain("at somewhere");
});

it("should keep a caller-controlled message on one readable line", () => {
  // Given
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding: string, callback: () => void) {
      chunks.push(chunk.toString());
      callback();
    }
  });
  const logger = winston.createLogger({
    level: "info",
    format: createReadableLogger().format,
    transports: [new winston.transports.Stream({ stream })]
  });

  // When
  logger.log({
    level: "info",
    message: "first line\n2026-01-01T00:00:00.000Z error [forged] fake record\u001b[2J",
    context: "ctx"
  });

  // Then
  const output = chunks.join("").replace(/\n$/, "");
  expect(output.split("\n")).toHaveLength(1);
  expect(output).toContain("first line\\x0a2026-01-01");
  expect(output).not.toContain("\u001b[2J");
});

describe("log redaction", () => {
  const alias = "client|5c806869e7fd0e2384461ce9";
  const ethAlias = "eth|36A2ea1bB2B92fBba8ECC1e0D9C5D2F0aF4E5C11";
  const publicKey = "02" + "ab".repeat(32);
  const base64Key = "Aj8vP2v1m0Qh2sXYf6kVbQ9u3+Wd1zE7r0Lq8NcTa5Yx";
  const txId = "f".repeat(64);

  const withEnv = <T>(env: Record<string, string | undefined>, run: () => T): T => {
    const saved = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
    Object.assign(process.env, env);
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key];
    }
    try {
      return run();
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  };

  const captureRecords = (logger: GalaLoggerInstanceImpl) => {
    logger.instance.level = "debug";
    const records: Record<string, unknown>[] = [];
    jest.spyOn(logger.instance, "log").mockImplementation((record: unknown) => {
      records.push(record as Record<string, unknown>);
      return logger.instance;
    });
    return records;
  };

  it("should be off by default", () => {
    // When
    const config = logRedactionConfig({});

    // Then
    expect(config.enabled).toBe(false);
    expect([...config.allowedFields]).toEqual(["dtoOperation", "dtoExpiresAt"]);
  });

  it("should read the allowlist from the environment", () => {
    // When
    const config = logRedactionConfig({
      LOG_REDACTION: "true",
      LOG_REDACTION_ALLOWED_FIELDS: "method, tokenClass ,"
    });

    // Then
    expect(config.enabled).toBe(true);
    expect([...config.allowedFields]).toEqual(["method", "tokenClass"]);
  });

  it("should keep the structure and allowed fields of a DTO and redact the rest", () => {
    // Given
    const metadata = [
      {
        dto: {
          dtoOperation: "op",
          to: alias,
          quantity: "10",
          tokenInstance: { collection: "GALA" },
          tags: ["a"]
        }
      }
    ];

    // When
    const redacted = redactFields(metadata, new Set(["dtoOperation"]));

    // Then
    expect(redacted).toEqual([
      {
        dto: {
          dtoOperation: "op",
          to: REDACTED,
          quantity: REDACTED,
          tokenInstance: { collection: REDACTED },
          tags: [REDACTED]
        }
      }
    ]);
  });

  it("should mask aliases, addresses, keys and signatures but keep transaction ids", () => {
    // Given
    const text =
      `Transfer from ${alias} to ${ethAlias} (0x36A2ea1bB2B92fBba8ECC1e0D9C5D2F0aF4E5C11), ` +
      `key ${publicKey}, base64 ${base64Key}, tx ${txId}`;

    // When
    const masked = maskIdentifiers(text);

    // Then
    expect(masked).toEqual(
      `Transfer from client|${REDACTED} to eth|${REDACTED} (0x${REDACTED}), ` +
        `key ${REDACTED}, base64 ${REDACTED}, tx ${txId}`
    );
  });

  it("should keep file paths in stack traces", () => {
    // Given
    const frame =
      "    at transfer (/Users/someone/IdeaProjects/gala/tools/sdk/chaincode/src/transfer/transferToken.ts:68:13)";

    // When
    const masked = maskIdentifiers(frame);

    // Then
    expect(masked).toEqual(frame);
  });

  it("should leave timeline records unchanged when redaction is off", () => {
    // Given
    const { ctx } = withEnv({ LOG_REDACTION: undefined }, () => fixture(TestGalaContract));
    const logger = withEnv({ LOG_REDACTION: undefined }, () => new GalaLoggerInstanceImpl(ctx));
    const records = captureRecords(logger);

    // When
    logger.logTimeline("Begin Transaction", "ctx", [{ dto: { to: alias } }]);

    // Then
    expect(JSON.parse(records[0].message as string).metaData).toEqual([{ dto: { to: alias } }]);
  });

  it("should redact timeline metadata, parameters and error text when redaction is on", () => {
    // Given
    const { ctx } = fixture(TestGalaContract);
    jest
      .spyOn(ctx.stub, "getFunctionAndParameters")
      .mockReturnValue({ fcn: "TestGalaContract:Transfer", params: [`{"to":"${alias}"}`] });
    const logger = withEnv(
      { LOG_REDACTION: "true", LOG_REDACTION_ALLOWED_FIELDS: undefined },
      () => new GalaLoggerInstanceImpl(ctx)
    );
    const records = captureRecords(logger);
    const error = new Error(`Insufficient balance for ${alias}`);

    // When
    logger.logTimeline("Failed Transaction", "ctx", [{ dtoOperation: "op", to: alias }], error);
    logger.warn(`Failed to transfer to ${alias}`);

    // Then
    const timeline = JSON.parse(records[0].message as string);
    expect(timeline.metaData).toEqual([{ dtoOperation: "op", to: REDACTED }]);
    expect(timeline.info.context.parameters).toEqual([`${REDACTED} (${`{"to":"${alias}"}`.length} chars)`]);
    expect(records[0].stack).toContain(`Insufficient balance for client|${REDACTED}`);
    expect(JSON.stringify(records)).not.toContain(alias);
    expect(records[1].message).toContain(`Failed to transfer to client|${REDACTED}`);
  });
});

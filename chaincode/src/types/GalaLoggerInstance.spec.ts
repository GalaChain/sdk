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
import { GalaLoggerInstanceImpl, createReadableLogger } from "./GalaLoggerInstance";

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

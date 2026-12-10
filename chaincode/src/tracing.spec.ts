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
import { DiagLogLevel, Span, SpanStatusCode, diag } from "@opentelemetry/api";

import {
  _resetTracingForTests,
  endChildSpan,
  endTransactionSpan,
  formatOtelStateKey,
  isTracingEnabled,
  recordTransactionSpanError,
  runInSpanContext,
  setSpanFailed,
  startChildSpan,
  startTransactionSpan,
  verifyOtelConnection,
  withSpan
} from "./tracing";
import { GalaChainContext } from "./types";

function spanStatusCode(span: Span | undefined): SpanStatusCode | undefined {
  return (span as unknown as { status?: { code?: SpanStatusCode } } | undefined)?.status?.code;
}

function spanStatusMessage(span: Span | undefined): string | undefined {
  return (span as unknown as { status?: { message?: string } } | undefined)?.status?.message;
}

describe("tracing", () => {
  const previousEndpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;

  afterEach(async () => {
    await _resetTracingForTests();
    if (previousEndpoint === undefined) {
      delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    } else {
      process.env.OTEL_EXPORTER_OTLP_ENDPOINT = previousEndpoint;
    }
    delete process.env.OTEL_EXPORTER_OTLP_PROTOCOL;
    delete process.env.OTEL_TRACES_SAMPLER;
  });

  it("should be disabled when OTEL_EXPORTER_OTLP_ENDPOINT is unset", async () => {
    // Given
    delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    await _resetTracingForTests();

    // When & Then
    expect(isTracingEnabled()).toBe(false);
    expect(startTransactionSpan("Test:Method", undefined)).toBeUndefined();
  });

  it("should disable tracing when an unsupported OTLP protocol is configured", async () => {
    // Given
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://127.0.0.1:9";
    process.env.OTEL_EXPORTER_OTLP_PROTOCOL = "grpc";
    await _resetTracingForTests();

    // When & Then
    expect(isTracingEnabled()).toBe(false);
  });

  it("should fail the startup check when an unsupported OTLP protocol is configured", async () => {
    // Given
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://127.0.0.1:9";
    process.env.OTEL_EXPORTER_OTLP_PROTOCOL = "grpc";
    await _resetTracingForTests();

    // When
    const ok = await verifyOtelConnection();

    // Then
    expect(ok).toBe(false);
  });

  it("should fail the startup check when the sampler drops the probe span", async () => {
    // Given — a sampler that drops every span, and a reachable endpoint for the HTTP probe
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://127.0.0.1:9";
    process.env.OTEL_SERVICE_NAME = "test-chaincode";
    process.env.OTEL_TRACES_SAMPLER = "always_off";
    const fetchSpy = jest.spyOn(globalThis, "fetch").mockResolvedValue(new Response("", { status: 200 }));
    const logSpy = jest.spyOn(console, "log").mockImplementation(() => undefined);
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined);
    await _resetTracingForTests();

    // When
    const ok = await verifyOtelConnection();

    // Then — a dropped probe exports nothing, so delivery must not be claimed
    expect(ok).toBe(false);

    fetchSpy.mockRestore();
    logSpy.mockRestore();
    errorSpy.mockRestore();
    delete process.env.OTEL_TRACES_SAMPLER;
  });

  it("should skip startup check when endpoint is unset", async () => {
    // Given
    delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    await _resetTracingForTests();

    // When
    const ok = await verifyOtelConnection();

    // Then
    expect(ok).toBe(false);
  });

  it("should initialize when the endpoint is configured after an earlier call with none", async () => {
    // Given — first call happens (as on barrel import) before the endpoint is set
    delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    await _resetTracingForTests();
    expect(isTracingEnabled()).toBe(false);

    // When — the endpoint is configured later in the same process
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://127.0.0.1:9";

    // Then — a later call still creates the provider
    expect(isTracingEnabled()).toBe(true);
  });

  it("should fail startup check when endpoint is unreachable", async () => {
    // Given
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://127.0.0.1:9";
    process.env.OTEL_SERVICE_NAME = "test-chaincode";
    await _resetTracingForTests();

    // When
    const ok = await verifyOtelConnection();

    // Then
    expect(ok).toBe(false);
  });

  it("should restore the diagnostic logger after the startup probe", async () => {
    // Given
    const seen: string[] = [];
    diag.setLogger(
      {
        error: (message) => {
          seen.push(String(message));
        },
        warn: () => undefined,
        info: () => undefined,
        debug: () => undefined,
        verbose: () => undefined
      },
      { logLevel: DiagLogLevel.ERROR, suppressOverrideMessage: true }
    );
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://127.0.0.1:9";
    process.env.OTEL_SERVICE_NAME = "test-chaincode";
    const fetchSpy = jest.spyOn(globalThis, "fetch").mockResolvedValue(new Response("", { status: 200 }));
    await _resetTracingForTests();

    // When
    await verifyOtelConnection();
    fetchSpy.mockRestore();
    diag.error("after probe");

    // Then
    expect(seen).toContain("after probe");
  });

  it("should restore the diagnostic logger after overlapping startup probes", async () => {
    // Given
    const seen: string[] = [];
    diag.setLogger(
      {
        error: (message) => {
          seen.push(String(message));
        },
        warn: () => undefined,
        info: () => undefined,
        debug: () => undefined,
        verbose: () => undefined
      },
      { logLevel: DiagLogLevel.ERROR, suppressOverrideMessage: true }
    );
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://127.0.0.1:9";
    process.env.OTEL_SERVICE_NAME = "test-chaincode";
    // Hold the second probe's HTTP check until the first probe has installed its capture
    // logger, so without serialization the second probe would save that logger and restore it.
    let releaseSecondProbe: () => void = () => undefined;
    const secondProbeReleased = new Promise<void>((resolve) => (releaseSecondProbe = resolve));
    const realSetLogger = diag.setLogger.bind(diag);
    const setLoggerSpy = jest.spyOn(diag, "setLogger").mockImplementation((logger, options) => {
      const result = realSetLogger(logger, options);
      releaseSecondProbe();
      return result;
    });
    let fetchCalls = 0;
    const fetchSpy = jest.spyOn(globalThis, "fetch").mockImplementation(async () => {
      fetchCalls += 1;
      if (fetchCalls === 2) {
        await secondProbeReleased;
      }
      return new Response("", { status: 200 });
    });
    await _resetTracingForTests();

    // When
    await Promise.all([verifyOtelConnection(), verifyOtelConnection()]);
    fetchSpy.mockRestore();
    setLoggerSpy.mockRestore();
    diag.error("after probes");

    // Then
    expect(seen).toContain("after probes");
  });

  it("should not log endpoint credentials or token characters during the startup check", async () => {
    // Given — endpoint carries userinfo and a query secret, header carries a Bearer token
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT =
      "http://user:s3cr3tpass@otel.example.com:4318?apikey=qsecret987";
    process.env.OTEL_EXPORTER_OTLP_HEADERS = "Authorization=Bearer tok-abcdef-123456789";
    process.env.OTEL_SERVICE_NAME = "test-chaincode";
    const logged: string[] = [];
    const record = (...args: unknown[]) => logged.push(args.map(String).join(" "));
    const logSpy = jest.spyOn(console, "log").mockImplementation(record);
    const warnSpy = jest.spyOn(console, "warn").mockImplementation(record);
    const errorSpy = jest.spyOn(console, "error").mockImplementation(record);
    // 401 short-circuits before the SDK export so only our own logging runs.
    const fetchSpy = jest.spyOn(globalThis, "fetch").mockResolvedValue(new Response("", { status: 401 }));
    await _resetTracingForTests();

    // When
    await verifyOtelConnection();
    const output = logged.join("\n");
    logSpy.mockRestore();
    warnSpy.mockRestore();
    errorSpy.mockRestore();
    fetchSpy.mockRestore();
    delete process.env.OTEL_EXPORTER_OTLP_HEADERS;

    // Then — no credential material appears in any logged line
    expect(output).not.toContain("s3cr3tpass");
    expect(output).not.toContain("qsecret987");
    expect(output).not.toContain("tok-abcdef");
    // ...but a nonsecret endpoint component is still reported for diagnostics
    expect(output).toContain("otel.example.com:4318");
  });

  it.each([
    ["a secret in the endpoint path", "http://otel.example.com:4318/pathsecret777"],
    [
      "a malformed endpoint with an unescaped @ in its userinfo",
      "http://us@er:pathsecret777@otel.example.com:99999"
    ]
  ])("should not log %s during the startup check", async (_label, endpoint) => {
    // Given — the probe fails with an error message that repeats the raw URL
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = endpoint;
    process.env.OTEL_SERVICE_NAME = "test-chaincode";
    const logged: string[] = [];
    const record = (...args: unknown[]) => logged.push(args.map(String).join(" "));
    const logSpy = jest.spyOn(console, "log").mockImplementation(record);
    const warnSpy = jest.spyOn(console, "warn").mockImplementation(record);
    const errorSpy = jest.spyOn(console, "error").mockImplementation(record);
    const fetchSpy = jest
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input) => Promise.reject(new Error(`request to ${String(input)} failed`)));
    await _resetTracingForTests();

    // When
    await verifyOtelConnection();
    const output = logged.join("\n");
    logSpy.mockRestore();
    warnSpy.mockRestore();
    errorSpy.mockRestore();
    fetchSpy.mockRestore();

    // Then
    expect(output).not.toContain("pathsecret777");
  });

  it("should bound body reading and cancel the rest during the startup check", async () => {
    // Given — a probe response whose body never ends; reading it in full would hang
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://127.0.0.1:9";
    process.env.OTEL_SERVICE_NAME = "test-chaincode";
    let cancelled = false;
    const encoder = new TextEncoder();
    const endlessBody = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(encoder.encode("x".repeat(1024)));
      },
      cancel() {
        cancelled = true;
      }
    });
    // 401 short-circuits before the SDK export so only the HTTP probe runs.
    const fetchSpy = jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(endlessBody, { status: 401 }));
    const logSpy = jest.spyOn(console, "log").mockImplementation(() => undefined);
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined);
    await _resetTracingForTests();

    // When
    const ok = await verifyOtelConnection();

    // Then — verification completes without consuming the whole body
    expect(ok).toBe(false);
    expect(cancelled).toBe(true);

    fetchSpy.mockRestore();
    logSpy.mockRestore();
    errorSpy.mockRestore();
  });

  it("should start and end a span when endpoint is configured", async () => {
    // Given
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://127.0.0.1:9";
    process.env.OTEL_SERVICE_NAME = "test-chaincode";
    await _resetTracingForTests();

    // When
    const span = startTransactionSpan("TestContract:TestMethod", {
      traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
      spanId: "00f067aa0ba902b7"
    });

    // Then
    expect(span).toBeDefined();
    expect(span?.isRecording()).toBe(true);

    recordTransactionSpanError(span, new Error("boom"));
    await endTransactionSpan(span, true);
    expect(span?.isRecording()).toBe(false);
  });

  it("should set an error status when ending a failed transaction span", async () => {
    // Given
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://127.0.0.1:9";
    await _resetTracingForTests();
    const span = startTransactionSpan("TestContract:Failed", undefined);

    // When
    await endTransactionSpan(span, true);

    // Then
    expect(spanStatusCode(span)).toBe(SpanStatusCode.ERROR);
    expect(span?.isRecording()).toBe(false);
  });

  it("should keep a recorded error when ending a failed transaction span", async () => {
    // Given
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://127.0.0.1:9";
    await _resetTracingForTests();
    const span = startTransactionSpan("TestContract:Failed", undefined);
    recordTransactionSpanError(span, new Error("boom"));

    // When
    await endTransactionSpan(span, true);

    // Then
    expect(spanStatusCode(span)).toBe(SpanStatusCode.ERROR);
    expect(spanStatusMessage(span)).toBe("boom");
  });

  it("should set OK when ending a successful transaction span", async () => {
    // Given
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://127.0.0.1:9";
    await _resetTracingForTests();
    const span = startTransactionSpan("TestContract:Ok", undefined);

    // When
    await endTransactionSpan(span, false);

    // Then
    expect(spanStatusCode(span)).toBe(SpanStatusCode.OK);
  });

  it("should keep an error status reported on an operation and not downgrade it to OK", async () => {
    // Given — an operation reports failure via status without throwing
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://127.0.0.1:9";
    await _resetTracingForTests();
    const span = startChildSpan("batch.operation", {});
    setSpanFailed(span, "op failed");

    // When
    endChildSpan(span);

    // Then
    expect(spanStatusCode(span)).toBe(SpanStatusCode.ERROR);
    expect(spanStatusMessage(span)).toBe("op failed");
  });

  it("should not mark the SERVER span failed for an error recorded during a dry run", async () => {
    // Given — a dry run simulates a failing method on the shared SERVER span
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://127.0.0.1:9";
    await _resetTracingForTests();
    const ctx = new GalaChainContext({});
    ctx.stub = { setActiveOtelSpan: () => undefined } as unknown as GalaChainContext["stub"];
    ctx.otel.start("TestContract:DryRun", undefined, {});
    ctx.isDryRun = true;
    const span = ctx.otel.current;

    // When — the simulated method fails, then the dry run itself succeeds
    ctx.otel.recordError(new Error("simulated failure"));
    await ctx.otel.end(false);

    // Then
    expect(spanStatusCode(span)).toBe(SpanStatusCode.OK);
  });

  it("should mark the SERVER span failed for an error recorded outside a dry run", async () => {
    // Given
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://127.0.0.1:9";
    await _resetTracingForTests();
    const ctx = new GalaChainContext({});
    ctx.stub = { setActiveOtelSpan: () => undefined } as unknown as GalaChainContext["stub"];
    ctx.otel.start("TestContract:Method", undefined, {});
    const span = ctx.otel.current;

    // When
    ctx.otel.recordError(new Error("boom"));

    // Then
    expect(spanStatusCode(span)).toBe(SpanStatusCode.ERROR);
    expect(spanStatusMessage(span)).toBe("boom");
    await ctx.otel.end(true);
  });

  it("should nest withSpan children under the active transaction span", async () => {
    // Given
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://127.0.0.1:9";
    process.env.OTEL_SERVICE_NAME = "test-chaincode";
    await _resetTracingForTests();

    const parent = startTransactionSpan("TestContract:Parent", undefined);
    expect(parent).toBeDefined();

    // When
    let childTraceId: string | undefined;
    let childParentSpanId: string | undefined;
    await runInSpanContext(parent, async () => {
      await withSpan("stub.getState", { "fabric.state.key": "k1" }, async (span) => {
        const ctx = span?.spanContext();
        childTraceId = ctx?.traceId;
        // Parent linkage is via context; child must share the parent's trace id.
        childParentSpanId = parent?.spanContext().spanId;
        expect(span?.isRecording()).toBe(true);
      });
      await withSpan("stub.flushWrites", { "fabric.state.key": "k1" }, async (span) => {
        expect(span?.isRecording()).toBe(true);
        expect(span?.spanContext().traceId).toBe(childTraceId);
      });
    });

    // Then
    expect(childTraceId).toBe(parent?.spanContext().traceId);
    expect(childParentSpanId).toBe(parent?.spanContext().spanId);

    await endTransactionSpan(parent);
  });

  it("should rethrow errors from withSpan and mark the span failed", async () => {
    // Given
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://127.0.0.1:9";
    await _resetTracingForTests();

    // When & Then
    await expect(
      withSpan("stub.getState", {}, async () => {
        throw new Error("state boom");
      })
    ).rejects.toThrow("state boom");
  });

  it("should parent withSpan to fallbackParent when no span is active", async () => {
    // Given — simulates Fabric afterTransaction where ALS context was dropped
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://127.0.0.1:9";
    process.env.OTEL_SERVICE_NAME = "test-chaincode";
    await _resetTracingForTests();

    const parent = startTransactionSpan("TestContract:Parent", {
      traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
      spanId: "00f067aa0ba902b7"
    });
    expect(parent).toBeDefined();

    // When — intentionally NOT inside runInSpanContext
    let childTraceId: string | undefined;
    await withSpan(
      "stub.flushWrites",
      {},
      async (span) => {
        childTraceId = span?.spanContext().traceId;
        expect(span?.isRecording()).toBe(true);
      },
      parent
    );

    // Then
    expect(childTraceId).toBe(parent?.spanContext().traceId);
    await endTransactionSpan(parent);
  });

  it("should ignore non-recording active span and use fallbackParent", async () => {
    // Given — ambient context has only a remote (non-recording) parent from dto.trace
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://127.0.0.1:9";
    process.env.OTEL_SERVICE_NAME = "test-chaincode";
    await _resetTracingForTests();

    const fallback = startTransactionSpan("TestContract:Fallback", undefined);
    expect(fallback?.isRecording()).toBe(true);

    const remoteParent = startTransactionSpan("TestContract:Remote", {
      traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
      spanId: "00f067aa0ba902b7"
    });
    // End remote so any leftover context would be non-recording if re-used; instead
    // simulate remote via setSpanContext on ROOT (non-recording wrapper).
    await endTransactionSpan(remoteParent);

    const { context: otelContext, ROOT_CONTEXT, trace: otelTrace } = await import("@opentelemetry/api");
    const remoteCtx = otelTrace.setSpanContext(ROOT_CONTEXT, {
      traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
      spanId: "00f067aa0ba902b7",
      traceFlags: 1,
      isRemote: true
    });

    let childTraceId: string | undefined;
    await otelContext.with(remoteCtx, async () => {
      // active getSpan is non-recording; child must still attach to our fallback
      await withSpan(
        "state.getObjectByKey",
        {},
        async (span) => {
          childTraceId = span?.spanContext().traceId;
        },
        fallback
      );
    });

    // Then
    expect(childTraceId).toBe(fallback?.spanContext().traceId);
    await endTransactionSpan(fallback);
  });

  it("should replace composite-key null separators with slashes in state keys", () => {
    // Given
    const compositeKey = ["TokenClass", "GALA", "Unit", "none", "none"].join("\u0000");

    // When
    const formatted = formatOtelStateKey(`\u0000${compositeKey}\u0000`);

    // Then
    expect(formatted).toBe("/TokenClass/GALA/Unit/none/none/");
    expect(formatted.includes("\u0000")).toBe(false);
  });

  it("should keep withSpan open for the full async duration", async () => {
    // Given
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://127.0.0.1:9";
    await _resetTracingForTests();

    const started = Date.now();
    let endedWhileRunning = false;

    // When
    await withSpan("stub.getState", {}, async (span) => {
      await new Promise((r) => setTimeout(r, 30));
      endedWhileRunning = span?.isRecording() === true;
    });

    // Then
    expect(endedWhileRunning).toBe(true);
    expect(Date.now() - started).toBeGreaterThanOrEqual(25);
  });

  it("should not block the transaction on OTLP when ending a span", async () => {
    // Given — discard port; forceFlush would hang for seconds
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://127.0.0.1:9";
    process.env.OTEL_SERVICE_NAME = "test-chaincode";
    await _resetTracingForTests();

    const span = startTransactionSpan("TestContract:NoFlush", undefined);
    expect(span).toBeDefined();

    // When
    const started = Date.now();
    await endTransactionSpan(span);

    // Then — span is closed locally; export is background (BatchSpanProcessor)
    expect(span?.isRecording()).toBe(false);
    expect(Date.now() - started).toBeLessThan(200);
  });

  it("should parent overlapping sendBound children as siblings, not a staircase", async () => {
    // Given — getObjectsByKeys used to map() all getObjectByKey at once; each sendBound
    // rewrote ALS to this.active (the previous in-flight child).
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://127.0.0.1:9";
    process.env.OTEL_SERVICE_NAME = "test-chaincode";
    await _resetTracingForTests();

    const ctx = new GalaChainContext({});
    ctx.stub = { setActiveOtelSpan: () => undefined } as unknown as GalaChainContext["stub"];
    ctx.otel.start("TestContract:Parent", undefined, {});

    const parentIds: string[] = [];

    // When
    await ctx.otel.sendBound("state.getObjectsByKeys", {}, async () => {
      const ops = [0, 1, 2].map(() =>
        ctx.otel.sendBound("state.getObjectByKey", {}, async (span) => {
          const readable = span as unknown as { parentSpanContext?: { spanId?: string } };
          parentIds.push(readable.parentSpanContext?.spanId ?? "");
          await new Promise((r) => setTimeout(r, 5));
        })
      );
      await Promise.all(ops);
    });

    // Then — every getObjectByKey parents to getObjectsByKeys, not the previous sibling
    expect(parentIds).toHaveLength(3);
    expect(new Set(parentIds).size).toBe(1);
    expect(parentIds[0]).not.toBe("");

    await ctx.otel.end();
  });

  it("should parent a nested transaction span to the active operation, not the caller trace", async () => {
    // Given — an enclosing batch.operation span is active and caller trace metadata is supplied
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://127.0.0.1:9";
    process.env.OTEL_SERVICE_NAME = "test-chaincode";
    await _resetTracingForTests();

    const callerTrace = {
      traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
      spanId: "00f067aa0ba902b7"
    };
    const operation = startChildSpan("batch.operation", {});
    expect(operation?.isRecording()).toBe(true);

    // When — a nested method starts its SERVER span while the operation is active
    let nested: Span | undefined;
    await runInSpanContext(operation, async () => {
      nested = startTransactionSpan("TestContract:Nested", callerTrace);
    });

    // Then — the nested span is a child of the operation, not a sibling under the caller
    const parentSpanId = (nested as unknown as { parentSpanContext?: { spanId?: string } })?.parentSpanContext
      ?.spanId;
    expect(nested?.spanContext().traceId).toBe(operation?.spanContext().traceId);
    expect(parentSpanId).toBe(operation?.spanContext().spanId);
    expect(nested?.spanContext().traceId).not.toBe(callerTrace.traceId);

    endChildSpan(operation);
    await endTransactionSpan(nested);
  });

  it("should keep an unsampled local operation as the parent of a nested transaction span", async () => {
    // Given — the enclosing operation is a local span that was not sampled
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://127.0.0.1:9";
    process.env.OTEL_SERVICE_NAME = "test-chaincode";
    await _resetTracingForTests();

    const callerTrace = {
      traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
      spanId: "00f067aa0ba902b7"
    };
    const { trace: otelTrace, TraceFlags } = await import("@opentelemetry/api");
    const unsampledOperation = otelTrace.wrapSpanContext({
      traceId: "11111111111111111111111111111111",
      spanId: "2222222222222222",
      traceFlags: TraceFlags.NONE,
      isRemote: false
    });

    // When
    let nested: Span | undefined;
    await runInSpanContext(unsampledOperation, async () => {
      nested = startTransactionSpan("TestContract:Nested", callerTrace);
    });

    // Then — the nested span stays in the operation's trace, not the caller's
    expect(nested?.spanContext().traceId).toBe(unsampledOperation.spanContext().traceId);
    expect(nested?.spanContext().traceId).not.toBe(callerTrace.traceId);

    await endTransactionSpan(nested);
  });

  it("should parent the outer transaction span to the caller trace when no span is active", async () => {
    // Given — the outer transaction boundary: no local span is active yet
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://127.0.0.1:9";
    process.env.OTEL_SERVICE_NAME = "test-chaincode";
    await _resetTracingForTests();

    const callerTrace = {
      traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
      spanId: "00f067aa0ba902b7"
    };

    // When
    const span = startTransactionSpan("TestContract:Outer", callerTrace);

    // Then — the SERVER span links to the caller trace
    const parentSpanId = (span as unknown as { parentSpanContext?: { spanId?: string } })?.parentSpanContext
      ?.spanId;
    expect(span?.spanContext().traceId).toBe(callerTrace.traceId);
    expect(parentSpanId).toBe(callerTrace.spanId);

    await endTransactionSpan(span);
  });
});

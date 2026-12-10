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
import { OtelTraceContext } from "@gala-chain/api";
import {
  Attributes,
  DiagLogLevel,
  DiagLogger,
  ROOT_CONTEXT,
  Span,
  SpanKind,
  SpanStatusCode,
  TraceFlags,
  context,
  diag,
  isSpanContextValid,
  trace
} from "@opentelemetry/api";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { BatchSpanProcessor, NodeTracerProvider } from "@opentelemetry/sdk-trace-node";
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from "@opentelemetry/semantic-conventions";

const OTEL_DIAG_GLOBAL_KEY = Symbol.for("opentelemetry.js.api.1");

function registeredDiagLogger(): DiagLogger | undefined {
  const api = (globalThis as Record<symbol, { diag?: DiagLogger } | undefined>)[OTEL_DIAG_GLOBAL_KEY];
  return api?.diag;
}

function restoreDiagLogger(previousLogger: DiagLogger | undefined): void {
  if (previousLogger) {
    diag.setLogger(previousLogger, { logLevel: DiagLogLevel.ALL, suppressOverrideMessage: true });
    return;
  }

  diag.disable();
}

const TRACER_NAME = "gala-chaincode";
const TRACE_ID_RE = /^[0-9a-f]{32}$/i;
const SPAN_ID_RE = /^[0-9a-f]{16}$/i;
const LOG_PREFIX = "[otel]";

// Only an HTTP/protobuf exporter is wired up below. OTEL_EXPORTER_OTLP_PROTOCOL also
// accepts "grpc" and "http/json" by convention, but selecting either here would still
// build this same exporter, silently sending traces with a different wire format than
// the one requested.
const SUPPORTED_OTLP_PROTOCOL = "http/protobuf";

let provider: NodeTracerProvider | undefined;
let initAttempted = false;
// True only when `provider` is the tracer provider the global OTEL API resolves to.
// When another provider was already registered, our duplicate registration is ignored,
// so spans created through the global API would not reach this provider's exporter.
let registeredAsGlobalProvider = false;

/**
 * Reports whether `candidate` is the tracer provider the global OpenTelemetry API
 * currently delegates to. Used to detect a registration conflict: if the host already
 * registered a provider, our registration is a no-op and the global keeps delegating
 * elsewhere.
 */
function isGlobalTracerProvider(candidate: NodeTracerProvider): boolean {
  const globalProvider = trace.getTracerProvider() as { getDelegate?: () => unknown };
  const active =
    typeof globalProvider.getDelegate === "function" ? globalProvider.getDelegate() : globalProvider;
  return active === candidate;
}

/**
 * Returns an error message when OTEL_EXPORTER_OTLP_PROTOCOL requests a protocol other
 * than the one this module implements, or undefined when the value is unset or already
 * matches it.
 */
function unsupportedOtlpProtocolMessage(): string | undefined {
  const protocol = process.env.OTEL_EXPORTER_OTLP_PROTOCOL;
  if (!protocol || protocol === SUPPORTED_OTLP_PROTOCOL) {
    return undefined;
  }
  return (
    `OTEL_EXPORTER_OTLP_PROTOCOL=${protocol} is not supported; only "${SUPPORTED_OTLP_PROTOCOL}" ` +
    `(HTTP/protobuf) is implemented`
  );
}

function tracesUrl(endpoint: string): string {
  const trimmed = endpoint.replace(/\/$/, "");
  return /\/v1\/traces$/i.test(trimmed) ? trimmed : `${trimmed}/v1/traces`;
}

const INVALID_ENDPOINT_LABEL = "<invalid endpoint>";

/**
 * Build a log-safe form of an endpoint URL: scheme, host and port only. Userinfo,
 * path, query and fragment can all carry credentials, so none of them are logged.
 * An unparseable value gets a fixed label instead of a partial redaction.
 */
function redactEndpoint(endpoint: string): string {
  try {
    const url = new URL(endpoint);
    return `${url.protocol}//${url.host}`;
  } catch {
    return INVALID_ENDPOINT_LABEL;
  }
}

/** Replace any raw endpoint text inside an error message with its log-safe form. */
function redactEndpointsIn(message: string, endpoints: (string | undefined)[]): string {
  return endpoints.reduce<string>(
    (text, endpoint) => (endpoint ? text.split(endpoint).join(redactEndpoint(endpoint)) : text),
    message
  );
}

function createTraceExporter(endpoint: string): OTLPTraceExporter {
  // Pass url/headers explicitly so the exporter matches our probe parsing.
  // Relying on the exporter's own env parsing can disagree (quotes, commas).
  return new OTLPTraceExporter({
    url: tracesUrl(endpoint),
    headers: parseOtelHeaders(process.env.OTEL_EXPORTER_OTLP_HEADERS)
  });
}

/**
 * Starts the OTEL tracer when `OTEL_EXPORTER_OTLP_ENDPOINT` is set.
 * Config from standard OTEL_* env vars:
 *   OTEL_EXPORTER_OTLP_ENDPOINT
 *   OTEL_EXPORTER_OTLP_PROTOCOL
 *   OTEL_EXPORTER_OTLP_HEADERS
 *   OTEL_SERVICE_NAME
 *   OTEL_SERVICE_VERSION
 */
export function initTracing(): void {
  if (initAttempted) {
    return;
  }

  const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  if (!endpoint) {
    // Do not latch when no endpoint is configured yet: the barrel calls this on
    // import, so an endpoint set later in the same process must still initialize.
    return;
  }

  initAttempted = true;

  const protocolError = unsupportedOtlpProtocolMessage();
  if (protocolError) {
    console.error(`${LOG_PREFIX} Tracer init failed; tracing disabled: ${protocolError}`);
    return;
  }

  const serviceName = process.env.OTEL_SERVICE_NAME ?? "gala-chaincode";
  const serviceVersion = process.env.OTEL_SERVICE_VERSION;

  try {
    provider = new NodeTracerProvider({
      resource: resourceFromAttributes({
        [ATTR_SERVICE_NAME]: serviceName,
        ...(serviceVersion ? { [ATTR_SERVICE_VERSION]: serviceVersion } : {})
      }),
      // Startup/shutdown flush cap (default is 30s). Tx path does not forceFlush.
      forceFlushTimeoutMillis: 1000,
      spanProcessors: [
        // Queue on span.end — do not use SimpleSpanProcessor (export runs inline).
        new BatchSpanProcessor(createTraceExporter(endpoint), {
          maxQueueSize: 2048,
          maxExportBatchSize: 512,
          scheduledDelayMillis: 5000,
          exportTimeoutMillis: 5000
        })
      ]
    });

    provider.register();
    registeredAsGlobalProvider = isGlobalTracerProvider(provider);
    if (!registeredAsGlobalProvider) {
      console.warn(
        `${LOG_PREFIX} Another tracer provider is already registered; spans created through the ` +
          `OpenTelemetry API will not be exported by this configuration`
      );
    }
    console.log(
      `${LOG_PREFIX} Tracer initialized (endpoint=${redactEndpoint(endpoint)}, service=${serviceName}` +
        `${serviceVersion ? `, version=${serviceVersion}` : ""})`
    );
  } catch (err) {
    provider = undefined;
    const raw = err instanceof Error ? err.message : String(err);
    const message = redactEndpointsIn(raw, [endpoint, tracesUrl(endpoint)]);
    console.error(`${LOG_PREFIX} Tracer init failed; tracing disabled: ${message}`);
  }
}

export function isTracingEnabled(): boolean {
  initTracing();
  return provider !== undefined;
}

/**
 * A span started in this process is the right parent even when it is not sampled, so a
 * nested call keeps its place and sampling decision. A remote span context (the caller
 * trace from dto.trace) is not, since children would link to another service's span id.
 */
function isLocalParent(span: Span | undefined): span is Span {
  if (!span) {
    return false;
  }
  if (span.isRecording()) {
    return true;
  }
  const spanContext = span.spanContext();
  return isSpanContextValid(spanContext) && !spanContext.isRemote;
}

function isValidParentTrace(traceCtx: OtelTraceContext): boolean {
  return TRACE_ID_RE.test(traceCtx.traceId) && SPAN_ID_RE.test(traceCtx.spanId);
}

/**
 * Resolves the parent context for a SERVER span. Keeps a recording ambient span
 * (a nested call under an enclosing batch.operation) as the parent; falls back to
 * the caller trace only at the outer transaction boundary, where no local span is
 * recording yet.
 */
function resolveTransactionParentContext(parent: OtelTraceContext | undefined) {
  const activeCtx = context.active();
  if (isLocalParent(trace.getSpan(activeCtx))) {
    return activeCtx;
  }
  if (parent && isValidParentTrace(parent)) {
    return trace.setSpanContext(ROOT_CONTEXT, {
      traceId: parent.traceId.toLowerCase(),
      spanId: parent.spanId.toLowerCase(),
      traceFlags: TraceFlags.SAMPLED,
      isRemote: true
    });
  }
  return activeCtx;
}

/**
 * Starts a SERVER span for a chaincode method, optionally as a child of dto.trace.
 *
 * A recording ambient span (for example an enclosing batch.operation) takes
 * precedence over the caller trace: a nested call stays a child of the operation
 * that dispatched it. The caller trace is used only at the outer transaction
 * boundary, where no local span is active yet.
 */
export function startTransactionSpan(
  name: string,
  parent: OtelTraceContext | undefined,
  attributes: Attributes = {}
): Span | undefined {
  try {
    if (!isTracingEnabled()) {
      return undefined;
    }

    const parentCtx = resolveTransactionParentContext(parent);

    return trace.getTracer(TRACER_NAME).startSpan(
      name,
      {
        kind: SpanKind.SERVER,
        attributes
      },
      parentCtx
    );
  } catch {
    return undefined;
  }
}

export function recordTransactionSpanError(span: Span | undefined, err: unknown): void {
  if (!span) {
    return;
  }

  try {
    const error = err instanceof Error ? err : new Error(String(err));
    span.recordException(error);
    span.setStatus({ code: SpanStatusCode.ERROR, message: error.message });
  } catch {
    // Never fail a chaincode transaction because of telemetry.
  }
}

/**
 * Reads the status already set on a span. The writable `Span` type does not
 * expose it, so read it defensively from the SDK span implementation.
 */
function hasErrorStatus(span: Span): boolean {
  const status = (span as { status?: { code?: SpanStatusCode } }).status;
  return status?.code === SpanStatusCode.ERROR;
}

/**
 * Marks a span as failed from an application response outcome (no thrown error).
 * Used where a handler reports failure by returning an error response rather than
 * throwing, so the span status matches the outcome.
 */
export function setSpanFailed(span: Span | undefined, message?: string): void {
  if (!span) {
    return;
  }

  try {
    if (span.isRecording()) {
      span.setStatus({ code: SpanStatusCode.ERROR, ...(message ? { message } : {}) });
    }
  } catch {
    // Never fail a chaincode transaction because of telemetry.
  }
}

/**
 * Runs `fn` with `span` as the active OTEL context so child spans nest under it.
 * Uses ROOT_CONTEXT as the base so a stale ambient span cannot become the parent.
 */
export async function runInSpanContext<T>(span: Span | undefined, fn: () => Promise<T>): Promise<T> {
  if (!span) {
    return fn();
  }
  return context.with(trace.setSpan(ROOT_CONTEXT, span), fn);
}

/**
 * Resolves the parent for a child span.
 * 1. Prefer a *recording* active span (real nesting; safe under concurrent async).
 * 2. Else use explicit fallback (survives Fabric ALS drops).
 * 3. Ignore non-recording active spans (e.g. remote dto.trace) — those caused
 *    "Missing Parent Spans" when children linked to another service's span id.
 */
function resolveParentSpan(fallback?: Span): Span | undefined {
  const active = trace.getSpan(context.active());
  if (isLocalParent(active)) {
    return active;
  }
  return fallback ?? active;
}

/**
 * Starts an INTERNAL child span under the active context, or `fallbackParent` when
 * no span is active (common after Fabric lifecycle boundaries).
 * No-op when tracing is disabled.
 */
export function startChildSpan(
  name: string,
  attributes: Attributes = {},
  fallbackParent?: Span
): Span | undefined {
  try {
    if (!isTracingEnabled()) {
      return undefined;
    }

    const parent = resolveParentSpan(fallbackParent);
    const parentCtx = parent ? trace.setSpan(ROOT_CONTEXT, parent) : context.active();

    return trace.getTracer(TRACER_NAME).startSpan(
      name,
      {
        kind: SpanKind.INTERNAL,
        attributes
      },
      parentCtx
    );
  } catch {
    return undefined;
  }
}

export function endChildSpan(span: Span | undefined, err?: unknown): void {
  if (!span) {
    return;
  }

  try {
    if (err !== undefined) {
      recordTransactionSpanError(span, err);
    } else if (span.isRecording() && !hasErrorStatus(span)) {
      // Keep an error status already reported by the operation; do not downgrade to OK.
      span.setStatus({ code: SpanStatusCode.OK });
    }

    span.end();
  } catch {
    // Never fail a chaincode transaction because of telemetry.
  }
}

/**
 * Times an async operation as an INTERNAL child span. Never swallows errors from `fn`.
 * Pass `fallbackParent` (EVALUATE/SERVER) so parenting survives lost ALS context.
 * Export is not awaited — BatchSpanProcessor sends in the background.
 */
export async function withSpan<T>(
  name: string,
  attributes: Attributes,
  fn: (span: Span | undefined) => Promise<T>,
  fallbackParent?: Span
): Promise<T> {
  const span = startChildSpan(name, attributes, fallbackParent);
  try {
    // Promise.resolve ensures we wait for thenables even if context.with's
    // return type is not inferred as Promise (avoids ending the span too early).
    const result = await Promise.resolve(
      span ? context.with(trace.setSpan(ROOT_CONTEXT, span), () => fn(span)) : fn(span)
    );
    endChildSpan(span);
    return result;
  } catch (err) {
    endChildSpan(span, err);
    throw err;
  }
}

/**
 * Times a sync operation as an INTERNAL child span. Never swallows errors.
 */
export function withSpanSync<T>(
  name: string,
  attributes: Attributes,
  fn: (span: Span | undefined) => T,
  fallbackParent?: Span
): T {
  const span = startChildSpan(name, attributes, fallbackParent);
  try {
    const result = span ? context.with(trace.setSpan(ROOT_CONTEXT, span), () => fn(span)) : fn(span);
    endChildSpan(span);
    return result;
  } catch (err) {
    endChildSpan(span, err);
    throw err;
  }
}

const ATTR_MAX_LEN = 256;

/** Truncate long attribute values for OTEL. */
export function truncateOtelAttr(value: string, maxLen = ATTR_MAX_LEN): string {
  return value.length > maxLen ? `${value.slice(0, maxLen - 1)}…` : value;
}

/**
 * Format a Fabric state key for span attributes: composite-key `\u0000` separators
 * become `/` so keys are readable in trace UIs.
 */
export function formatOtelStateKey(key: string, maxLen = ATTR_MAX_LEN): string {
  // split/join avoids a control-char regex (eslint no-control-regex).
  return truncateOtelAttr(key.split("\0").join("/"), maxLen);
}

/**
 * Ends the SERVER span. Export is left to BatchSpanProcessor (background).
 * Do not forceFlush here — a down OTEL endpoint must not block the transaction.
 * Pass `failed` when the transaction already recorded an error status.
 */
export async function endTransactionSpan(span: Span | undefined, failed = false): Promise<void> {
  if (!span) {
    return;
  }

  try {
    if (span.isRecording() && !hasErrorStatus(span)) {
      // Set the status from the outcome; keep any error already recorded on the span.
      span.setStatus({ code: failed ? SpanStatusCode.ERROR : SpanStatusCode.OK });
    }

    span.end();
  } catch {
    // Never fail a chaincode transaction because of telemetry.
  }
}

function stripWrappingQuotes(value: string): string {
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1);
  }
  return value;
}

function parseOtelHeaders(raw: string | undefined): Record<string, string> {
  if (!raw) {
    return {};
  }

  const headers: Record<string, string> = {};
  for (const part of raw.split(",")) {
    const idx = part.indexOf("=");
    if (idx <= 0) {
      continue;
    }
    const key = part.slice(0, idx).trim();
    let value = part.slice(idx + 1).trim();
    value = stripWrappingQuotes(value);
    try {
      value = decodeURIComponent(value);
    } catch {
      // keep raw value if not URI-encoded
    }
    value = stripWrappingQuotes(value);
    if (key) {
      headers[key] = value;
    }
  }
  return headers;
}

/** Safe summary for logs — never prints secrets. */
function describeAuthHeaders(headers: Record<string, string>): string {
  const keys = Object.keys(headers);
  if (!keys.length) {
    return "headers=(none) — OTEL_EXPORTER_OTLP_HEADERS is unset or unparseable";
  }

  const parts = keys.map((key) => {
    const value = headers[key] ?? "";
    if (key.toLowerCase() === "authorization") {
      const bearer = /^Bearer\s+(\S+)/i.exec(value);
      if (bearer) {
        // Report only that a Bearer token is configured — never any token characters.
        return `${key}=Bearer (configured, len=${bearer[1].length})`;
      }
      if (!value) {
        return `${key}=(empty)`;
      }
      return `${key}=(non-Bearer, len=${value.length}, startsWithQuote=${
        value.startsWith('"') || value.startsWith("'")
      })`;
    }
    return `${key}=(len=${value.length})`;
  });

  return `headers=[${parts.join(", ")}]`;
}

/**
 * Reads at most `maxLen` characters of the response body for a log preview, then
 * cancels the rest. Bounding the read keeps a stalled or oversized body from
 * holding startup verification open or buffering unbounded memory; the active
 * fetch deadline still aborts a body that stalls before the first chunk arrives.
 */
async function readBodyPreview(response: Response, maxLen = 300): Promise<string> {
  const body = response.body;
  if (!body) {
    return "(empty body)";
  }

  const reader = body.getReader();
  const decoder = new TextDecoder();
  let preview = "";
  try {
    while (preview.length <= maxLen) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (value) {
        preview += decoder.decode(value, { stream: true });
      }
    }
    preview += decoder.decode();
  } catch {
    return "(unreadable body)";
  } finally {
    // Discard any body we did not read so a large or stalled response is not buffered.
    await reader.cancel().catch(() => undefined);
  }

  const compact = preview.replace(/\s+/g, " ").trim();
  if (!compact) {
    return "(empty body)";
  }
  return compact.length > maxLen ? `${compact.slice(0, maxLen)}…` : compact;
}

// The check swaps the global diagnostic logger while it runs, so overlapping checks would
// restore each other's capture logger. Calls are queued so each one runs alone.
let verificationQueue: Promise<unknown> = Promise.resolve();

/**
 * Verifies the OTLP endpoint is reachable and that a probe span can be exported.
 * Intended for chaincode startup and local `otel:verify` runs. Never throws.
 * Overlapping calls run one after another.
 */
export function verifyOtelConnection(): Promise<boolean> {
  const run = verificationQueue.then(runOtelConnectionCheck);
  verificationQueue = run.catch(() => undefined);
  return run;
}

async function runOtelConnectionCheck(): Promise<boolean> {
  initTracing();

  const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  if (!endpoint) {
    console.log(`${LOG_PREFIX} Startup check skipped: OTEL_EXPORTER_OTLP_ENDPOINT is not set`);
    return false;
  }

  const protocolError = unsupportedOtlpProtocolMessage();
  if (protocolError) {
    console.error(`${LOG_PREFIX} Startup check FAILED: ${protocolError}`);
    return false;
  }

  if (!provider) {
    console.log(`${LOG_PREFIX} Startup check skipped: tracer failed to initialize`);
    return false;
  }

  const serviceName = process.env.OTEL_SERVICE_NAME ?? "gala-chaincode";
  const serviceVersion = process.env.OTEL_SERVICE_VERSION;
  const protocol = process.env.OTEL_EXPORTER_OTLP_PROTOCOL ?? "(default)";
  const rawHeadersEnv = process.env.OTEL_EXPORTER_OTLP_HEADERS;
  const headers = parseOtelHeaders(rawHeadersEnv);
  const url = tracesUrl(endpoint);
  const safeEndpoint = redactEndpoint(endpoint);
  const safeUrl = redactEndpoint(url);

  console.log(
    `${LOG_PREFIX} Startup check config: endpoint=${safeEndpoint}, tracesUrl=${safeUrl}, ` +
      `protocol=${protocol}, service=${serviceName}` +
      `${serviceVersion ? `, version=${serviceVersion}` : ""}, ` +
      `${describeAuthHeaders(headers)}, ` +
      `rawHeadersSet=${rawHeadersEnv ? "yes" : "no"}, rawHeadersLen=${rawHeadersEnv?.length ?? 0}`
  );

  if (rawHeadersEnv && /Authorization\s*=\s*["']Bearer/i.test(rawHeadersEnv)) {
    console.warn(
      `${LOG_PREFIX} Hint: OTEL_EXPORTER_OTLP_HEADERS looks quoted around the Bearer value. ` +
        `Prefer: OTEL_EXPORTER_OTLP_HEADERS=Authorization=Bearer <token> ` +
        `(or quote the whole env value, not only the token)`
    );
  }

  // 1) HTTP reachability (clearer errors than the exporter alone)
  const controller = new AbortController();
  // Keep the deadline active through body reading so a stalled body cannot hold
  // verification open past the timeout; clear it in finally.
  const timeout = setTimeout(() => controller.abort(), 8_000);
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-protobuf",
        ...headers
      },
      // Empty body: we only care that TLS/DNS/auth/network work.
      body: new Uint8Array(),
      signal: controller.signal
    });
    const bodyPreview = await readBodyPreview(response);
    const wwwAuth = response.headers.get("www-authenticate");
    console.log(
      `${LOG_PREFIX} HTTP probe response: ${response.status} ${response.statusText}` +
        `${wwwAuth ? `, www-authenticate=${wwwAuth}` : ""}, body=${bodyPreview}`
    );

    if (response.status === 401 || response.status === 403) {
      console.error(
        `${LOG_PREFIX} Startup check FAILED (auth): HTTP ${response.status}. ` +
          `Check OTEL_EXPORTER_OTLP_HEADERS. ${describeAuthHeaders(headers)}`
      );
      return false;
    }
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    const message = redactEndpointsIn(raw, [endpoint, url]);
    console.error(`${LOG_PREFIX} Startup check FAILED (HTTP reachability): ${message}`);
    return false;
  } finally {
    clearTimeout(timeout);
  }

  // 2) Real OTLP export via the SDK
  const exportErrors: string[] = [];
  const previousLogger = registeredDiagLogger();
  diag.setLogger(
    {
      error: (message, ...args) => {
        exportErrors.push([message, ...args].map(String).join(" "));
      },
      warn: () => undefined,
      info: () => undefined,
      debug: () => undefined,
      verbose: () => undefined
    },
    { logLevel: DiagLogLevel.ERROR, suppressOverrideMessage: true }
  );

  try {
    // Create the probe through the same provider we flush below. Using the global API
    // here could create the span on a different provider than the one forceFlush drains,
    // letting an empty flush report success.
    const span = provider.getTracer(TRACER_NAME).startSpan("otel.startup.probe", {
      kind: SpanKind.INTERNAL,
      attributes: { "otel.probe": true }
    });
    const { traceId, spanId } = span.spanContext();
    console.log(
      `${LOG_PREFIX} Probe span: name=otel.startup.probe, trace_id=${traceId}, span_id=${spanId}, ` +
        `service=${serviceName}`
    );

    if (!span.isRecording()) {
      // A sampler dropped the probe, so nothing is exported. A flush with no span to send
      // cannot confirm the destination received anything; do not report success.
      span.end();
      console.error(
        `${LOG_PREFIX} Startup check FAILED (probe not recorded): the configured sampler dropped ` +
          `the probe span, so export to ${safeUrl} cannot be confirmed. ` +
          `trace_id=${traceId}, span_id=${spanId}`
      );
      return false;
    }

    span.setStatus({ code: SpanStatusCode.OK });
    span.end();
    await provider.forceFlush();

    if (exportErrors.length) {
      console.error(
        `${LOG_PREFIX} Startup check FAILED (export): ${exportErrors.join("; ")}. ` +
          `trace_id=${traceId}, span_id=${spanId}, ${describeAuthHeaders(headers)}, tracesUrl=${safeUrl}`
      );
      return false;
    }

    console.log(
      `${LOG_PREFIX} Startup check OK: probe span exported to ${safeUrl} ` +
        `(search by trace_id=${traceId} or span name otel.startup.probe / service=${serviceName})`
    );
    if (!registeredAsGlobalProvider) {
      console.warn(
        `${LOG_PREFIX} Note: the probe was exported through the configured provider directly, but ` +
          `another tracer provider is registered globally, so spans created during transactions may ` +
          `be exported elsewhere`
      );
    }
    return true;
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    const message = redactEndpointsIn(raw, [endpoint, url]);
    console.error(
      `${LOG_PREFIX} Startup check FAILED (export): ${message}. ` +
        `${describeAuthHeaders(headers)}, tracesUrl=${safeUrl}`
    );
    return false;
  } finally {
    restoreDiagLogger(previousLogger);
  }
}

/** @internal test helper */
export async function _resetTracingForTests(): Promise<void> {
  const current = provider;
  provider = undefined;
  initAttempted = false;
  registeredAsGlobalProvider = false;
  // Drop the global registration so a later init re-registers cleanly. Otherwise a
  // duplicate registration is ignored and the global keeps delegating to a stale provider.
  trace.disable();
  if (!current) {
    return;
  }
  try {
    await current.shutdown();
  } catch {
    // ignore
  }
}

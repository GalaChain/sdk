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
import { extractOtelTrace } from "./extractOtelTrace";

const VALID_TRACE_ID = "4bf92f3577b34da6a3ce929d0e0e4736";
const VALID_SPAN_ID = "00f067aa0ba902b7";

describe("extractOtelTrace", () => {
  it("should extract trace from a dto object", () => {
    // Given
    const dto = {
      uniqueKey: "k",
      trace: { traceId: VALID_TRACE_ID, spanId: VALID_SPAN_ID }
    };

    // When
    const result = extractOtelTrace(dto);

    // Then
    expect(result).toEqual({ traceId: VALID_TRACE_ID, spanId: VALID_SPAN_ID });
  });

  it("should extract trace from a JSON string dto", () => {
    // Given
    const dto = JSON.stringify({
      trace: { traceId: VALID_TRACE_ID, spanId: VALID_SPAN_ID }
    });

    // When
    const result = extractOtelTrace(dto);

    // Then
    expect(result).toEqual({ traceId: VALID_TRACE_ID, spanId: VALID_SPAN_ID });
  });

  it("should ignore invalid all-zero otel context", () => {
    // Given
    const dto = {
      trace: {
        traceId: "00000000000000000000000000000000",
        spanId: "0000000000000000"
      }
    };

    // When & Then
    expect(extractOtelTrace(dto)).toBeUndefined();
  });

  it("should ignore ids that are not 32/16-character hexadecimal strings", () => {
    // Given
    const tooShort = { trace: { traceId: "abc123", spanId: "def456" } };
    const nonHex = { trace: { traceId: "z".repeat(32), spanId: "z".repeat(16) } };
    const oversized = { trace: { traceId: VALID_TRACE_ID + "0", spanId: VALID_SPAN_ID } };

    // When & Then
    expect(extractOtelTrace(tooShort)).toBeUndefined();
    expect(extractOtelTrace(nonHex)).toBeUndefined();
    expect(extractOtelTrace(oversized)).toBeUndefined();
  });

  it("should return undefined when trace is missing", () => {
    // When & Then
    expect(extractOtelTrace({ uniqueKey: "k" })).toBeUndefined();
    expect(extractOtelTrace(undefined)).toBeUndefined();
    expect(extractOtelTrace("not-json")).toBeUndefined();
  });
});

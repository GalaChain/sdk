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
import { GalaChainResponseError } from "./galaChain";

describe("GalaChainResponseError", () => {
  it("is an Error and keeps a string error key", () => {
    const error = new GalaChainResponseError({
      error: "Bad Request",
      message: "nope",
      statusCode: 400
    });

    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(GalaChainResponseError);
    expect(error.name).toBe("GalaChainResponseError");
    expect(error.message).toBe("nope");
    expect(error.Error).toBe("Bad Request");
  });

  it.each([undefined, null, false, 0])("does not store %p as the error key", (value) => {
    const error = new GalaChainResponseError({
      error: value as never,
      message: "nope"
    });

    expect(error.Error).toBe("UNKNOWN");
    expect(typeof error.Error).toBe("string");
    expect(error.message).toBe("nope");
  });

  it("reads a direct GalaChain error envelope with no wrapper fields", () => {
    // Given
    const error = new GalaChainResponseError({
      Status: 0,
      Message: "Token class not found",
      ErrorKey: "TOKEN_CLASS_NOT_FOUND",
      ErrorCode: 404,
      ErrorPayload: { tokenClassKey: "none$none$none$none" }
    } as never);

    // Then
    expect(error.Error).toBe("TOKEN_CLASS_NOT_FOUND");
    expect(error.message).toBe("Token class not found");
    expect(error.ErrorCode).toBe(404);
    expect(error.ErrorPayload).toEqual({ tokenClassKey: "none$none$none$none" });
  });

  it.each([
    ["direct", { Status: 0, Message: "Too many requests" }],
    ["nested", { error: { Status: 0, Message: "Too many requests" } }]
  ])("keeps the message of a %s message-only envelope", (_shape, body) => {
    // When
    const error = new GalaChainResponseError(body as never);

    // Then
    expect(error.Message).toBe("Too many requests");
  });

  it.each([401, 429])("keeps HTTP status %p when the body has no numeric code", (status) => {
    // When
    const error = new GalaChainResponseError({ Status: 0, Message: "rejected" } as never, undefined, status);

    // Then
    expect(error.ErrorCode).toBe(status);
  });

  it("keeps a nested error's code and payload when its ErrorKey is missing", () => {
    // Given
    const error = new GalaChainResponseError({
      message: "outer message",
      error: { ErrorCode: 404, ErrorPayload: { tokenClassKey: "none$none$none$none" } }
    } as never);

    // Then
    expect(error.Error).toBe("UNKNOWN");
    expect(error.message).toBe("outer message");
    expect(error.ErrorCode).toBe(404);
    expect(error.ErrorPayload).toEqual({ tokenClassKey: "none$none$none$none" });
  });

  it("prefers a nested error's own message over the outer wrapper message", () => {
    // Given
    const error = new GalaChainResponseError({
      message: "outer message",
      error: { ErrorKey: "TOKEN_CLASS_NOT_FOUND", Message: "nested message" }
    } as never);

    // Then
    expect(error.message).toBe("nested message");
  });

  it("rejects a nonnumeric ErrorCode instead of storing it as-is", () => {
    // Given
    const error = new GalaChainResponseError({
      message: "outer message",
      error: { ErrorKey: "TOKEN_CLASS_NOT_FOUND", ErrorCode: "404" }
    } as never);

    // Then
    expect(error.ErrorCode).toBe(500);
    expect(typeof error.ErrorCode).toBe("number");
  });
});

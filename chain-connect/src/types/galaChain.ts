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
import { GalaChainErrorResponse, GalaChainResponseType, GalaChainSuccessResponse } from "@gala-chain/api";

/** A structured error payload, as returned either directly or nested under `error`. */
type StructuredGalaChainError = {
  Status?: GalaChainResponseType;
  Message?: unknown;
  ErrorCode?: unknown;
  ErrorKey?: unknown;
  ErrorPayload?: unknown;
};

/**
 * Error response type for GalaChain operations. Covers both the wrapped gateway
 * envelope (`error`/`message`/`statusCode`) and a direct GalaChain error response
 * returned as-is (`Status`/`Message`/`ErrorCode`/`ErrorKey`/`ErrorPayload`).
 * @template T - The type of data associated with the error
 */
type GalaChainError<T> = StructuredGalaChainError & {
  /** The error information, either a string or structured error response */
  error?: string | GalaChainErrorResponse<T>;
  /** Human-readable error message */
  message?: string;
  /** HTTP status code if applicable */
  statusCode?: number;
};

/**
 * Represents a successful response from a GalaChain operation.
 * @template T - The type of data returned in the response
 */
export class GalaChainResponseSuccess<T> {
  /** The response status indicating success */
  public readonly Status: GalaChainResponseType;
  /** The actual data returned by the operation */
  public readonly Data: T;
  /** Optional transaction hash for the operation */
  public readonly Hash?: string;

  /**
   * Creates a new successful response.
   * @param data - The success response data
   * @param hash - Optional transaction hash
   */
  constructor(data: GalaChainSuccessResponse<T>, hash?: string) {
    this.Hash = hash;
    this.Status = data.Status;
    this.Data = data.Data;
  }
}

/**
 * Represents an error response from a GalaChain operation.
 * @template T - The type of data associated with the error
 */
export class GalaChainResponseError<T> extends Error {
  /** The error key or identifier */
  public readonly Error: string;
  /** Human-readable error message */
  public readonly Message: string;
  /** Numeric error code */
  public readonly ErrorCode: number;
  /** Structured details from the response, when present */
  public readonly ErrorPayload?: unknown;
  /** Transaction id from the response headers, when the gateway returned one */
  public readonly Hash?: string;

  /**
   * Creates a new error response.
   * @param data - The error data to construct the response from
   * @param hash - Optional transaction id from the response headers
   * @param httpStatus - Optional HTTP status, used as the code when the body carries none
   */
  constructor(data: GalaChainError<T>, hash?: string, httpStatus?: number) {
    const details = readResponseError(data, httpStatus);
    super(details.message);
    this.name = "GalaChainResponseError";
    Object.setPrototypeOf(this, new.target.prototype);
    this.Error = details.error;
    this.Message = details.message;
    this.ErrorCode = details.code;
    this.ErrorPayload = details.payload;
    this.Hash = hash;
  }
}

function readResponseError<T>(
  data: GalaChainError<T>,
  httpStatus?: number
): {
  error: string;
  message: string;
  code: number;
  payload?: unknown;
} {
  const fallbackMessage = typeof data?.message === "string" ? data.message : "Request failed";
  const httpErrorStatus =
    typeof httpStatus === "number" && httpStatus >= 400 && httpStatus <= 599 ? httpStatus : undefined;
  const fallbackCode = typeof data?.statusCode === "number" ? data.statusCode : httpErrorStatus ?? 500;

  if (typeof data?.error === "string") {
    return { error: data.error, message: fallbackMessage, code: fallbackCode };
  }

  if (isStructuredError(data?.error)) {
    return readStructuredError(data.error, fallbackMessage, fallbackCode);
  }

  if (isStructuredError(data)) {
    return readStructuredError(data, fallbackMessage, fallbackCode);
  }

  return { error: "UNKNOWN", message: fallbackMessage, code: fallbackCode };
}

function readStructuredError(
  error: StructuredGalaChainError,
  fallbackMessage: string,
  fallbackCode: number
): { error: string; message: string; code: number; payload?: unknown } {
  return {
    error: typeof error.ErrorKey === "string" ? error.ErrorKey : "UNKNOWN",
    message: typeof error.Message === "string" ? error.Message : fallbackMessage,
    code: typeof error.ErrorCode === "number" ? error.ErrorCode : fallbackCode,
    payload: error.ErrorPayload
  };
}

function isStructuredError(error: unknown): error is StructuredGalaChainError {
  return (
    typeof error === "object" &&
    error !== null &&
    ("ErrorKey" in error || "ErrorCode" in error || "ErrorPayload" in error || "Message" in error)
  );
}

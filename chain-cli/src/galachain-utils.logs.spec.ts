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
import axios from "axios";
import { PassThrough } from "stream";

import { BadRequestError, UnauthorizedError } from "./errors";
import { getLogs, streamLogs } from "./galachain-utils";

jest.mock("axios", () => {
  const get = jest.fn();
  const isAxiosError = (error: unknown) =>
    Boolean(error && typeof error === "object" && (error as { isAxiosError?: boolean }).isAxiosError);
  return {
    __esModule: true,
    default: { get, isAxiosError },
    isAxiosError
  };
});

const privateKey = "45f2db331d77c0154c70be06d7d9fe00fa2b5471872f134d73a6e43c6b7e3d29";

function httpError(status: number, message: string) {
  return {
    isAxiosError: true,
    message: "Request failed",
    response: { status, data: { message } }
  };
}

describe("log requests", () => {
  it("keeps HTTP status classification", async () => {
    (axios.get as jest.Mock).mockRejectedValueOnce(httpError(403, "no"));
    await expect(getLogs({ privateKey })).rejects.toBeInstanceOf(UnauthorizedError);

    (axios.get as jest.Mock).mockRejectedValueOnce(httpError(400, "bad"));
    await expect(getLogs({ privateKey })).rejects.toBeInstanceOf(BadRequestError);
  });

  it("classifies HTTP 401 and 403 as unauthorized, keeping the status and server message", async () => {
    // Given
    (axios.get as jest.Mock).mockRejectedValueOnce(httpError(401, "token expired"));
    (axios.get as jest.Mock).mockRejectedValueOnce(httpError(403, "forbidden"));

    // When
    const unauthenticated = await getLogs({ privateKey }).catch((e) => e);
    const forbidden = await getLogs({ privateKey }).catch((e) => e);

    // Then
    expect(unauthenticated).toBeInstanceOf(UnauthorizedError);
    expect(unauthenticated).toMatchObject({ status: 401, message: "token expired" });
    expect(forbidden).toBeInstanceOf(UnauthorizedError);
    expect(forbidden).toMatchObject({ status: 403, message: "forbidden" });
  });

  it("bounds a buffered log request with an elapsed-time deadline even without a caller signal", async () => {
    // Given
    (axios.get as jest.Mock).mockResolvedValueOnce({ data: [] });

    // When
    await getLogs({ privateKey });

    // Then
    const calls = (axios.get as jest.Mock).mock.calls;
    const config = calls[calls.length - 1][1];
    expect(config.signal).toBeInstanceOf(AbortSignal);
    expect(config.signal.aborted).toBe(false);
  });

  it("sends nothing when the caller cancels before the request is prepared", async () => {
    // Given
    const controller = new AbortController();
    controller.abort(new Error("cancelled by caller"));
    (axios.get as jest.Mock).mockClear();

    // When & Then
    await expect(getLogs({ privateKey, signal: controller.signal })).rejects.toThrow(/cancelled by caller/);
    expect(axios.get).not.toHaveBeenCalled();
  });

  it("stays pending until the stream ends and rejects stream errors", async () => {
    let resolveGet: (value: unknown) => void = () => undefined;
    const getCalled = new Promise<void>((resolve) => {
      (axios.get as jest.Mock).mockImplementation(
        () =>
          new Promise((resolveResponse) => {
            resolveGet = resolveResponse;
            resolve();
          })
      );
    });

    let settled = false;
    const pending = streamLogs({ privateKey }, () => undefined).finally(() => {
      settled = true;
    });
    await getCalled;
    const stream = new PassThrough();
    resolveGet({ data: stream, headers: { "content-type": "text/event-stream" } });
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);

    stream.end();
    await pending;
    expect(settled).toBe(true);

    const failing = new PassThrough();
    let resolveFailing: (value: unknown) => void = () => undefined;
    const failingCalled = new Promise<void>((resolve) => {
      (axios.get as jest.Mock).mockImplementation(
        () =>
          new Promise((resolveResponse) => {
            resolveFailing = resolveResponse;
            resolve();
          })
      );
    });
    const rejected = streamLogs({ privateKey }, () => undefined);
    await failingCalled;
    resolveFailing({ data: failing, headers: { "content-type": "text/event-stream" } });
    await new Promise((resolve) => setImmediate(resolve));
    failing.emit("error", new Error("broken stream"));
    await expect(rejected).rejects.toThrow(/broken stream/);
    expect(failing.destroyed).toBe(true);
  });

  it("closes the stream when the data callback throws", async () => {
    const stream = new PassThrough();
    (axios.get as jest.Mock).mockResolvedValueOnce({
      data: stream,
      headers: { "content-type": "text/event-stream" }
    });

    const rejected = streamLogs({ privateKey }, () => {
      throw new Error("callback failed");
    });
    stream.write("a chunk\n");
    await expect(rejected).rejects.toThrow(/callback failed/);
    expect(stream.destroyed).toBe(true);
  });

  it("rejects a successful response that is not an event stream", async () => {
    const stream = new PassThrough();
    (axios.get as jest.Mock).mockResolvedValueOnce({
      data: stream,
      headers: { "content-type": "application/json" }
    });

    await expect(streamLogs({ privateKey }, () => undefined)).rejects.toThrow(/text\/event-stream/);
    expect(stream.destroyed).toBe(true);
  });

  it("closes an unconsumed error response body", async () => {
    const errorBody = new PassThrough();
    (axios.get as jest.Mock).mockRejectedValueOnce({
      isAxiosError: true,
      message: "Request failed",
      response: { status: 500, data: errorBody }
    });

    await expect(streamLogs({ privateKey }, () => undefined)).rejects.toThrow();
    expect(errorBody.destroyed).toBe(true);
  });

  it("closes an active log stream when the caller cancels", async () => {
    const stream = new PassThrough();
    (axios.get as jest.Mock).mockResolvedValueOnce({
      data: stream,
      headers: { "content-type": "text/event-stream" }
    });
    const controller = new AbortController();

    const pending = streamLogs({ privateKey, signal: controller.signal }, () => undefined);
    await new Promise((resolve) => setImmediate(resolve));
    controller.abort();

    await expect(pending).rejects.toThrow(/cancelled/);
    expect(stream.destroyed).toBe(true);
  });
});

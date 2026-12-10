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

import { ChainClientBuilder } from "../generic";
import { RestApiClient } from "./RestApiClient";

const url = "https://gcrest.example";
const contract = { channel: "product", chaincode: "assets", contract: "GalaChainToken" };

describe("chain REST client instance", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("applies the caller's deadline while the builder is still pending", async () => {
    // Given a builder that never becomes ready
    const post = jest.spyOn(axios, "post");
    const pendingBuilder = new Promise<ChainClientBuilder>(() => undefined);
    const client = new RestApiClient(pendingBuilder, url, contract, "Org1");

    // When
    const call = client.evaluateTransaction("Ping", undefined, undefined, { timeoutMs: 20 });

    // Then
    await expect(call).rejects.toThrow("Request timed out after 20 ms");
    expect(post).not.toHaveBeenCalled();
  });

  it("does not leave the derived readiness promise unobserved when its builder fails", async () => {
    // Given a builder that rejects during initialization
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);

    try {
      const failingBuilder = Promise.reject(new Error("builder failed")) as Promise<ChainClientBuilder>;
      void failingBuilder.catch(() => undefined); // observe the input; only the derived promise is under test
      const client = new RestApiClient(failingBuilder, url, contract, "Org1");

      // When the caller observes readiness through its normal path and catches the failure
      await expect(client.isReady()).rejects.toThrow("builder failed");
      await new Promise((resolve) => setImmediate(resolve));

      // Then no derived promise rejects without a handler
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});

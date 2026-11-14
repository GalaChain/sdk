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
import { TokenClass } from "@gala-chain/api";
import BigNumber from "bignumber.js";

import { alias, createInstanceFn, createPlainFn } from "./utils";

describe("createPlainFn", () => {
  it("should return an independent copy on every call", () => {
    // Given
    const factory = createPlainFn({ name: "test", authorities: ["a"], quantity: new BigNumber(1) });

    // When
    const first = factory();
    first.name = "mutated";
    (first.authorities as string[]).push("b");
    const second = factory();

    // Then
    expect(second.name).toEqual("test");
    expect(second.authorities).toEqual(["a"]);
  });

  it("should preserve BigNumber values in the copy", () => {
    // Given
    const factory = createPlainFn({ quantity: new BigNumber(1) });

    // When
    const result = factory();

    // Then
    expect(result.quantity).toBeInstanceOf(BigNumber);
    expect(result.quantity).toEqual(new BigNumber(1));
  });
});

describe("createInstanceFn", () => {
  it("should not let override mutations contaminate later instances", () => {
    // Given
    const seed = {
      name: "AUTOMATEDTESTCOIN",
      authorities: ["client|admin"]
    } as unknown as TokenClass;
    const factory = createInstanceFn(TokenClass, seed);

    // When
    factory((plain) => {
      plain.name = "overridden";
      plain.authorities.push(alias("client|other"));
      return plain;
    });
    const unchanged = factory();

    // Then
    expect(unchanged.name).toEqual("AUTOMATEDTESTCOIN");
    expect(unchanged.authorities).toEqual(["client|admin"]);
  });

  it("should keep the seed intact when an override callback throws", () => {
    // Given
    const seed = {
      name: "AUTOMATEDTESTCOIN",
      authorities: ["client|admin"]
    } as unknown as TokenClass;
    const factory = createInstanceFn(TokenClass, seed);

    // When
    expect(() =>
      factory((plain) => {
        plain.authorities.push(alias("client|other"));
        throw new Error("override failed");
      })
    ).toThrow("override failed");
    const unchanged = factory();

    // Then
    expect(unchanged.authorities).toEqual(["client|admin"]);
  });
});

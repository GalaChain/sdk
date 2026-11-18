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
import { plainToInstance } from "class-transformer";

import { ValidationFailedError } from "../utils";
import { TokenMintConfiguration } from "./TokenMintConfiguration";

function configWith(burnPercentage?: number, lockPercentage?: number): TokenMintConfiguration {
  return plainToInstance(TokenMintConfiguration, {
    collection: "CC",
    category: "Currency",
    type: "TEST",
    additionalKey: "none",
    ...(burnPercentage !== undefined ? { postMintBurn: { burnPercentage } } : {}),
    ...(lockPercentage !== undefined
      ? {
          postMintLock: {
            lockName: "lock",
            lockAuthority: "client|lock-authority",
            expirationModifier: 0,
            lockPercentage
          }
        }
      : {})
  });
}

describe("validatePostProcessingTotals", () => {
  it("accepts burn and lock percentages that sum to exactly 1", () => {
    // Given
    const config = configWith(0.8, 0.2);

    // When & Then
    expect(() => config.validatePostProcessingTotals()).not.toThrow();
  });

  it("rejects burn and lock percentages that sum above 1", () => {
    // Given
    const config = configWith(0.8, 0.3);

    // When & Then
    expect(() => config.validatePostProcessingTotals()).toThrow(ValidationFailedError);
  });

  it("accepts a burn percentage with no lock configured", () => {
    // Given
    const config = configWith(0.8, undefined);

    // When & Then
    expect(() => config.validatePostProcessingTotals()).not.toThrow();
  });
});

describe("null preMintBurn, postMintBurn, and postMintLock", () => {
  it("normalizes a saved null preMintBurn to undefined", () => {
    // Given
    const config = plainToInstance(TokenMintConfiguration, {
      collection: "CC",
      category: "Currency",
      type: "TEST",
      additionalKey: "none",
      preMintBurn: null
    });

    // When & Then
    expect(config.preMintBurn).toBeUndefined();
  });

  it("normalizes a saved null postMintBurn to undefined", () => {
    // Given
    const config = plainToInstance(TokenMintConfiguration, {
      collection: "CC",
      category: "Currency",
      type: "TEST",
      additionalKey: "none",
      postMintBurn: null
    });

    // When & Then
    expect(config.postMintBurn).toBeUndefined();
  });

  it("normalizes a saved null postMintLock to undefined", () => {
    // Given
    const config = plainToInstance(TokenMintConfiguration, {
      collection: "CC",
      category: "Currency",
      type: "TEST",
      additionalKey: "none",
      postMintLock: null
    });

    // When & Then
    expect(config.postMintLock).toBeUndefined();
  });
});

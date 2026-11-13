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
import { ChainKey } from "./chain-decorators";

it("rejects two fields declaring the same chain key position", () => {
  // Given / When
  const declare = () => {
    class Duplicate {
      @ChainKey({ position: 0 })
      first: string;

      @ChainKey({ position: 0 })
      second: string;
    }
    return Duplicate;
  };

  // Then
  expect(declare).toThrow(/position 0 is declared by both/);
});

it("rejects a chain key declared on a static property", () => {
  // Given / When
  const declare = () => {
    class Static {
      @ChainKey({ position: 0 })
      static key: string;
    }
    return Static;
  };

  // Then
  expect(declare).toThrow(/cannot be applied to static property/);
});

it("rejects a chain key declared on a symbol-keyed property", () => {
  // Given
  const symbolKey = Symbol("id");
  class SymbolKeyed {
    [symbolKey]: string;
  }

  // When
  const declare = () => ChainKey({ position: 0 })(SymbolKeyed.prototype, symbolKey);

  // Then
  expect(declare).toThrow(/cannot be applied to symbol-keyed property/);
});

it("keeps distinct positions on sibling fields", () => {
  // Given / When
  const declare = () => {
    class Valid {
      @ChainKey({ position: 0 })
      first: string;

      @ChainKey({ position: 1 })
      second: string;
    }
    return Valid;
  };

  // Then
  expect(declare).not.toThrow();
});

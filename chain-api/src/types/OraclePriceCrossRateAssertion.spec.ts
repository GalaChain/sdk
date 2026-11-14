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
import BigNumber from "bignumber.js";

import { ChainObject } from "./ChainObject";
import { ExternalToken, OraclePriceAssertion } from "./OraclePriceAssertion";
import { OraclePriceCrossRateAssertion } from "./OraclePriceCrossRateAssertion";
import { createValidChainObject } from "./createValidChainObject";

describe("OraclePriceCrossRateAssertion", () => {
  it("should drop the submitted wrapper fields on read-back, keeping only the leg assertions", async () => {
    // Given
    const oracle = "mock-oracle";
    const identity = "client|mock-oracle";
    const txid = "tx-1";

    const usdDetails = new ExternalToken();
    usdDetails.name = "USD";
    usdDetails.symbol = "usd";

    const tonDetails = new ExternalToken();
    tonDetails.name = "Toncoin";
    tonDetails.symbol = "ton";

    const galaDetails = new ExternalToken();
    galaDetails.name = "Gala";
    galaDetails.symbol = "gala";

    const baseTokenCrossRate = await createValidChainObject(OraclePriceAssertion, {
      oracle,
      identity,
      txid,
      externalBaseToken: tonDetails,
      externalQuoteToken: usdDetails,
      exchangeRate: new BigNumber("5.5"),
      source: "exchange-a",
      timestamp: 1000
    });

    const quoteTokenCrossRate = await createValidChainObject(OraclePriceAssertion, {
      oracle,
      identity,
      txid,
      externalBaseToken: galaDetails,
      externalQuoteToken: usdDetails,
      exchangeRate: new BigNumber("0.025"),
      timestamp: 1000
    });

    // mirrors the fields a submitted OraclePriceCrossRateAssertionDto carries beyond the two legs
    const stored = await createValidChainObject(OraclePriceCrossRateAssertion, {
      oracle,
      identity,
      txid,
      baseTokenCrossRate,
      quoteTokenCrossRate,
      // wrapper-only fields from the submitted DTO, not declared on the stored class
      externalCrossRateToken: usdDetails,
      crossRate: new BigNumber("220"),
      source: "exchange-a",
      timestamp: 1000
    } as unknown as OraclePriceCrossRateAssertion);

    // the write path itself does not strip these; they are plain properties until read back
    expect((stored as unknown as { crossRate?: BigNumber }).crossRate).toEqual(new BigNumber("220"));

    // When
    const readBack = ChainObject.deserialize(OraclePriceCrossRateAssertion, stored.serialize());

    // Then
    expect(readBack).toEqual(
      expect.objectContaining({
        oracle,
        identity,
        txid,
        baseTokenCrossRate: expect.objectContaining({ source: "exchange-a", timestamp: 1000 }),
        quoteTokenCrossRate: expect.objectContaining({ timestamp: 1000 })
      })
    );
    expect((readBack as unknown as { crossRate?: BigNumber }).crossRate).toBeUndefined();
    expect(
      (readBack as unknown as { externalCrossRateToken?: ExternalToken }).externalCrossRateToken
    ).toBeUndefined();
    expect((readBack as unknown as { source?: string }).source).toBeUndefined();
    expect((readBack as unknown as { timestamp?: number }).timestamp).toBeUndefined();
  });
});

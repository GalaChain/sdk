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
import { plainToInstance } from "class-transformer";

import { ValidationFailedError } from "../utils";
import {
  FeeCodeSplitFormula,
  FeeCodeTransferPercentage,
  FeeCodeTransferQuantity
} from "./FeeCodeSplitFormula";

test("calculateAmounts() method calculates correct amounts and respects TokenClass decimal limits", () => {
  // Given
  const transferDetails = plainToInstance(FeeCodeTransferPercentage, {
    transferToUser: "client|test-user",
    transferPercentage: 0.1
  });

  const splitFormula = plainToInstance(FeeCodeSplitFormula, {
    feeCode: "TestFeeCode",
    burnPercentage: 0.9,
    transferPercentages: [transferDetails]
  });

  const simpleIntegerFee = new BigNumber("100");

  const decimalFee = new BigNumber("3.14159265");

  const tokenClassDecimalPlaces = 8;

  // When
  const [simpleBurnQuantity, [simpleTransferQuantity]] = splitFormula.calculateAmounts(
    simpleIntegerFee,
    tokenClassDecimalPlaces
  );

  const [decimalBurnQuantity, [decimalTransferQuantity]] = splitFormula.calculateAmounts(
    decimalFee,
    tokenClassDecimalPlaces
  );

  // Then
  const expectedSimpleBurnQuantity = new BigNumber("90");
  const expectedSimpleFeeSplit = plainToInstance(FeeCodeTransferQuantity, {
    transferToUser: "client|test-user",
    transferPercentage: 0.1,
    transferQuantity: new BigNumber("10")
  });

  expect(simpleBurnQuantity.toNumber()).toBe(expectedSimpleBurnQuantity.toNumber());
  expect(simpleTransferQuantity).toEqual(expectedSimpleFeeSplit);

  // Both shares land exactly on a half-unit (burn 282743338.5, transfer 31415926.5 at 8
  // decimals), so the single leftover unit goes to whichever share is listed first (burn).
  const expectedDecimalBurnQuantity = new BigNumber("2.82743339");
  const expectedDecimalTransferQuantity = new BigNumber("0.31415926");

  const expectedDecimalFeeSplit = plainToInstance(FeeCodeTransferQuantity, {
    transferToUser: "client|test-user",
    transferPercentage: 0.1,
    transferQuantity: expectedDecimalTransferQuantity
  });

  expect(decimalBurnQuantity.toNumber()).toBe(expectedDecimalBurnQuantity.toNumber());
  expect(decimalBurnQuantity.plus(decimalTransferQuantity.transferQuantity).toNumber()).toBe(
    decimalFee.decimalPlaces(8).toNumber()
  );

  expect(decimalTransferQuantity).toEqual(expectedDecimalFeeSplit);
});

test("calculateAmounts() supports multiple transfer identities", async () => {
  // Given
  const transferPercentage1 = plainToInstance(FeeCodeTransferPercentage, {
    transferToUser: "client|test-pool-1",
    transferPercentage: 0.1
  });

  const transferPercentage2 = plainToInstance(FeeCodeTransferPercentage, {
    transferToUser: "client|test-pool-2",
    transferPercentage: 0.25
  });

  const transferPercentage3 = plainToInstance(FeeCodeTransferPercentage, {
    transferToUser: "client|test-pool-3",
    transferPercentage: 0.35
  });

  const splitFormula = plainToInstance(FeeCodeSplitFormula, {
    feeCode: "TestFeeCode",
    burnPercentage: 0.3,
    transferPercentages: [transferPercentage1, transferPercentage2, transferPercentage3]
  });

  const fee = new BigNumber("100");

  const tokenClassDecimalPlaces = 8;

  // When
  const [burnQty, [transfer1, transfer2, transfer3]] = splitFormula.calculateAmounts(
    fee,
    tokenClassDecimalPlaces
  );

  // Then
  const expectedSimpleBurnQuantity = new BigNumber("30");
  const expectedTransfer1 = plainToInstance(FeeCodeTransferQuantity, {
    transferToUser: "client|test-pool-1",
    transferPercentage: 0.1,
    transferQuantity: new BigNumber("10")
  });

  const expectedTransfer2 = plainToInstance(FeeCodeTransferQuantity, {
    transferToUser: "client|test-pool-2",
    transferPercentage: 0.25,
    transferQuantity: new BigNumber("25")
  });

  const expectedTransfer3 = plainToInstance(FeeCodeTransferQuantity, {
    transferToUser: "client|test-pool-3",
    transferPercentage: 0.35,
    transferQuantity: new BigNumber("35")
  });

  expect(burnQty.toNumber()).toBe(expectedSimpleBurnQuantity.toNumber());
  expect(transfer1).toEqual(expectedTransfer1);
  expect(transfer2).toEqual(expectedTransfer2);
  expect(transfer3).toEqual(expectedTransfer3);
});

test("validatePercentages() method fails if percentages don't add up to 1.0", async () => {
  // Given
  const transferPercentage = plainToInstance(FeeCodeTransferPercentage, {
    transferToUser: "client|test-user",
    transferPercentage: 0.2
  });

  const splitFormula = plainToInstance(FeeCodeSplitFormula, {
    feeCode: "TestFeeCode",
    burnPercentage: 0.9,
    transferPercentages: [transferPercentage]
  });

  // When
  const validationResult = await splitFormula.validatePercentages().catch((e) => e);

  // Then
  expect(validationResult).toEqual(
    new ValidationFailedError(
      `FeeCodeSplitFormula's burnPercentage and transferPercentages must add up to exactly 1.0. ` +
        `Calculated 1.1 from burnPercentage 0.9 and transferPercentages 0.2`
    )
  );
});

test("validatePercentages() method succeeds if percentages do add up to 1.0", async () => {
  // Given
  const transferPercentage = plainToInstance(FeeCodeTransferPercentage, {
    transferToUser: "client|test-user",
    transferPercentage: 0.1
  });

  const splitFormula = plainToInstance(FeeCodeSplitFormula, {
    feeCode: "TestFeeCode",
    burnPercentage: 0.9,
    transferPercentages: [transferPercentage]
  });

  // When
  const validationResult = await splitFormula.validatePercentages().catch((e) => e);

  // Then
  expect(validationResult).toBe(splitFormula);
});

test("validate() rejects a formula whose percentages don't add up to 1.0 without calling validatePercentages()", async () => {
  // Given
  const transferPercentage = plainToInstance(FeeCodeTransferPercentage, {
    transferToUser: "client|test-user",
    transferPercentage: 0.1
  });

  const splitFormula = plainToInstance(FeeCodeSplitFormula, {
    feeCode: "TestFeeCode",
    burnPercentage: 0.5,
    transferPercentages: [transferPercentage]
  });

  // When
  const validationErrors = await splitFormula.validate();

  // Then
  expect(validationErrors).not.toHaveLength(0);
  expect(JSON.stringify(validationErrors)).toContain("must add up to exactly 1.0");
});

test("validate() accepts a formula whose percentages add up to 1.0", async () => {
  // Given
  const transferPercentage = plainToInstance(FeeCodeTransferPercentage, {
    transferToUser: "client|test-user",
    transferPercentage: 0.1
  });

  const splitFormula = plainToInstance(FeeCodeSplitFormula, {
    feeCode: "TestFeeCode",
    burnPercentage: 0.9,
    transferPercentages: [transferPercentage]
  });

  // When
  const validationErrors = await splitFormula.validate();

  // Then
  expect(validationErrors).toHaveLength(0);
});

test("calculateAmounts() does not assign a negative burn when rounded transfers exceed the fee", () => {
  // Given
  const transferPercentages = [0.26, 0.26, 0.26].map((transferPercentage, index) =>
    plainToInstance(FeeCodeTransferPercentage, {
      transferToUser: `client|pool-${index}`,
      transferPercentage
    })
  );

  const splitFormula = plainToInstance(FeeCodeSplitFormula, {
    feeCode: "TestFeeCode",
    burnPercentage: 0.22,
    transferPercentages
  });

  // When
  const [burnQuantity, transfers] = splitFormula.calculateAmounts(new BigNumber("0.02"), 2);

  // Then
  const transferSum = transfers.reduce(
    (sum, transfer) => sum.plus(transfer.transferQuantity),
    new BigNumber(0)
  );

  expect(burnQuantity.isNegative()).toBe(false);
  expect(burnQuantity.plus(transferSum).toFixed()).toBe(new BigNumber("0.02").toFixed());
});

test("calculateAmounts() gives burn its fair remainder share instead of only the leftover", () => {
  // Given
  const transferPercentages = [0.26, 0.26, 0.26].map((transferPercentage, index) =>
    plainToInstance(FeeCodeTransferPercentage, {
      transferToUser: `client|pool-${index}`,
      transferPercentage
    })
  );

  const splitFormula = plainToInstance(FeeCodeSplitFormula, {
    feeCode: "TestFeeCode",
    burnPercentage: 0.22,
    transferPercentages
  });

  // When
  const [burnQuantity, transfers] = splitFormula.calculateAmounts(new BigNumber("0.06"), 2);

  // Then
  // Exact shares are burn 0.0132, transfers 0.0156 each. Burn's remainder (0.32 of a unit)
  // is smaller than the transfers' (0.56 each), so the two leftover units go to the first
  // two transfers rather than to burn, which still receives a positive amount.
  expect(burnQuantity.toFixed()).toBe("0.01");
  expect(transfers.map((t) => t.transferQuantity.toFixed())).toEqual(["0.02", "0.02", "0.01"]);

  const total = transfers.reduce((sum, t) => sum.plus(t.transferQuantity), burnQuantity);
  expect(total.toFixed()).toBe("0.06");
});

test("calculateAmounts() spreads a small fee's leftover units across equal recipients", () => {
  // Given
  const transferPercentages = Array.from({ length: 10 }, (_, index) =>
    plainToInstance(FeeCodeTransferPercentage, {
      transferToUser: `client|pool-${index}`,
      transferPercentage: 0.1
    })
  );

  const splitFormula = plainToInstance(FeeCodeSplitFormula, {
    feeCode: "TestFeeCode",
    burnPercentage: 0,
    transferPercentages
  });

  // When
  const [burnQuantity, transfers] = splitFormula.calculateAmounts(new BigNumber("0.02"), 2);

  // Then
  // Each recipient's exact share (0.002) ties at the same fractional remainder, so the two
  // leftover units are spread across the first two recipients instead of all going to the last.
  // Recipients whose share rounds down to zero are omitted rather than dispatched as no-op legs.
  expect(burnQuantity.toFixed()).toBe("0");
  expect(
    transfers.map((t) => ({ transferToUser: t.transferToUser, quantity: t.transferQuantity.toFixed() }))
  ).toEqual([
    { transferToUser: "client|pool-0", quantity: "0.01" },
    { transferToUser: "client|pool-1", quantity: "0.01" }
  ]);
});

test("calculateAmounts() omits transfer legs whose configured percentage is zero", () => {
  // Given
  const transferPercentages = [
    plainToInstance(FeeCodeTransferPercentage, {
      transferToUser: "client|zero-share",
      transferPercentage: 0
    }),
    plainToInstance(FeeCodeTransferPercentage, {
      transferToUser: "client|full-share",
      transferPercentage: 1
    })
  ];

  const splitFormula = plainToInstance(FeeCodeSplitFormula, {
    feeCode: "TestFeeCode",
    burnPercentage: 0,
    transferPercentages
  });

  // When
  const [, transfers] = splitFormula.calculateAmounts(new BigNumber("10"), 8);

  // Then
  expect(transfers).toHaveLength(1);
  expect(transfers[0].transferToUser).toBe("client|full-share");
  expect(transfers[0].transferQuantity.toFixed()).toBe("10");
});

test("calculateAmounts() rejects a fee with more decimals than the token supports", () => {
  // Given
  const splitFormula = plainToInstance(FeeCodeSplitFormula, {
    feeCode: "TestFeeCode",
    burnPercentage: 1,
    transferPercentages: []
  });

  // When
  const call = () => splitFormula.calculateAmounts(new BigNumber("0.004"), 2);

  // Then
  expect(call).toThrow(ValidationFailedError);
});

test("calculateAmounts() assigns a zero burn for a zero-burn formula", () => {
  // Given
  const transferPercentage = plainToInstance(FeeCodeTransferPercentage, {
    transferToUser: "client|test-user",
    transferPercentage: 1
  });

  const splitFormula = plainToInstance(FeeCodeSplitFormula, {
    feeCode: "TestFeeCode",
    burnPercentage: 0,
    transferPercentages: [transferPercentage]
  });

  // When
  const [burnQuantity, [transfer]] = splitFormula.calculateAmounts(new BigNumber("10"), 0);

  // Then
  expect(burnQuantity.toFixed()).toBe("0");
  expect(transfer.transferQuantity.toFixed()).toBe("10");
});

test("calculateAmounts() normalizes a near-unit percentage sum so allocated amounts conserve the fee", () => {
  // Given
  const transferPercentage = plainToInstance(FeeCodeTransferPercentage, {
    transferToUser: "client|test-user",
    transferPercentage: 0.500000009
  });

  const splitFormula = plainToInstance(FeeCodeSplitFormula, {
    feeCode: "TestFeeCode",
    burnPercentage: 0.5,
    transferPercentages: [transferPercentage]
  });

  const fee = new BigNumber("2000000000");

  // When
  const [burnQuantity, [transferQuantity]] = splitFormula.calculateAmounts(fee, 0);

  // Then
  expect(burnQuantity.plus(transferQuantity.transferQuantity).toFixed()).toBe(fee.toFixed());
  expect(burnQuantity.toFixed()).toBe("999999991");
  expect(transferQuantity.transferQuantity.toFixed()).toBe("1000000009");
});

test("calculateAmounts() keeps exact decimal percentages exact on a high-decimal token", () => {
  // Given
  // 0.7 + 0.1 + 0.1 + 0.1 sums to 0.9999999999999999 in binary floating point, so a float
  // normalization would inflate the shares above the fee. BigNumber arithmetic keeps the sum
  // at exactly 1, so the split must conserve the fee down to the smallest unit.
  const transferPercentages = Array.from({ length: 3 }, (_, index) =>
    plainToInstance(FeeCodeTransferPercentage, {
      transferToUser: `client|recipient-${index}`,
      transferPercentage: 0.1
    })
  );

  const splitFormula = plainToInstance(FeeCodeSplitFormula, {
    feeCode: "TestFeeCode",
    burnPercentage: 0.7,
    transferPercentages
  });

  const fee = new BigNumber("1000");

  // When
  const [burnQuantity, transfers] = splitFormula.calculateAmounts(fee, 18);

  // Then
  const distributed = transfers.reduce((sum, t) => sum.plus(t.transferQuantity), burnQuantity);
  expect(distributed.toFixed()).toBe(fee.toFixed());
  expect(burnQuantity.toFixed()).toBe("700");
  transfers.forEach((t) => expect(t.transferQuantity.toFixed()).toBe("100"));
});

test("validatePercentages() accepts shares that sum to 1 within binary floating-point error", async () => {
  // Given
  const transferPercentages = Array.from({ length: 10 }, (_, index) =>
    plainToInstance(FeeCodeTransferPercentage, {
      transferToUser: `client|pool-${index}`,
      transferPercentage: 0.1
    })
  );

  const splitFormula = plainToInstance(FeeCodeSplitFormula, {
    feeCode: "TestFeeCode",
    burnPercentage: 0,
    transferPercentages
  });

  // When
  const validationResult = await splitFormula.validatePercentages().catch((e) => e);

  // Then
  expect(validationResult).toBe(splitFormula);
});

test("calculateAmounts() gives each recipient the same amount in any recipient order", () => {
  // Given recipients with distinct percentages, so no two shares tie on their remainder
  const recipients = [
    { transferToUser: "client|pool-a", transferPercentage: 0.13 },
    { transferToUser: "client|pool-b", transferPercentage: 0.17 },
    { transferToUser: "client|pool-c", transferPercentage: 0.29 },
    { transferToUser: "client|pool-d", transferPercentage: 0.31 }
  ];
  const permutations = (items: typeof recipients): (typeof recipients)[] =>
    items.length <= 1
      ? [items]
      : items.flatMap((item, index) =>
          permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [item, ...rest])
        );
  const amountsFor = (order: typeof recipients, fee: string) => {
    const splitFormula = plainToInstance(FeeCodeSplitFormula, {
      feeCode: "TestFeeCode",
      burnPercentage: 0.1,
      transferPercentages: order.map((r) => plainToInstance(FeeCodeTransferPercentage, r))
    });
    const [burnQuantity, transfers] = splitFormula.calculateAmounts(new BigNumber(fee), 2);
    const byRecipient = Object.fromEntries(
      transfers.map((t) => [t.transferToUser, t.transferQuantity.toFixed()])
    );
    return { burn: burnQuantity.toFixed(), byRecipient };
  };

  for (const fee of ["0.07", "0.33", "1.23", "10.01"]) {
    // When
    const expected = amountsFor(recipients, fee);
    const results = permutations(recipients).map((order) => amountsFor(order, fee));

    // Then
    expect(results).toHaveLength(24);
    for (const result of results) {
      expect(result).toEqual(expected);
    }
  }
});

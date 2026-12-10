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
import { IsOptional } from "class-validator";

import { ChainCallDTO } from "../types";
import { signatures } from "../utils";
import { ValidationFailedError, deserialize, serialize } from "../utils";
import { BigNumberIsInteger, BigNumberIsNotNegative } from "./decorators";
import { BigNumberArrayProperty, BigNumberProperty } from "./transform-decorators";

describe("infinity", () => {
  it("validation should give errors when BigNumber is Infinity and has no flag", async () => {
    // Given
    class MockMintTokenDto extends ChainCallDTO {
      @BigNumberProperty()
      amount: BigNumber;
    }

    const NewFake = new MockMintTokenDto();
    NewFake.amount = new BigNumber(Infinity);

    // When
    const output = await NewFake.validate();

    // Then
    expect(output).toEqual([
      expect.objectContaining({
        constraints: expect.objectContaining({
          BigNumberIsNotInfinity: "amount must be finite BigNumber but is Infinity"
        })
      })
    ]);
  });

  it("validation should give no errors when BigNumber is Infinity and has allowInfinity flag", async () => {
    // Given
    class MockMintTokenDto extends ChainCallDTO {
      @BigNumberProperty({ allowInfinity: true })
      amount: BigNumber;
    }

    const NewFake = new MockMintTokenDto();
    NewFake.amount = new BigNumber(Infinity);
    // eslint-disable-next-line
    const expectedSerializedSubstring = `{\"amount\":\"Infinity\"}`;

    // When
    const output = await NewFake.validate();
    const serialized = serialize(NewFake);
    const deserialized = deserialize(MockMintTokenDto, serialized);

    // Then
    // check validation errors
    expect(output).toEqual([]);
    // check serialization and deserialization works properly
    expect(serialized).toEqual(expectedSerializedSubstring);
    expect(deserialized.amount).toEqual(NewFake.amount);
  });

  it("validation should give no errors when BigNumber is finite", async () => {
    // Given
    class MockMintTokenDto extends ChainCallDTO {
      @BigNumberProperty()
      amount: BigNumber;
    }

    const NewFake = new MockMintTokenDto();
    NewFake.amount = new BigNumber(5);
    // eslint-disable-next-line
    const expectedSerializedSubstring = `{\"amount\":\"5\"}`;

    // When
    const output = await NewFake.validate();
    const serialized = serialize(NewFake);
    const deserialized = deserialize(MockMintTokenDto, serialized);

    // Then
    expect(output.length).toEqual(0);

    // Then
    // check validation errors
    expect(output).toEqual([]);
    // check serialization and deserialization works properly
    expect(serialized).toEqual(expectedSerializedSubstring);
    expect(deserialized.amount).toEqual(NewFake.amount);
  });

  it("validation should give no errors when BigNumber is optional and property is not present", async () => {
    // Given
    class MockDto extends ChainCallDTO {
      @IsOptional()
      @BigNumberIsInteger()
      @BigNumberIsNotNegative()
      @BigNumberProperty()
      amount?: BigNumber;
    }

    const NewFake = new MockDto();
    // const expectedSerializedString = `{}`;

    // When
    const output = await NewFake.validate();
    const serialized = serialize(NewFake);
    const deserializezd = deserialize(MockDto, serialized);

    // Then
    expect(output.length).toEqual(0);
    expect(output).toEqual([]);
    expect(deserializezd.amount).toBeUndefined();
  });

  it("deserializing exponent-form string leaves amount as string and fails validation", async () => {
    class MockMintTokenDto extends ChainCallDTO {
      @BigNumberProperty()
      amount: BigNumber;
    }

    const deserialized = deserialize(MockMintTokenDto, `{"amount":"1e+999999999"}`);
    const output = await deserialized.validate();

    expect(typeof deserialized.amount).toBe("string");
    expect(deserialized.amount).toBe("1e+999999999");
    expect(output.length).toBeGreaterThan(0);
  });

  it("deserializing finite canonical decimals produces BigNumbers", async () => {
    class MockMintTokenDto extends ChainCallDTO {
      @BigNumberProperty()
      amount: BigNumber;
    }

    const five = deserialize(MockMintTokenDto, `{"amount":"5"}`);
    const onePointFive = deserialize(MockMintTokenDto, `{"amount":"1.5"}`);

    expect(BigNumber.isBigNumber(five.amount)).toBe(true);
    expect(five.amount.toFixed()).toBe("5");
    expect(BigNumber.isBigNumber(onePointFive.amount)).toBe(true);
    expect(onePointFive.amount.toFixed()).toBe("1.5");
  });

  it("deserializing over-long digit string leaves amount as string and fails validation", async () => {
    class MockMintTokenDto extends ChainCallDTO {
      @BigNumberProperty()
      amount: BigNumber;
    }

    const overLong = "9".repeat(300);
    const deserialized = deserialize(MockMintTokenDto, `{"amount":"${overLong}"}`);
    const output = await deserialized.validate();

    expect(typeof deserialized.amount).toBe("string");
    expect(deserialized.amount).toBe(overLong);
    expect(output.length).toBeGreaterThan(0);
  });

  it("over-long digit string rejection does not reparse the value into a valid-value suggestion", async () => {
    // Given
    class MockMintTokenDto extends ChainCallDTO {
      @BigNumberProperty()
      amount: BigNumber;
    }

    const overLong = "9".repeat(300);
    const deserialized = deserialize(MockMintTokenDto, `{"amount":"${overLong}"}`);

    // When
    const output = await deserialized.validate();

    // Then
    expect(output).toEqual([
      expect.objectContaining({
        constraints: expect.objectContaining({
          IsBigNumber: expect.not.stringContaining("valid value")
        })
      })
    ]);
  });

  it("rejects an in-memory BigNumber whose fixed notation is over-long", async () => {
    // Given
    class MockMintTokenDto extends ChainCallDTO {
      @BigNumberProperty()
      amount: BigNumber;
    }

    const NewFake = new MockMintTokenDto();
    NewFake.amount = new BigNumber("9".repeat(300));

    // When
    const output = await NewFake.validate();

    // Then
    expect(output).toEqual([
      expect.objectContaining({
        constraints: expect.objectContaining({
          BigNumberIsNotTooLong: expect.stringContaining(
            "amount must serialize to no more than 256 characters"
          )
        })
      })
    ]);
  });

  it("rejects an over-long in-memory BigNumber without expanding it to a string", async () => {
    // Given
    class MockMintTokenDto extends ChainCallDTO {
      @BigNumberProperty()
      amount: BigNumber;
    }

    const NewFake = new MockMintTokenDto();
    // A large exponent keeps the number tiny in memory but its fixed notation
    // runs to a million characters, so the check must measure it without toFixed().
    NewFake.amount = new BigNumber("1e1000000");
    const toFixedSpy = jest.spyOn(BigNumber.prototype, "toFixed");

    // When
    const output = await NewFake.validate();

    // Then
    expect(output).toEqual([
      expect.objectContaining({
        constraints: expect.objectContaining({
          BigNumberIsNotTooLong: expect.stringContaining(
            "amount must serialize to no more than 256 characters"
          )
        })
      })
    ]);
    expect(toFixedSpy).not.toHaveBeenCalled();

    toFixedSpy.mockRestore();
  });

  it("deserializing object-form BigNumber state does not produce a BigNumber and fails validation", async () => {
    // Given
    class MockMintTokenDto extends ChainCallDTO {
      @BigNumberProperty()
      amount: BigNumber;
    }

    // object form carrying internal numeric state that would bypass the string bounds
    const objectForm = `{"amount":{"s":1,"e":100000,"c":[1]}}`;

    // When
    const deserialized = deserialize(MockMintTokenDto, objectForm);
    const output = await deserialized.validate();

    // Then
    expect(BigNumber.isBigNumber(deserialized.amount)).toBe(false);
    expect(output.length).toBeGreaterThan(0);
  });

  it("rejects an object that carries only the BigNumber marker without throwing", async () => {
    // Given
    class MockMintTokenDto extends ChainCallDTO {
      @BigNumberProperty()
      @BigNumberIsNotNegative()
      amount: BigNumber;
    }
    const deserialized = deserialize(MockMintTokenDto, `{"amount":{"_isBigNumber":true}}`);

    // When
    const output = await deserialized.validate();

    // Then
    expect(output.map((e) => e.property)).toEqual(["amount"]);
  });

  it("validation should reject a raw Number instead of rounding it on serialization", async () => {
    // Given
    class MockMintTokenDto extends ChainCallDTO {
      @BigNumberProperty()
      amount: BigNumber;
    }

    const dto = new MockMintTokenDto();
    // eslint-disable-next-line @typescript-eslint/no-loss-of-precision -- precision loss is what this test verifies
    dto.amount = 9007199254740993 as unknown as BigNumber;

    // When
    const output = await dto.validate();

    // Then
    expect(output).toEqual([
      expect.objectContaining({
        constraints: expect.objectContaining({
          IsBigNumber: expect.any(String)
        })
      })
    ]);
    // serialization rejects the raw Number instead of silently rounding it via Number.toFixed()
    expect(() => serialize(dto)).toThrow(/amount.*must be a BigNumber/);
  });

  it("signing should reject a raw Number in a BigNumber field", async () => {
    // Given
    class MockMintTokenDto extends ChainCallDTO {
      @BigNumberProperty()
      amount: BigNumber;
    }

    const dto = new MockMintTokenDto();
    dto.amount = 1.5 as unknown as BigNumber;
    const { privateKey } = signatures.genKeyPair();

    // When & Then
    expect(() => dto.sign(privateKey)).toThrow(/amount.*must be a BigNumber/);
  });

  it("serialization throws a ValidationFailedError, not a plain Error, for a raw Number", () => {
    // Given
    class MockMintTokenDto extends ChainCallDTO {
      @BigNumberProperty()
      amount: BigNumber;
    }

    const dto = new MockMintTokenDto();
    dto.amount = 1.5 as unknown as BigNumber;

    // When & Then
    expect(() => serialize(dto)).toThrow(ValidationFailedError);
  });

  it("serialization passes through a non-canonical string left unconverted by parsing", () => {
    // Given
    class MockMintTokenDto extends ChainCallDTO {
      @BigNumberProperty()
      amount: BigNumber;
    }

    const deserialized = deserialize(MockMintTokenDto, `{"amount":"1e10"}`);

    // When & Then
    expect(deserialized.amount).toBe("1e10");
    expect(serialize(deserialized)).toBe(`{"amount":"1e10"}`);
  });

  it("serializes a valid BigNumber value to fixed notation", () => {
    // Given
    class MockMintTokenDto extends ChainCallDTO {
      @BigNumberProperty()
      amount: BigNumber;
    }

    const dto = new MockMintTokenDto();
    dto.amount = new BigNumber("1.5");

    // When & Then
    expect(serialize(dto)).toBe(`{"amount":"1.5"}`);
  });

  it("serializes a BigNumber whose fixed notation is exactly 256 characters", () => {
    // Given
    class MockMintTokenDto extends ChainCallDTO {
      @BigNumberProperty()
      amount: BigNumber;
    }

    const dto = new MockMintTokenDto();
    dto.amount = new BigNumber("9".repeat(256));

    // When & Then
    expect(serialize(dto)).toBe(`{"amount":"${"9".repeat(256)}"}`);
  });

  it("signing rejects a BigNumber whose fixed notation is over-long without expanding it", () => {
    // Given
    class MockMintTokenDto extends ChainCallDTO {
      @BigNumberProperty()
      amount: BigNumber;
    }

    const dto = new MockMintTokenDto();
    dto.amount = new BigNumber("1e1000000");
    const { privateKey } = signatures.genKeyPair();
    const toFixedSpy = jest.spyOn(BigNumber.prototype, "toFixed");

    // When & Then
    expect(() => dto.sign(privateKey)).toThrow(ValidationFailedError);
    expect(() => serialize(dto)).toThrow(/amount.*1000001 characters in fixed notation/);
    expect(toFixedSpy).not.toHaveBeenCalled();

    toFixedSpy.mockRestore();
  });

  it("does not expand a huge exponent in the validation message", async () => {
    class MockMintTokenDto extends ChainCallDTO {
      @BigNumberProperty()
      amount: BigNumber;
    }

    const deserialized = deserialize(MockMintTokenDto, `{"amount":"1e+10000000"}`);
    const output = await deserialized.validate();
    const message = JSON.stringify(output);

    expect(output.length).toBeGreaterThan(0);
    expect(message.length).toBeLessThan(500);
    expect(message).not.toContain("0000000000");
  });
});

describe("BigNumberArrayProperty", () => {
  class MockArrayDto extends ChainCallDTO {
    @BigNumberArrayProperty()
    amounts: BigNumber[];
  }

  it("validation should give no errors for a valid array of canonical decimal strings", async () => {
    // Given
    const deserialized = deserialize(MockArrayDto, `{"amounts":["1","2.5"]}`);

    // When
    const output = await deserialized.validate();

    // Then
    expect(output).toEqual([]);
    expect(deserialized.amounts.every((v) => BigNumber.isBigNumber(v))).toBe(true);
    expect(serialize(deserialized)).toBe(`{"amounts":["1","2.5"]}`);
  });

  it("does not construct a BigNumber from an object-form element", async () => {
    // Given
    const deserialized = deserialize(MockArrayDto, `{"amounts":["1",{"s":1,"e":100000,"c":[1]}]}`);

    // When
    const output = await deserialized.validate();

    // Then
    expect(BigNumber.isBigNumber(deserialized.amounts[1])).toBe(false);
    expect(output.map((e) => e.property)).toEqual(["amounts"]);
  });

  it("rejects a marker-only element without throwing", async () => {
    // Given
    const deserialized = deserialize(MockArrayDto, `{"amounts":[{"_isBigNumber":true}]}`);

    // When
    const output = await deserialized.validate();

    // Then
    expect(output.map((e) => e.property)).toEqual(["amounts"]);
  });

  it("validation should reject a non-array value instead of throwing", async () => {
    // Given
    const deserialized = deserialize(MockArrayDto, `{"amounts":"5"}`);

    // When
    const output = await deserialized.validate();

    // Then
    expect(output).toEqual([
      expect.objectContaining({
        constraints: expect.objectContaining({
          isArray: expect.any(String)
        })
      })
    ]);
  });

  it("validation should reject a raw Number element instead of rounding it on serialization", async () => {
    // Given
    const dto = new MockArrayDto();
    dto.amounts = [1.5 as unknown as BigNumber];

    // When
    const output = await dto.validate();

    // Then
    expect(output).toEqual([
      expect.objectContaining({
        constraints: expect.objectContaining({
          IsBigNumber: expect.any(String)
        })
      })
    ]);
    // serialization rejects the raw Number instead of silently rounding it via Number.toFixed()
    expect(() => serialize(dto)).toThrow(/amounts.*must be a BigNumber/);
    expect(() => serialize(dto)).toThrow(ValidationFailedError);
  });

  it("serialization passes through a non-canonical string element left unconverted by parsing", () => {
    // Given
    const deserialized = deserialize(MockArrayDto, `{"amounts":["1e10"]}`);

    // When & Then
    expect(deserialized.amounts).toEqual(["1e10"]);
    expect(serialize(deserialized)).toBe(`{"amounts":["1e10"]}`);
  });

  it("serialization rejects an element whose fixed notation is over-long", () => {
    // Given
    const dto = new MockArrayDto();
    dto.amounts = [new BigNumber("1"), new BigNumber("9".repeat(257))];

    // When & Then
    expect(() => serialize(dto)).toThrow(ValidationFailedError);
  });

  it("validation should reject a non-finite element when infinity is not allowed", async () => {
    // Given
    const dto = new MockArrayDto();
    dto.amounts = [new BigNumber(Infinity)];

    // When
    const output = await dto.validate();

    // Then
    expect(output).toEqual([
      expect.objectContaining({
        constraints: expect.objectContaining({
          BigNumberIsNotInfinity: expect.any(String)
        })
      })
    ]);
  });
});

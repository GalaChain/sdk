import { getBigInt } from "./maths";

describe("getBigInt", () => {
  it("parses a decimal string", () => {
    // Given
    const value = "123";

    // When
    const result = getBigInt(value);

    // Then
    expect(result).toBe(BigInt(123));
  });

  it("parses a hexadecimal string", () => {
    // Given
    const value = "0x1a";

    // When
    const result = getBigInt(value);

    // Then
    expect(result).toBe(BigInt(26));
  });

  it("parses a negative decimal string", () => {
    // Given
    const value = "-5";

    // When
    const result = getBigInt(value);

    // Then
    expect(result).toBe(BigInt(-5));
  });

  it("parses a negative hexadecimal string", () => {
    // Given
    const value = "-0x5";

    // When
    const result = getBigInt(value);

    // Then
    expect(result).toBe(BigInt(-5));
  });

  it("rejects a lone minus sign instead of treating it as zero", () => {
    // Given
    const value = "-";

    // When & Then
    expect(() => getBigInt(value)).toThrow(/invalid BigNumberish string/);
  });

  it("rejects a whitespace-only string instead of treating it as zero", () => {
    // Given
    const value = "   ";

    // When & Then
    expect(() => getBigInt(value)).toThrow(/invalid BigNumberish string/);
  });

  it("rejects a string with surrounding whitespace", () => {
    // Given
    const value = " 12 ";

    // When & Then
    expect(() => getBigInt(value)).toThrow(/invalid BigNumberish string/);
  });
});

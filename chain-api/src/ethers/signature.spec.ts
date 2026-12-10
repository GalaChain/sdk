import { Signature } from "./signature";

describe("Signature.from", () => {
  it("rejects a raw signature string of the wrong width before decoding it", () => {
    // Given
    const oversized = "0x" + "ab".repeat(100_000);

    // When & Then
    expect(() => Signature.from(oversized)).toThrow("invalid raw signature length");
  });

  it("parses a 65-byte raw signature", () => {
    // Given
    const raw = "0x" + "11".repeat(32) + "22".repeat(32) + "1b";

    // When
    const signature = Signature.from(raw);

    // Then
    expect(signature.r).toEqual("0x" + "11".repeat(32));
    expect(signature.v).toEqual(27);
  });
});

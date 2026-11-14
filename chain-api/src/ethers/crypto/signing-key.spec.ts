import { ec as EC } from "elliptic";

import { SigningKey } from "./signing-key";

describe("SigningKey.recoverPublicKey", () => {
  const ec = new EC("secp256k1");
  const privateKey = "01".repeat(32);
  const digest = "11".repeat(32);

  function buildSignature(rHex: string, sHex: string, v: number): string {
    return "0x" + rHex + sHex + v.toString(16).padStart(2, "0");
  }

  it("should recover the public key for a well-formed signature", () => {
    // Given
    const keyPair = ec.keyFromPrivate(privateKey, "hex");
    const sig = ec.sign(digest, keyPair, { canonical: true });
    const r = sig.r.toString(16).padStart(64, "0");
    const s = sig.s.toString(16).padStart(64, "0");
    const signature = buildSignature(r, s, 27 + (sig.recoveryParam ?? 0));

    // When
    const recovered = SigningKey.recoverPublicKey("0x" + digest, signature);

    // Then
    expect(recovered).toEqual(SigningKey.computePublicKey("0x" + privateKey));
  });

  it("should reject a signature whose r scalar is zero", () => {
    // Given
    const signature = buildSignature("00".repeat(32), "01".repeat(32), 27);

    // When & Then
    expect(() => SigningKey.recoverPublicKey("0x" + digest, signature)).toThrow("invalid signature r");
  });

  it("should reject a signature whose s scalar is zero", () => {
    // Given
    const signature = buildSignature("01".repeat(32), "00".repeat(32), 27);

    // When & Then
    expect(() => SigningKey.recoverPublicKey("0x" + digest, signature)).toThrow("invalid signature s");
  });

  it("should reject a signature whose r scalar reaches the group order", () => {
    // Given
    const groupOrder = "fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141";
    const signature = buildSignature(groupOrder, "01".repeat(32), 27);

    // When & Then
    expect(() => SigningKey.recoverPublicKey("0x" + digest, signature)).toThrow("invalid signature r");
  });
});

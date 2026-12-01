/**
 *  Add details about signing here.
 *
 *  @_subsection: api/crypto:Signing  [about-signing]
 */

/*
 I changed this to save us a bit of space rather than import another keccak lib  
//import { secp256k1 } from "@noble/curves/secp256k1";
*/
//I used to use this:
import { ec as EC } from "elliptic";

import { assertArgument } from "../errors";
import { Signature, SignatureLike } from "../signature";
import { BytesLike, dataLength, getBytes, getBytesCopy, hexlify } from "../utils/data";

// The order of the secp256k1 group; valid signature scalars are in [1, N - 1].
const SECP256K1_N = BigInt("0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141");

/**
 *  A **SigningKey** provides high-level access to the elliptic curve
 *  cryptography (ECC) operations and key management.
 */
export class SigningKey {
  #privateKey: string;

  /**
   *  Creates a new **SigningKey** for %%privateKey%%.
   */
  constructor(privateKey: BytesLike) {
    assertArgument(dataLength(privateKey) === 32, "invalid private key", "privateKey", "[REDACTED]");
    this.#privateKey = hexlify(privateKey);
  }

  /**
   *  The private key.
   */
  get privateKey(): string {
    return this.#privateKey;
  }

  /**
   *  The uncompressed public key.
   *
   * This will always begin with the prefix ``0x04`` and be 132
   * characters long (the ``0x`` prefix and 130 hexadecimal nibbles).
   */
  get publicKey(): string {
    return SigningKey.computePublicKey(this.#privateKey);
  }

  /**
   *  The compressed public key.
   *
   *  This will always begin with either the prefix ``0x02`` or ``0x03``
   *  and be 68 characters long (the ``0x`` prefix and 33 hexadecimal
   *  nibbles)
   */
  get compressedPublicKey(): string {
    return SigningKey.computePublicKey(this.#privateKey, true);
  }

  /**
   *  Compute the public key for %%key%%, optionally %%compressed%%.
   *
   *  The %%key%% may be any type of key, a raw public key, a
   *  compressed/uncompressed public key or private key.
   *
   *  @example:
   *    sign = new SigningKey(id("some-secret"));
   *
   *    // Compute the uncompressed public key for a private key
   *    SigningKey.computePublicKey(sign.privateKey)
   *    //_result:
   *
   *    // Compute the compressed public key for a private key
   *    SigningKey.computePublicKey(sign.privateKey, true)
   *    //_result:
   *
   *    // Compute the uncompressed public key
   *    SigningKey.computePublicKey(sign.publicKey, false);
   *    //_result:
   *
   *    // Compute the Compressed a public key
   *    SigningKey.computePublicKey(sign.publicKey, true);
   *    //_result:
   */
  /**
   *  Compute the public key for %%key%%, optionally %%compressed%%.
   *
   *  The %%key%% may be any type of key, a raw public key, a
   *  compressed/uncompressed public key or private key.
   */
  static computePublicKey(key: BytesLike, compressed = false): string {
    let bytes = getBytes(key, "key");

    // private key
    if (bytes.length === 32) {
      const ec = new EC("secp256k1");
      const keyPair = ec.keyFromPrivate(bytes);
      const pubKey = keyPair.getPublic(compressed, "hex");
      return "0x" + pubKey;
    }

    // raw public key; use uncompressed key with 0x04 prefix
    if (bytes.length === 64) {
      const pub = new Uint8Array(65);
      pub[0] = 0x04;
      pub.set(bytes, 1);
      bytes = pub;
    }

    const ec = new EC("secp256k1");
    const point = ec.keyFromPublic(bytes).getPublic();
    return "0x" + point.encode("hex", compressed);
  }

  /**
   *  Returns the public key for the private key which produced the
   *  %%signature%% for the given %%digest%%.
   *
   *  The ``r`` and ``s`` scalars are required to lie in the valid range
   *  ``[1, N - 1]`` for the secp256k1 group order ``N``. A recovered key
   *  only proves the signature is well-formed; callers must still verify
   *  it against the expected signer with the intended validity checks.
   */
  static recoverPublicKey(digest: BytesLike, signature: SignatureLike): string {
    assertArgument(dataLength(digest) === 32, "invalid digest length", "digest", digest);

    const sig = Signature.from(signature);

    const r = BigInt(sig.r);
    const s = BigInt(sig.s);
    assertArgument(r > BigInt(0) && r < SECP256K1_N, "invalid signature r", "signature", signature);
    assertArgument(s > BigInt(0) && s < SECP256K1_N, "invalid signature s", "signature", signature);

    const recoveryParam = sig.yParity === 1 ? 1 : 0;

    const ec = new EC("secp256k1");
    const recoveredKey = ec.recoverPubKey(
      getBytesCopy(digest),
      {
        r: sig.r.substring(2),
        s: sig.s.substring(2),
        recoveryParam: sig.yParity
      },
      recoveryParam
    );

    return "0x" + recoveredKey.encode("hex", false);
  }

  /**
   *  Returns the point resulting from adding the ellipic curve points
   *  %%p0%% and %%p1%%.
   *
   *  This is not a common function most developers should require, but
   *  can be useful for certain privacy-specific techniques.
   *
   *  For example, it is used by [[HDNodeWallet]] to compute child
   *  addresses from parent public keys and chain codes.
   */
  static addPoints(p0: BytesLike, p1: BytesLike, compressed = false): string {
    const ec = new EC("secp256k1");
    const pub0 = ec.keyFromPublic(SigningKey.computePublicKey(p0).substring(2), "hex").getPublic();
    const pub1 = ec.keyFromPublic(SigningKey.computePublicKey(p1).substring(2), "hex").getPublic();
    const sum = pub0.add(pub1);

    return "0x" + sum.encode("hex", compressed);
  }
}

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
import eth from "./eth";
import { ethereumPersonalSignPrefix, getPayloadToSign, personalSignMessage } from "./getPayloadToSign";
import mlDsa65 from "./mlDsa65";

/** Verifies a secp256k1 or ML-DSA-65 signature, depending on the public key type. */
function isValidSignature(signature: string, obj: object, publicKey: string): boolean {
  if (mlDsa65.isPublicKey(publicKey)) {
    return mlDsa65.isValid(signature, obj, publicKey);
  }
  return eth.isValid(signature, obj, publicKey);
}

/** Signs with a secp256k1 or ML-DSA-65 key, depending on the private key type. */
function getSignature(obj: object, privateKey: string | Buffer): string {
  if (typeof privateKey === "string" && mlDsa65.isSecretKey(privateKey)) {
    return mlDsa65.getSignature(obj, privateKey);
  }
  const keyBuff = typeof privateKey === "string" ? eth.normalizePrivateKey(privateKey) : privateKey;
  return eth.getSignature(obj, keyBuff);
}

export default {
  ...eth,
  ethereumPersonalSignPrefix,
  getPayloadToSign,
  personalSignMessage,
  isValidSignature,
  getSignature,
  mlDsa65
} as const;

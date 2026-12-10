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
import { signatures } from "../utils";
import { asValidUserAlias } from "./UserAlias";
import { UpdatePublicKeyDto, createValidSubmitDTO } from "./dtos";

it("should allow to sign and verify public key with different signing schemes", async () => {
  // Given
  const pk1 = signatures.genKeyPair();
  const pk2 = signatures.genKeyPair();
  const userAlias = asValidUserAlias(`eth|${signatures.getEthAddress(pk1.publicKey)}`);
  const dto = (await createValidSubmitDTO(UpdatePublicKeyDto, { publicKey: pk2.publicKey, userAlias }))
    .withPublicKeySignedBy(pk2.privateKey)
    .signed(pk1.privateKey);

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { publicKeySignature, ...dtoWithoutPublicKeySignature } = dto;

  // When
  const regularSignatureValid = dto.isSignatureValid(pk1.publicKey);
  const publicKeySignatureValid = signatures.isValidSignature(
    dto.publicKeySignature ?? "",
    dtoWithoutPublicKeySignature,
    pk2.publicKey
  );

  // Then
  expect(regularSignatureValid).toBe(true);
  expect(publicKeySignatureValid).toBe(true);
});

it("refuses to add the signer public key for a DER signature after the new-key proof", async () => {
  // Given
  const current = signatures.genKeyPair();
  const next = signatures.genKeyPair();
  const userAlias = asValidUserAlias(`eth|${signatures.getEthAddress(current.publicKey)}`);
  const dto = (
    await createValidSubmitDTO(UpdatePublicKeyDto, { publicKey: next.publicKey, userAlias })
  ).withPublicKeySignedBy(next.privateKey);

  // When & Then
  expect(() => dto.signed(current.privateKey, true)).toThrow(/after publicKeySignature was created/);
});

it("keeps the new-key proof valid for a DER signature when the signer is set first", async () => {
  // Given
  const current = signatures.genKeyPair();
  const next = signatures.genKeyPair();
  const userAlias = asValidUserAlias(`eth|${signatures.getEthAddress(current.publicKey)}`);
  const unsigned = await createValidSubmitDTO(UpdatePublicKeyDto, {
    publicKey: next.publicKey,
    userAlias,
    signerPublicKey: current.publicKey
  });

  // When
  const dto = unsigned.withPublicKeySignedBy(next.privateKey).signed(current.privateKey, true);

  // Then
  const proofValid = signatures.isValidSignature(
    dto.publicKeySignature ?? "",
    signatures.newKeyProofPayload(dto),
    next.publicKey
  );
  expect(proofValid).toBe(true);
});

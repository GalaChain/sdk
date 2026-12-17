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
import {
  ChainCallDTO,
  DEV_SIGNING_DOMAIN,
  GetMyProfileDto,
  RegisterUserDto,
  SubmitCallDTO,
  TokenBalance,
  UpdatePublicKeyDto,
  UpdateUserRolesDto,
  UserAlias,
  UserProfile,
  UserRef,
  asValidUserAlias,
  createValidChainObject,
  createValidSubmitDTO,
  signatures
} from "@gala-chain/api";
import {
  TestChaincode,
  transactionErrorKey,
  transactionErrorMessageContains,
  transactionSuccess
} from "@gala-chain/test";
import BigNumber from "bignumber.js";
import { randomUUID } from "crypto";

import { PublicKeyService } from "../services";
import { invalidatedUserAlias } from "../services/resolveUserAlias";
import { currency } from "../testdata/index";
import { GalaChainContext } from "../types";
import { GalaContract } from "./GalaContract";
import { Submit } from "./GalaTransaction";
import { PublicKeyContract } from "./PublicKeyContract";
import { getPublicKey, getUserProfile } from "./authenticate.testutils.spec";

/**
 * A user moves from a secp256k1 key to an ML-DSA-65 key, or registers with one.
 *
 * Each top-level describe block is one story. Its tests share one chaincode and run
 * in order, each one continuing from the state the previous one left.
 *
 * What the flow shows:
 * - An existing user switches to ML-DSA-65 with UpdatePublicKey, and keeps the alias.
 *   A new client| user may register with an ML-DSA-65 key directly.
 * - An ML-DSA-65 key cannot be recovered from a signature, and is too large to send
 *   with every call, so ML-DSA-65 DTOs carry signerAddress. The chain verifies them
 *   against the key stored for the user. signerPublicKey with an ML-DSA-65 key is
 *   rejected.
 * - The address of an ML-DSA-65 key is keccak256 of the raw key, last 20 bytes, like
 *   for secp256k1. It is only a profile index: a different key with the same address
 *   is rejected, because every login compares the key with the stored one.
 */

class TestContract extends GalaContract {
  constructor() {
    super("TestContract", "0.0.1");
  }

  @Submit({ in: SubmitCallDTO, out: "string" })
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  public async WhoAmI(ctx: GalaChainContext, dto: SubmitCallDTO): Promise<string> {
    return ctx.callingUser;
  }
}

interface KeyPair {
  privateKey: string;
  publicKey: string;
}

/**
 * Signs a DTO. A secp256k1 key needs no signerAddress, since the chain recovers the
 * key from the signature. An ML-DSA-65 key needs signerAddress.
 */
function signedBy<T extends ChainCallDTO>(dto: T, key: KeyPair, signerAddress?: string): T {
  const withSigner = signerAddress ? dto.withSigner(signerAddress as UserRef) : dto;
  return withSigner.signed(key.privateKey);
}

async function whoAmIDto(key: KeyPair, signerAddress?: string): Promise<SubmitCallDTO> {
  const dto = await createValidSubmitDTO(SubmitCallDTO, {});
  return signedBy(dto.withOperation("asset-channel_basic-asset_TestContract:WhoAmI"), key, signerAddress);
}

function getMyProfileDto(key: KeyPair, signerAddress?: string): GetMyProfileDto {
  const dto = new GetMyProfileDto();
  return signedBy(
    dto.withOperation("asset-channel_basic-asset_PublicKeyContract:GetMyProfile"),
    key,
    signerAddress
  );
}

/**
 * UpdatePublicKey signed by the current key, with the new-key proof signed by `proofKey`.
 * signerAddress is set before the proof, because the proof covers it too.
 */
async function updatePublicKeyDto(p: {
  userAlias: UserAlias;
  newPublicKey: string;
  proofKey: KeyPair;
  currentKey: KeyPair;
  currentSignerAddress?: string;
}): Promise<UpdatePublicKeyDto> {
  const dto = await createValidSubmitDTO(UpdatePublicKeyDto, {
    publicKey: p.newPublicKey,
    userAlias: p.userAlias
  });
  const withOperation = dto.withOperation("asset-channel_basic-asset_PublicKeyContract:UpdatePublicKey");
  const withSigner = p.currentSignerAddress
    ? withOperation.withSigner(p.currentSignerAddress as UserRef)
    : withOperation;
  return withSigner.withPublicKeySignedBy(p.proofKey.privateKey).signed(p.currentKey.privateKey);
}

async function registerUserDto(userAlias: UserAlias, key: KeyPair): Promise<RegisterUserDto> {
  const dto = await createValidSubmitDTO(RegisterUserDto, { user: userAlias, publicKey: key.publicKey });
  return dto
    .withOperation("asset-channel_basic-asset_PublicKeyContract:RegisterUser")
    .withPublicKeySignedBy(key.privateKey)
    .signed(process.env.DEV_ADMIN_PRIVATE_KEY as string);
}

/** WhoAmI as a multisig, with one vote per key, in order. */
async function multisigWhoAmIDto(multisigAlias: UserAlias, ...votes: KeyPair[]): Promise<SubmitCallDTO> {
  const dto = (await createValidSubmitDTO(SubmitCallDTO, {}))
    .withOperation("asset-channel_basic-asset_TestContract:WhoAmI")
    .withSigner(multisigAlias);
  dto.dtoExpiresAt = Date.now() + 60_000;
  return votes.reduce((signed, key) => signed.signed(key.privateKey), dto);
}

/** Writes a user profile at an address directly into state, bypassing the contract. */
async function putUserProfile(state: Record<string, string>, address: string, userAlias: UserAlias) {
  const profile = await createValidChainObject(UserProfile, {
    alias: userAlias,
    ethAddress: address,
    roles: Array.from(UserProfile.DEFAULT_ROLES),
    signatureQuorum: 1
  });
  state[`\u0000GCUP\u0000${address}\u0000`] = profile.serialize();
}

describe("eth| user migrates to ML-DSA-65", () => {
  const state: Record<string, string> = {};
  const chaincode = new TestChaincode([PublicKeyContract, TestContract], state);

  // eth| users don't need registration: the alias comes from the secp256k1 key
  const secpKey = signatures.genKeyPair();
  const secpAddress = signatures.getEthAddress(secpKey.publicKey);
  const userAlias = asValidUserAlias(`eth|${secpAddress}`);

  const mlDsaKey = signatures.mlDsa65.genKeyPair();
  const mlDsaAddress = signatures.mlDsa65.getAddress(mlDsaKey.publicKey);

  it("should authenticate the user with the secp256k1 key before rotation", async () => {
    // Given
    const dto = await whoAmIDto(secpKey);

    // When
    const response = await chaincode.invoke("TestContract:WhoAmI", dto);

    // Then
    expect(response).toEqual(transactionSuccess(userAlias));
  });

  it("should reject rotation when the new-key proof is signed by a different ML-DSA-65 key", async () => {
    // Given
    const otherMlDsaKey = signatures.mlDsa65.genKeyPair();
    const dto = await updatePublicKeyDto({
      userAlias,
      newPublicKey: mlDsaKey.publicKey,
      proofKey: otherMlDsaKey,
      currentKey: secpKey
    });

    // When
    const response = await chaincode.invoke("PublicKeyContract:UpdatePublicKey", dto);

    // Then
    expect(response).toEqual(transactionErrorKey("VALIDATION_FAILED"));
    expect(response).toEqual(transactionErrorMessageContains("Invalid public key signature"));

    // No key is stored: the user is still an unregistered eth| user
    expect(await getPublicKey(chaincode, userAlias)).toEqual(transactionErrorKey("PK_NOT_FOUND"));
  });

  it("should rotate to the ML-DSA-65 key, signed with the secp256k1 key", async () => {
    // Given
    const dto = await updatePublicKeyDto({
      userAlias,
      newPublicKey: mlDsaKey.publicKey,
      proofKey: mlDsaKey,
      currentKey: secpKey
    });

    // When
    const response = await chaincode.invoke("PublicKeyContract:UpdatePublicKey", dto);

    // Then
    expect(response).toEqual(transactionSuccess());

    // ML-DSA-65 key is stored under the alias
    expect(await getPublicKey(chaincode, userAlias)).toEqual(
      transactionSuccess({ publicKey: PublicKeyService.normalizePublicKey(mlDsaKey.publicKey) })
    );

    // Profile is moved to the address of the ML-DSA-65 key, and keeps the alias
    const profile = await getUserProfile(chaincode, mlDsaAddress);
    expect(profile).toEqual(transactionSuccess(expect.objectContaining({ alias: userAlias })));

    // An ML-DSA-65 key has no Ethereum address
    expect(profile).not.toEqual(
      transactionSuccess(expect.objectContaining({ ethAddress: expect.anything() }))
    );

    // Profile at the secp256k1 address is invalidated
    expect(await getUserProfile(chaincode, secpAddress)).toEqual(
      transactionSuccess(expect.objectContaining({ alias: invalidatedUserAlias }))
    );
  });

  it("should return the profile for an ML-DSA-65 signature with the new address", async () => {
    // Given
    const dto = getMyProfileDto(mlDsaKey, mlDsaAddress);

    // When
    const response = await chaincode.invoke("PublicKeyContract:GetMyProfile", dto);

    // Then
    expect(response).toEqual(
      transactionSuccess(
        expect.objectContaining({
          alias: userAlias,
          roles: Array.from(UserProfile.DEFAULT_ROLES).sort()
        })
      )
    );
    expect(response).not.toEqual(
      transactionSuccess(expect.objectContaining({ ethAddress: expect.anything() }))
    );
  });

  it("should accept the new address as signerAddress, bare or with the eth| prefix", async () => {
    // Given
    const bareAddressDto = await whoAmIDto(mlDsaKey, mlDsaAddress);
    const prefixedAddressDto = await whoAmIDto(mlDsaKey, `eth|${mlDsaAddress}`);

    // When
    const bareAddressResponse = await chaincode.invoke("TestContract:WhoAmI", bareAddressDto);
    const prefixedAddressResponse = await chaincode.invoke("TestContract:WhoAmI", prefixedAddressDto);

    // Then
    expect(bareAddressResponse).toEqual(transactionSuccess(userAlias));
    expect(prefixedAddressResponse).toEqual(transactionSuccess(userAlias));
  });

  it("should reject the old eth| alias as signerAddress, because its profile is invalidated", async () => {
    // Given
    const dto = await whoAmIDto(mlDsaKey, userAlias);

    // When
    const response = await chaincode.invoke("TestContract:WhoAmI", dto);

    // Then
    expect(response).toEqual(transactionErrorKey("PK_MISSING"));
  });

  it("should reject the old secp256k1 key", async () => {
    // Given
    const dto = await whoAmIDto(secpKey);

    // When
    const response = await chaincode.invoke("TestContract:WhoAmI", dto);

    // Then
    expect(response).toEqual(transactionErrorKey("RETIRED_PUBLIC_KEY"));
  });

  it("should reject an ML-DSA-65 key in signerPublicKey, registered or not", async () => {
    // Given
    const unregisteredMlDsaKey = signatures.mlDsa65.genKeyPair();

    // sign() refuses ML-DSA-65 without signerAddress, so build the DTOs by hand
    async function withSignerPublicKey(key: KeyPair): Promise<SubmitCallDTO> {
      const dto = (await createValidSubmitDTO(SubmitCallDTO, {})).withOperation(
        "asset-channel_basic-asset_TestContract:WhoAmI"
      );
      dto.domainName = DEV_SIGNING_DOMAIN;
      dto.signerPublicKey = key.publicKey;
      dto.signature = signatures.mlDsa65.getSignature(dto, key.privateKey);
      return dto;
    }

    const registeredKeyDto = await withSignerPublicKey(mlDsaKey);
    const unregisteredKeyDto = await withSignerPublicKey(unregisteredMlDsaKey);

    // When
    const registeredKeyResponse = await chaincode.invoke("TestContract:WhoAmI", registeredKeyDto);
    const unregisteredKeyResponse = await chaincode.invoke("TestContract:WhoAmI", unregisteredKeyDto);

    // Then
    expect(registeredKeyResponse).toEqual(transactionErrorKey("ML_DSA_SIGNER_PUBLIC_KEY_NOT_ALLOWED"));
    expect(unregisteredKeyResponse).toEqual(transactionErrorKey("ML_DSA_SIGNER_PUBLIC_KEY_NOT_ALLOWED"));
  });

  it("should reject a tampered payload, and a signature by a different ML-DSA-65 key", async () => {
    // Given
    const tamperedDto = await whoAmIDto(mlDsaKey, mlDsaAddress);
    tamperedDto.dtoExpiresAt = Date.now() + 60_000; // signed field, changed after signing

    const otherMlDsaKey = signatures.mlDsa65.genKeyPair();
    const otherKeyDto = await whoAmIDto(otherMlDsaKey, mlDsaAddress);

    // When
    const tamperedResponse = await chaincode.invoke("TestContract:WhoAmI", tamperedDto);
    const otherKeyResponse = await chaincode.invoke("TestContract:WhoAmI", otherKeyDto);

    // Then
    expect(tamperedResponse).toEqual(transactionErrorKey("PK_INVALID_SIGNATURE"));
    expect(otherKeyResponse).toEqual(transactionErrorKey("PK_INVALID_SIGNATURE"));
  });

  it("should reject a secp256k1 key whose address collides with the user's address", async () => {
    // Given
    // A real collision is infeasible to find, so simulate one: put the user's profile at
    // the address of a fresh secp256k1 key, as if that key had the same address.
    const collidingKey = signatures.genKeyPair();
    const collidingAddress = signatures.getEthAddress(collidingKey.publicKey);
    await putUserProfile(state, collidingAddress, userAlias);

    const dto = await whoAmIDto(collidingKey);

    // When
    const response = await chaincode.invoke("TestContract:WhoAmI", dto);

    // Then
    // Without the stored-key comparison in authenticate, this would return the user's alias
    expect(response).toEqual(transactionErrorKey("STORED_PUBLIC_KEY_MISMATCH"));
  });

  it("should rotate from one ML-DSA-65 key to another", async () => {
    // Given
    const nextMlDsaKey = signatures.mlDsa65.genKeyPair();
    const nextMlDsaAddress = signatures.mlDsa65.getAddress(nextMlDsaKey.publicKey);

    const dto = await updatePublicKeyDto({
      userAlias,
      newPublicKey: nextMlDsaKey.publicKey,
      proofKey: nextMlDsaKey,
      currentKey: mlDsaKey,
      currentSignerAddress: mlDsaAddress
    });

    // When
    const response = await chaincode.invoke("PublicKeyContract:UpdatePublicKey", dto);

    // Then
    expect(response).toEqual(transactionSuccess());

    expect(await getPublicKey(chaincode, userAlias)).toEqual(
      transactionSuccess({ publicKey: PublicKeyService.normalizePublicKey(nextMlDsaKey.publicKey) })
    );

    // New key works with its own address
    const nextKeyDto = await whoAmIDto(nextMlDsaKey, nextMlDsaAddress);
    expect(await chaincode.invoke("TestContract:WhoAmI", nextKeyDto)).toEqual(transactionSuccess(userAlias));

    // Previous ML-DSA-65 key and its address no longer work
    const previousKeyDto = await whoAmIDto(mlDsaKey, mlDsaAddress);
    expect(await chaincode.invoke("TestContract:WhoAmI", previousKeyDto)).toEqual(
      transactionErrorKey("PK_MISSING")
    );
  });
});

describe("client| user migrates to ML-DSA-65", () => {
  const chaincode = new TestChaincode([PublicKeyContract, TestContract]);

  const userAlias = asValidUserAlias(`client|user-${randomUUID()}`);
  const secpKey = signatures.genKeyPair();

  const mlDsaKey = signatures.mlDsa65.genKeyPair();
  const mlDsaAddress = signatures.mlDsa65.getAddress(mlDsaKey.publicKey);

  it("should register the user with a secp256k1 key", async () => {
    // Given
    const dto = await registerUserDto(userAlias, secpKey);

    // When
    const response = await chaincode.invoke("PublicKeyContract:RegisterUser", dto);

    // Then
    expect(response).toEqual(transactionSuccess(userAlias));
    expect(await chaincode.invoke("TestContract:WhoAmI", await whoAmIDto(secpKey))).toEqual(
      transactionSuccess(userAlias)
    );
  });

  it("should rotate to the ML-DSA-65 key", async () => {
    // Given
    const dto = await updatePublicKeyDto({
      userAlias,
      newPublicKey: mlDsaKey.publicKey,
      proofKey: mlDsaKey,
      currentKey: secpKey
    });

    // When
    const response = await chaincode.invoke("PublicKeyContract:UpdatePublicKey", dto);

    // Then
    expect(response).toEqual(transactionSuccess());
    expect(await getPublicKey(chaincode, userAlias)).toEqual(
      transactionSuccess({ publicKey: PublicKeyService.normalizePublicKey(mlDsaKey.publicKey) })
    );
  });

  it("should accept the alias or the new address as signerAddress", async () => {
    // Given
    const aliasDto = await whoAmIDto(mlDsaKey, userAlias);
    const addressDto = await whoAmIDto(mlDsaKey, mlDsaAddress);

    // When
    const aliasResponse = await chaincode.invoke("TestContract:WhoAmI", aliasDto);
    const addressResponse = await chaincode.invoke("TestContract:WhoAmI", addressDto);

    // Then
    expect(aliasResponse).toEqual(transactionSuccess(userAlias));
    expect(addressResponse).toEqual(transactionSuccess(userAlias));
  });

  it("should reject the old secp256k1 key", async () => {
    // Given
    const dto = await whoAmIDto(secpKey);

    // When
    const response = await chaincode.invoke("TestContract:WhoAmI", dto);

    // Then
    expect(response).toEqual(transactionErrorKey("RETIRED_PUBLIC_KEY"));
  });
  it("should keep the profile at the ML-DSA-65 address when roles change", async () => {
    // Given
    const roles = [...UserProfile.DEFAULT_ROLES, "CUSTOM_ROLE"].sort();
    const dto = (await createValidSubmitDTO(UpdateUserRolesDto, { user: userAlias, roles }))
      .withOperation("asset-channel_basic-asset_PublicKeyContract:UpdateUserRoles")
      .signed(process.env.DEV_ADMIN_PRIVATE_KEY as string);

    // When
    const response = await chaincode.invoke("PublicKeyContract:UpdateUserRoles", dto);

    // Then
    expect(response).toEqual(transactionSuccess());
    expect(await getUserProfile(chaincode, mlDsaAddress)).toEqual(
      transactionSuccess(expect.objectContaining({ alias: userAlias, roles }))
    );
    expect(await chaincode.invoke("TestContract:WhoAmI", await whoAmIDto(mlDsaKey, userAlias))).toEqual(
      transactionSuccess(userAlias)
    );
  });
});

describe("client| user registers with ML-DSA-65", () => {
  const chaincode = new TestChaincode([PublicKeyContract, TestContract]);

  const userAlias = asValidUserAlias(`client|user-${randomUUID()}`);
  const mlDsaKey = signatures.mlDsa65.genKeyPair();
  const mlDsaAddress = signatures.mlDsa65.getAddress(mlDsaKey.publicKey);

  it("should reject registration when the new-key proof is signed by a different ML-DSA-65 key", async () => {
    // Given
    const otherKey = signatures.mlDsa65.genKeyPair();
    const dto = await registerUserDto(userAlias, { ...otherKey, publicKey: mlDsaKey.publicKey });

    // When
    const response = await chaincode.invoke("PublicKeyContract:RegisterUser", dto);

    // Then
    expect(response).toEqual(transactionErrorKey("VALIDATION_FAILED"));
    expect(response).toEqual(transactionErrorMessageContains("Invalid ML-DSA-65 public key signature"));
  });

  it("should register the user with an ML-DSA-65 key", async () => {
    // Given
    const dto = await registerUserDto(userAlias, mlDsaKey);

    // When
    const response = await chaincode.invoke("PublicKeyContract:RegisterUser", dto);

    // Then
    expect(response).toEqual(transactionSuccess(userAlias));
    expect(await getPublicKey(chaincode, userAlias)).toEqual(
      transactionSuccess({ publicKey: PublicKeyService.normalizePublicKey(mlDsaKey.publicKey) })
    );
  });

  it("should accept the alias or the address as signerAddress", async () => {
    // When & Then
    expect(await chaincode.invoke("TestContract:WhoAmI", await whoAmIDto(mlDsaKey, userAlias))).toEqual(
      transactionSuccess(userAlias)
    );
    expect(await chaincode.invoke("TestContract:WhoAmI", await whoAmIDto(mlDsaKey, mlDsaAddress))).toEqual(
      transactionSuccess(userAlias)
    );
  });

  it("should return a profile without ethAddress", async () => {
    // When
    const response = await chaincode.invoke(
      "PublicKeyContract:GetMyProfile",
      getMyProfileDto(mlDsaKey, mlDsaAddress)
    );

    // Then
    expect(response).toEqual(transactionSuccess(expect.objectContaining({ alias: userAlias })));
    expect(response).not.toEqual(
      transactionSuccess(expect.objectContaining({ ethAddress: expect.anything() }))
    );
  });

  it("should reject registering the same ML-DSA-65 key under another alias", async () => {
    // Given
    const otherAlias = asValidUserAlias(`client|user-${randomUUID()}`);
    const dto = await registerUserDto(otherAlias, mlDsaKey);

    // When
    const response = await chaincode.invoke("PublicKeyContract:RegisterUser", dto);

    // Then
    expect(response).toEqual(transactionErrorMessageContains("User profile is already saved"));
  });
});

describe("secp256k1 user (no ML-DSA-65): the stored-key comparison protects it too", () => {
  const state: Record<string, string> = {};
  const chaincode = new TestChaincode([PublicKeyContract, TestContract], state);

  const userAlias = asValidUserAlias(`client|user-${randomUUID()}`);
  const secpKey = signatures.genKeyPair();

  it("should register the user with a secp256k1 key", async () => {
    // Given
    const dto = await registerUserDto(userAlias, secpKey);

    // When
    const response = await chaincode.invoke("PublicKeyContract:RegisterUser", dto);

    // Then
    expect(response).toEqual(transactionSuccess(userAlias));
  });

  it("should reject a different secp256k1 key whose address collides with the user's address", async () => {
    // Given
    // Simulated collision, as in the eth| story above
    const collidingKey = signatures.genKeyPair();
    const collidingAddress = signatures.getEthAddress(collidingKey.publicKey);
    await putUserProfile(state, collidingAddress, userAlias);

    const collidingKeyDto = await whoAmIDto(collidingKey);
    const userKeyDto = await whoAmIDto(secpKey);

    // When
    const collidingKeyResponse = await chaincode.invoke("TestContract:WhoAmI", collidingKeyDto);
    const userKeyResponse = await chaincode.invoke("TestContract:WhoAmI", userKeyDto);

    // Then
    expect(collidingKeyResponse).toEqual(transactionErrorKey("STORED_PUBLIC_KEY_MISMATCH"));
    expect(userKeyResponse).toEqual(transactionSuccess(userAlias));
  });
});

describe("assets sent to the address of an ML-DSA-65 key", () => {
  const userAlias = asValidUserAlias(`client|user-${randomUUID()}`);
  const secpKey = signatures.genKeyPair();

  const mlDsaKey = signatures.mlDsa65.genKeyPair();
  const mlDsaAddress = signatures.mlDsa65.getAddress(mlDsaKey.publicKey);

  // Someone sent tokens to eth|<address of the ML-DSA-65 key> before the rotation
  const classKey = currency.tokenClassKey();
  const balance = new TokenBalance({
    owner: asValidUserAlias(`eth|${mlDsaAddress}`),
    collection: classKey.collection,
    category: classKey.category,
    type: classKey.type,
    additionalKey: classKey.additionalKey
  });
  balance.addQuantity(new BigNumber(1));

  const state: Record<string, string> = { [balance.getCompositeKey()]: balance.serialize() };
  const chaincode = new TestChaincode([PublicKeyContract, TestContract], state);

  it("should not block the rotation", async () => {
    // Given
    await chaincode.invoke("PublicKeyContract:RegisterUser", await registerUserDto(userAlias, secpKey));
    const dto = await updatePublicKeyDto({
      userAlias,
      newPublicKey: mlDsaKey.publicKey,
      proofKey: mlDsaKey,
      currentKey: secpKey
    });

    // When
    const response = await chaincode.invoke("PublicKeyContract:UpdatePublicKey", dto);

    // Then
    // A secp256k1 key would get ORPHANED_STATE here, and its owner could move the assets
    // first, as the eth| user of the address. An ML-DSA-65 key cannot act as that user,
    // so the check would only let anyone block the rotation.
    expect(response).toEqual(transactionSuccess());
    expect(await chaincode.invoke("TestContract:WhoAmI", await whoAmIDto(mlDsaKey, userAlias))).toEqual(
      transactionSuccess(userAlias)
    );
  });

  it("should not block registration with an ML-DSA-65 key", async () => {
    // Given
    const newUserAlias = asValidUserAlias(`client|user-${randomUUID()}`);
    const newKey = signatures.mlDsa65.genKeyPair();
    const newAddress = signatures.mlDsa65.getAddress(newKey.publicKey);
    const newBalance = new TokenBalance({ ...balance, owner: asValidUserAlias(`eth|${newAddress}`) });
    newBalance.addQuantity(new BigNumber(1));
    state[newBalance.getCompositeKey()] = newBalance.serialize();

    // When
    const response = await chaincode.invoke(
      "PublicKeyContract:RegisterUser",
      await registerUserDto(newUserAlias, newKey)
    );

    // Then
    expect(response).toEqual(transactionSuccess(newUserAlias));
  });
});

describe("multisig member migrates to ML-DSA-65", () => {
  const chaincode = new TestChaincode([PublicKeyContract, TestContract]);

  const memberAlias = asValidUserAlias(`client|member-${randomUUID()}`);
  const memberSecpKey = signatures.genKeyPair();
  const memberMlDsaKey = signatures.mlDsa65.genKeyPair();

  const otherMemberAlias = asValidUserAlias(`client|other-member-${randomUUID()}`);
  const otherMemberKey = signatures.genKeyPair();

  const multisigAlias = asValidUserAlias(`client|multisig-${randomUUID()}`);

  it("should register a 2-of-2 multisig of two secp256k1 users", async () => {
    // Given
    await chaincode.invoke(
      "PublicKeyContract:RegisterUser",
      await registerUserDto(memberAlias, memberSecpKey)
    );
    await chaincode.invoke(
      "PublicKeyContract:RegisterUser",
      await registerUserDto(otherMemberAlias, otherMemberKey)
    );
    const dto = (
      await createValidSubmitDTO(RegisterUserDto, {
        user: multisigAlias,
        signers: [memberAlias, otherMemberAlias],
        signatureQuorum: 2
      })
    )
      .withOperation("asset-channel_basic-asset_PublicKeyContract:RegisterUser")
      .signed(process.env.DEV_ADMIN_PRIVATE_KEY as string);

    // When
    const response = await chaincode.invoke("PublicKeyContract:RegisterUser", dto);

    // Then
    expect(response).toEqual(transactionSuccess(multisigAlias));
    expect(
      await chaincode.invoke(
        "TestContract:WhoAmI",
        await multisigWhoAmIDto(multisigAlias, memberSecpKey, otherMemberKey)
      )
    ).toEqual(transactionSuccess(multisigAlias));
  });

  it("should rotate one member to the ML-DSA-65 key", async () => {
    // Given
    const dto = await updatePublicKeyDto({
      userAlias: memberAlias,
      newPublicKey: memberMlDsaKey.publicKey,
      proofKey: memberMlDsaKey,
      currentKey: memberSecpKey
    });

    // When
    const response = await chaincode.invoke("PublicKeyContract:UpdatePublicKey", dto);

    // Then
    expect(response).toEqual(transactionSuccess());
  });

  it("should accept the ML-DSA-65 vote together with the secp256k1 vote", async () => {
    // Given
    const dto = await multisigWhoAmIDto(multisigAlias, memberMlDsaKey, otherMemberKey);

    // When
    const response = await chaincode.invoke("TestContract:WhoAmI", dto);

    // Then
    expect(response).toEqual(transactionSuccess(multisigAlias));
  });

  it("should count a single ML-DSA-65 vote as one signature", async () => {
    // Given
    const dto = await multisigWhoAmIDto(multisigAlias, memberMlDsaKey);

    // When
    const response = await chaincode.invoke("TestContract:WhoAmI", dto);

    // Then
    expect(response).toEqual(transactionErrorMessageContains("got 1, required 2"));
  });

  it("should reject the retired secp256k1 vote", async () => {
    // Given
    const dto = await multisigWhoAmIDto(multisigAlias, memberSecpKey, otherMemberKey);

    // When
    const response = await chaincode.invoke("TestContract:WhoAmI", dto);

    // Then
    expect(response).toEqual(transactionErrorKey("RETIRED_PUBLIC_KEY"));
  });

  it("should reject an ML-DSA-65 vote by a key outside the roster", async () => {
    // Given
    const outsiderKey = signatures.mlDsa65.genKeyPair();
    const dto = await multisigWhoAmIDto(multisigAlias, outsiderKey, otherMemberKey);

    // When
    const response = await chaincode.invoke("TestContract:WhoAmI", dto);

    // Then
    expect(response).toEqual(transactionErrorMessageContains("Cannot recover public key"));
  });

  it("should reject the same ML-DSA-65 vote twice", async () => {
    // Given
    const dto = await multisigWhoAmIDto(multisigAlias, memberMlDsaKey, memberMlDsaKey);

    // When
    const response = await chaincode.invoke("TestContract:WhoAmI", dto);

    // Then
    expect(response).toEqual(transactionErrorMessageContains("Duplicate signer"));
  });
});

describe("multisig of eth| users, one migrates to ML-DSA-65", () => {
  const chaincode = new TestChaincode([PublicKeyContract, TestContract]);

  // eth| members don't need registration: the alias comes from the secp256k1 key
  const ethMemberKey = signatures.genKeyPair();
  const ethMemberAlias = asValidUserAlias(`eth|${signatures.getEthAddress(ethMemberKey.publicKey)}`);

  const migratingMemberSecpKey = signatures.genKeyPair();
  const migratingMemberAlias = asValidUserAlias(
    `eth|${signatures.getEthAddress(migratingMemberSecpKey.publicKey)}`
  );
  const migratingMemberMlDsaKey = signatures.mlDsa65.genKeyPair();

  const multisigAlias = asValidUserAlias(`client|multisig-${randomUUID()}`);

  it("should register a 2-of-2 multisig of two eth| users", async () => {
    // Given
    const dto = (
      await createValidSubmitDTO(RegisterUserDto, {
        user: multisigAlias,
        signers: [ethMemberAlias, migratingMemberAlias],
        signatureQuorum: 2
      })
    )
      .withOperation("asset-channel_basic-asset_PublicKeyContract:RegisterUser")
      .signed(process.env.DEV_ADMIN_PRIVATE_KEY as string);

    // When
    const response = await chaincode.invoke("PublicKeyContract:RegisterUser", dto);

    // Then
    expect(response).toEqual(transactionSuccess(multisigAlias));
  });

  it("should rotate one eth| member to the ML-DSA-65 key", async () => {
    // Given
    const dto = await updatePublicKeyDto({
      userAlias: migratingMemberAlias,
      newPublicKey: migratingMemberMlDsaKey.publicKey,
      proofKey: migratingMemberMlDsaKey,
      currentKey: migratingMemberSecpKey
    });

    // When
    const response = await chaincode.invoke("PublicKeyContract:UpdatePublicKey", dto);

    // Then
    expect(response).toEqual(transactionSuccess());
  });

  it("should accept the eth| secp256k1 vote and the ML-DSA-65 vote, in either order", async () => {
    // Given
    const secpFirst = await multisigWhoAmIDto(multisigAlias, ethMemberKey, migratingMemberMlDsaKey);
    const mlDsaFirst = await multisigWhoAmIDto(multisigAlias, migratingMemberMlDsaKey, ethMemberKey);

    // When
    const secpFirstResponse = await chaincode.invoke("TestContract:WhoAmI", secpFirst);
    const mlDsaFirstResponse = await chaincode.invoke("TestContract:WhoAmI", mlDsaFirst);

    // Then
    expect(secpFirstResponse).toEqual(transactionSuccess(multisigAlias));
    expect(mlDsaFirstResponse).toEqual(transactionSuccess(multisigAlias));
  });

  it("should reject the retired secp256k1 vote of the migrated eth| member", async () => {
    // Given
    const dto = await multisigWhoAmIDto(multisigAlias, ethMemberKey, migratingMemberSecpKey);

    // When
    const response = await chaincode.invoke("TestContract:WhoAmI", dto);

    // Then
    expect(response).toEqual(transactionErrorKey("RETIRED_PUBLIC_KEY"));
  });
});

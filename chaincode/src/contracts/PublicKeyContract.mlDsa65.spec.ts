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
  UpdatePublicKeyDto,
  UserAlias,
  UserProfile,
  UserRef,
  createValidChainObject,
  createValidSubmitDTO,
  signatures
} from "@gala-chain/api";
import { TestChaincode, transactionErrorKey, transactionSuccess } from "@gala-chain/test";
import { randomUUID } from "crypto";

import { GalaChainContext } from "../types";
import { GalaContract } from "./GalaContract";
import { Submit } from "./GalaTransaction";
import { PublicKeyContract } from "./PublicKeyContract";

/**
 * End-to-end flow of a user moving from a secp256k1 key to an ML-DSA-65 key.
 *
 * Read top to bottom: each describe block is one story, and its steps share state.
 *
 * Rules the flow demonstrates:
 * - A user switches to ML-DSA-65 only with UpdatePublicKey and keeps the alias.
 * - ML-DSA-65 keys cannot be recovered from signatures and are too large to send with
 *   every call, so an ML-DSA-65 DTO carries signerAddress. The chain verifies against
 *   the key stored for the user. signerPublicKey with an ML-DSA-65 key is rejected.
 * - The address of an ML-DSA-65 key is keccak256(raw key), last 20 bytes, like for
 *   secp256k1. It is only a profile index: a different key with the same address
 *   is rejected because the stored key is compared on every login.
 */

class TestContract extends GalaContract {
  constructor() {
    super("TestContract", "0.0.1");
  }

  @Submit({ in: SubmitCallDTO, out: "string" })
  public async WhoAmI(ctx: GalaChainContext, dto: SubmitCallDTO): Promise<string> {
    return ctx.callingUser;
  }
}

interface KeyPair {
  privateKey: string;
  publicKey: string;
}

/** Signs as secp256k1 (key recovered from the signature) or as ML-DSA-65 (with signerAddress). */
type Signing = { key: KeyPair; signerAddress?: string };

function sign<T extends ChainCallDTO>(dto: T, signing: Signing): T {
  const withSigner = signing.signerAddress ? dto.withSigner(signing.signerAddress as UserRef) : dto;
  return withSigner.signed(signing.key.privateKey);
}

async function whoAmI(chaincode: TestChaincode, signing: Signing) {
  const dto = (await createValidSubmitDTO(SubmitCallDTO, {})).withOperation(
    "asset-channel_basic-asset_TestContract:WhoAmI"
  );
  return chaincode.invoke("TestContract:WhoAmI", sign(dto, signing));
}

async function getMyProfile(chaincode: TestChaincode, signing: Signing) {
  const dto = new GetMyProfileDto().withOperation("asset-channel_basic-asset_PublicKeyContract:GetMyProfile");
  return chaincode.invoke("PublicKeyContract:GetMyProfile", sign(dto, signing));
}

/**
 * UpdatePublicKey signed by the current key, with the new-key proof signed by `proofKey`.
 * signerAddress is set before the proof, because the proof covers it too.
 */
async function rotate(
  chaincode: TestChaincode,
  p: { userAlias: UserAlias; current: Signing; newPublicKey: string; proofKey: KeyPair }
) {
  let dto = (
    await createValidSubmitDTO(UpdatePublicKeyDto, { publicKey: p.newPublicKey, userAlias: p.userAlias })
  ).withOperation("asset-channel_basic-asset_PublicKeyContract:UpdatePublicKey");
  if (p.current.signerAddress) {
    dto = dto.withSigner(p.current.signerAddress as UserRef);
  }
  const signed = dto.withPublicKeySignedBy(p.proofKey.privateKey).signed(p.current.key.privateKey);
  return chaincode.invoke("PublicKeyContract:UpdatePublicKey", signed);
}

/** Writes a user profile at an address directly into state, bypassing the contract. */
async function putProfileAt(state: Record<string, string>, address: string, alias: UserAlias) {
  const profile = await createValidChainObject(UserProfile, {
    alias,
    ethAddress: address,
    roles: Array.from(UserProfile.DEFAULT_ROLES),
    signatureQuorum: 1
  });
  state[`\u0000GCUP\u0000${address}\u0000`] = profile.serialize();
}

describe("eth| user migrates to ML-DSA-65", () => {
  const state: Record<string, string> = {};
  const chaincode = new TestChaincode([PublicKeyContract, TestContract], state);

  const secpKey = signatures.genKeyPair(); // K1
  const oldAddress = signatures.getEthAddress(secpKey.publicKey); // A1
  const alias = `eth|${oldAddress}` as UserAlias;

  const mlDsaKey = signatures.mlDsa65.genKeyPair(); // M
  const newAddress = signatures.mlDsa65.getAddress(mlDsaKey.publicKey); // A2

  test("Given: eth| user with a secp256k1 key, not registered (eth| users don't need to be)", async () => {
    expect(await whoAmI(chaincode, { key: secpKey })).toEqual(transactionSuccess(alias));
  });

  test("When: rotation proof is signed by a different ML-DSA-65 key, then it is rejected", async () => {
    const response = await rotate(chaincode, {
      userAlias: alias,
      current: { key: secpKey },
      newPublicKey: mlDsaKey.publicKey,
      proofKey: signatures.mlDsa65.genKeyPair()
    });

    expect(response).toEqual(transactionErrorKey("VALIDATION_FAILED"));
    expect(await whoAmI(chaincode, { key: secpKey })).toEqual(transactionSuccess(alias));
  });

  test("When: user rotates to the ML-DSA-65 key, signing with the secp256k1 key", async () => {
    const response = await rotate(chaincode, {
      userAlias: alias,
      current: { key: secpKey },
      newPublicKey: mlDsaKey.publicKey,
      proofKey: mlDsaKey
    });

    expect(response).toEqual(transactionSuccess());
  });

  test("Then: profile keeps the alias, and moves to the address of the ML-DSA-65 key", async () => {
    const response = await getMyProfile(chaincode, { key: mlDsaKey, signerAddress: newAddress });

    expect(response).toEqual(
      transactionSuccess(
        expect.objectContaining({
          alias,
          ethAddress: newAddress,
          roles: Array.from(UserProfile.DEFAULT_ROLES).sort()
        })
      )
    );
  });

  test("Then: ML-DSA-65 signatures work with the new address as signerAddress, bare or eth|", async () => {
    expect(await whoAmI(chaincode, { key: mlDsaKey, signerAddress: newAddress })).toEqual(
      transactionSuccess(alias)
    );
    expect(await whoAmI(chaincode, { key: mlDsaKey, signerAddress: `eth|${newAddress}` })).toEqual(
      transactionSuccess(alias)
    );
  });

  test("Then: the old address is not a valid signerAddress any more (its profile is retired)", async () => {
    const response = await whoAmI(chaincode, { key: mlDsaKey, signerAddress: alias });

    expect(response).toEqual(transactionErrorKey("PK_MISSING"));
  });

  test("Then: the old secp256k1 key is retired", async () => {
    expect(await whoAmI(chaincode, { key: secpKey })).toEqual(transactionErrorKey("RETIRED_PUBLIC_KEY"));
  });

  test("Then: an ML-DSA-65 key in signerPublicKey is rejected, registered or not", async () => {
    for (const key of [mlDsaKey, signatures.mlDsa65.genKeyPair()]) {
      const dto = (await createValidSubmitDTO(SubmitCallDTO, {})).withOperation(
        "asset-channel_basic-asset_TestContract:WhoAmI"
      );
      dto.domainName = DEV_SIGNING_DOMAIN;
      dto.signerPublicKey = key.publicKey;
      dto.signature = signatures.mlDsa65.getSignature(dto, key.privateKey);

      const response = await chaincode.invoke("TestContract:WhoAmI", dto);

      expect(response).toEqual(transactionErrorKey("ML_DSA_SIGNER_PUBLIC_KEY_NOT_ALLOWED"));
    }
  });

  test("Then: a tampered payload, or a signature by another ML-DSA-65 key, is rejected", async () => {
    const dto = (await createValidSubmitDTO(SubmitCallDTO, {}))
      .withOperation("asset-channel_basic-asset_TestContract:WhoAmI")
      .withSigner(newAddress as UserRef)
      .signed(mlDsaKey.privateKey);
    dto.dtoExpiresAt = Date.now() + 60_000; // changed after signing

    const otherKey = (await createValidSubmitDTO(SubmitCallDTO, {}))
      .withOperation("asset-channel_basic-asset_TestContract:WhoAmI")
      .withSigner(newAddress as UserRef)
      .signed(signatures.mlDsa65.genKeyPair().privateKey);

    expect(await chaincode.invoke("TestContract:WhoAmI", dto)).toEqual(
      transactionErrorKey("PK_INVALID_SIGNATURE")
    );
    expect(await chaincode.invoke("TestContract:WhoAmI", otherKey)).toEqual(
      transactionErrorKey("PK_INVALID_SIGNATURE")
    );
  });

  test("Then: a secp256k1 key whose address collides with the user's address is rejected", async () => {
    // Finding a real collision is infeasible, so simulate one: put the user's profile at
    // the address of a fresh secp256k1 key, as if that key had the same address.
    const collidingKey = signatures.genKeyPair();
    const collidingAddress = signatures.getEthAddress(collidingKey.publicKey);
    await putProfileAt(state, collidingAddress, alias);

    const response = await whoAmI(chaincode, { key: collidingKey });

    // without the stored-key comparison in authenticate this would return the alias
    expect(response).toEqual(transactionErrorKey("STORED_PUBLIC_KEY_MISMATCH"));
  });

  test("When: user rotates from one ML-DSA-65 key to another", async () => {
    const nextKey = signatures.mlDsa65.genKeyPair(); // M2
    const nextAddress = signatures.mlDsa65.getAddress(nextKey.publicKey);

    const response = await rotate(chaincode, {
      userAlias: alias,
      current: { key: mlDsaKey, signerAddress: newAddress },
      newPublicKey: nextKey.publicKey,
      proofKey: nextKey
    });

    expect(response).toEqual(transactionSuccess());
    expect(await whoAmI(chaincode, { key: nextKey, signerAddress: nextAddress })).toEqual(
      transactionSuccess(alias)
    );
    expect(await whoAmI(chaincode, { key: mlDsaKey, signerAddress: newAddress })).toEqual(
      transactionErrorKey("PK_MISSING")
    );
  });
});

describe("client| user migrates to ML-DSA-65", () => {
  const chaincode = new TestChaincode([PublicKeyContract, TestContract]);

  const alias = `client|user-${randomUUID()}` as UserAlias;
  const secpKey = signatures.genKeyPair();
  const mlDsaKey = signatures.mlDsa65.genKeyPair();
  const newAddress = signatures.mlDsa65.getAddress(mlDsaKey.publicKey);

  async function register(publicKey: string, proofKey: KeyPair) {
    const dto = (await createValidSubmitDTO(RegisterUserDto, { user: alias, publicKey }))
      .withOperation("asset-channel_basic-asset_PublicKeyContract:RegisterUser")
      .withPublicKeySignedBy(proofKey.privateKey)
      .signed(process.env.DEV_ADMIN_PRIVATE_KEY as string);
    return chaincode.invoke("PublicKeyContract:RegisterUser", dto);
  }

  test("Given: registration with an ML-DSA-65 key is not supported", async () => {
    expect(await register(mlDsaKey.publicKey, mlDsaKey)).toEqual(transactionErrorKey("VALIDATION_FAILED"));
  });

  test("Given: client| user registered with a secp256k1 key", async () => {
    expect(await register(secpKey.publicKey, secpKey)).toEqual(transactionSuccess(alias));
    expect(await whoAmI(chaincode, { key: secpKey })).toEqual(transactionSuccess(alias));
  });

  test("When: user rotates to the ML-DSA-65 key", async () => {
    const response = await rotate(chaincode, {
      userAlias: alias,
      current: { key: secpKey },
      newPublicKey: mlDsaKey.publicKey,
      proofKey: mlDsaKey
    });

    expect(response).toEqual(transactionSuccess());
  });

  test("Then: ML-DSA-65 signatures work with the alias or the new address as signerAddress", async () => {
    expect(await whoAmI(chaincode, { key: mlDsaKey, signerAddress: alias })).toEqual(
      transactionSuccess(alias)
    );
    expect(await whoAmI(chaincode, { key: mlDsaKey, signerAddress: newAddress })).toEqual(
      transactionSuccess(alias)
    );
  });

  test("Then: the old secp256k1 key is retired", async () => {
    expect(await whoAmI(chaincode, { key: secpKey })).toEqual(transactionErrorKey("RETIRED_PUBLIC_KEY"));
  });
});

describe("secp256k1 user (no ML-DSA-65): the stored-key comparison protects it too", () => {
  const state: Record<string, string> = {};
  const chaincode = new TestChaincode([PublicKeyContract, TestContract], state);

  const alias = `client|user-${randomUUID()}` as UserAlias;
  const secpKey = signatures.genKeyPair();

  test("Given: client| user registered with a secp256k1 key", async () => {
    const dto = (await createValidSubmitDTO(RegisterUserDto, { user: alias, publicKey: secpKey.publicKey }))
      .withOperation("asset-channel_basic-asset_PublicKeyContract:RegisterUser")
      .withPublicKeySignedBy(secpKey.privateKey)
      .signed(process.env.DEV_ADMIN_PRIVATE_KEY as string);

    expect(await chaincode.invoke("PublicKeyContract:RegisterUser", dto)).toEqual(transactionSuccess(alias));
  });

  test("Then: a different secp256k1 key at a (simulated) colliding address is rejected", async () => {
    const collidingKey = signatures.genKeyPair();
    await putProfileAt(state, signatures.getEthAddress(collidingKey.publicKey), alias);

    expect(await whoAmI(chaincode, { key: collidingKey })).toEqual(
      transactionErrorKey("STORED_PUBLIC_KEY_MISMATCH")
    );
    expect(await whoAmI(chaincode, { key: secpKey })).toEqual(transactionSuccess(alias));
  });
});

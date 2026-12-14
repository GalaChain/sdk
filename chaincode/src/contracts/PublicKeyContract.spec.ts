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
  GalaChainSuccessResponse,
  GetMyProfileDto,
  GetPublicKeyDto,
  RegisterUserDto,
  SubmitCallDTO,
  TokenBalance,
  UpdatePublicKeyDto,
  UpdateUserRolesDto,
  UserAlias,
  UserProfile,
  UserProfileStrict,
  UserRole,
  asValidUserAlias,
  createValidDTO,
  createValidSubmitDTO,
  signatures
} from "@gala-chain/api";
import { asValidUserRef } from "@gala-chain/api";
import { ChainClient, ChainUser, buildChainUserAPI } from "@gala-chain/client";
import {
  TestChaincode,
  fixture,
  transactionErrorKey,
  transactionErrorMessageContains,
  transactionSuccess
} from "@gala-chain/test";
import BigNumber from "bignumber.js";
import { instanceToPlain } from "class-transformer";

import { PublicKeyService } from "../services";
import { currency, nft } from "../testdata/index";
import { PublicKeyContract } from "./PublicKeyContract";
import {
  createDerSignedDto,
  createEthUser,
  createRegisteredMultiSigUserForUsers,
  createRegisteredUser,
  createSignedDto,
  createUser,
  getMyProfile,
  getPublicKey,
  getUserProfile
} from "./authenticate.testutils.spec";

it("should serve proper API", async () => {
  // Given
  const { contract, ctx } = fixture(PublicKeyContract);

  // When
  const response = await contract.GetContractAPI(ctx);

  // Then
  expect(response).toEqual(transactionSuccess());

  const api = response as unknown as GalaChainSuccessResponse<Record<string, unknown>>;
  api.Data.contractVersion = "0.0.0";
  api.Data.channelId = "channel-id";
  api.Data.chaincodeId = "chaincode-id";
  expect(response).toMatchSnapshot();
});

describe("published response schemas", () => {
  const dataSchemaOf = (methodName: string) => {
    // Given
    const { contract } = fixture(PublicKeyContract);
    const method = contract.getContractAPI().methods.find((m) => m.methodName === methodName);
    return method?.responseSchema?.properties?.Data;
  };

  it("declares an array of per-operation responses for BatchSubmit", () => {
    // When
    const dataSchema = dataSchemaOf("BatchSubmit");

    // Then
    expect(dataSchema).toEqual({ type: "array", items: { type: "object" } });
  });

  it("declares an array of per-operation responses for BatchEvaluate", () => {
    // When
    const dataSchema = dataSchemaOf("BatchEvaluate");

    // Then
    expect(dataSchema).toEqual({ type: "array", items: { type: "object" } });
  });

  it("declares the profile object for GetMyProfile", () => {
    // When
    const dataSchema = dataSchemaOf("GetMyProfile") as {
      type?: string;
      properties?: Record<string, unknown>;
    };

    // Then
    expect(dataSchema?.type).toEqual("object");
    expect(dataSchema?.properties?.alias).toBeDefined();
  });
});

describe("RegisterUser", () => {
  it("should register user", async () => {
    // Given
    const chaincode = new TestChaincode([PublicKeyContract]);
    const keyPair = signatures.genKeyPair();
    const publicKey = keyPair.publicKey;
    const privateKey = keyPair.privateKey;
    const ethAddress = signatures.getEthAddress(publicKey);

    const dto = await createValidSubmitDTO(RegisterUserDto, { user: "client|user1" as UserAlias, publicKey });
    const signedDto = dto
      .withOperation("asset-channel_basic-asset_PublicKeyContract:RegisterUser")
      .withPublicKeySignedBy(privateKey)
      .signed(process.env.DEV_ADMIN_PRIVATE_KEY as string);

    // When
    const response = await chaincode.invoke("PublicKeyContract:RegisterUser", signedDto);

    // Then
    expect(response).toEqual(transactionSuccess());

    expect(await getPublicKey(chaincode, dto.user)).toEqual(
      transactionSuccess({
        publicKey: PublicKeyService.normalizePublicKey(publicKey)
      })
    );

    expect(await getUserProfile(chaincode, ethAddress)).toEqual(
      transactionSuccess({
        alias: dto.user,
        ethAddress,
        roles: UserProfile.DEFAULT_ROLES,
        signatureQuorum: 1
      })
    );
  });

  it("should fail when the new-key proof does not name this deployment under an EIP-712 approval", async () => {
    // Given a proof made without a signing domain
    const chaincode = new TestChaincode([PublicKeyContract]);
    const keyPair = signatures.genKeyPair();
    const unsigned = (
      await createValidSubmitDTO(RegisterUserDto, {
        user: "client|domainless" as UserAlias,
        publicKey: keyPair.publicKey
      })
    ).withOperation("asset-channel_basic-asset_PublicKeyContract:RegisterUser");
    process.env.GC_NETWORK = "MNT";
    const withProof = unsigned.withPublicKeySignedBy(keyPair.privateKey);
    process.env.GC_NETWORK = "DEV";

    // and an outer EIP-712 approval that names this deployment in domain.name
    const plain = instanceToPlain(withProof) as Record<string, unknown>;
    withProof.domain = { name: "GalaChainDev" };
    withProof.types = {
      RegisterUser: Object.keys(plain).map((name) => ({
        name,
        type: typeof plain[name] === "number" ? "uint256" : "string"
      }))
    };
    const signedDto = withProof.signed(process.env.DEV_ADMIN_PRIVATE_KEY as string);

    // When
    const response = await chaincode.invoke("PublicKeyContract:RegisterUser", signedDto);

    // Then
    expect(response).toEqual(transactionErrorMessageContains("new-key proof must name GalaChainDev"));
  });

  it("should fail when registering the reserved invalidated alias", async () => {
    // Given
    const chaincode = new TestChaincode([PublicKeyContract]);
    const keyPair = signatures.genKeyPair();

    const dto = await createValidSubmitDTO(RegisterUserDto, {
      user: "client|invalidated" as UserAlias,
      publicKey: keyPair.publicKey
    });
    const signedDto = dto
      .withOperation("asset-channel_basic-asset_PublicKeyContract:RegisterUser")
      .withPublicKeySignedBy(keyPair.privateKey)
      .signed(process.env.DEV_ADMIN_PRIVATE_KEY as string);

    // When
    const response = await chaincode.invoke("PublicKeyContract:RegisterUser", signedDto);

    // Then
    expect(response).toEqual(transactionErrorKey("VALIDATION_FAILED"));
    expect(response).toEqual(transactionErrorMessageContains("reserved"));
  });

  it("should fail when public key signature is missing or invalid", async () => {
    // Given
    const chaincode = new TestChaincode([PublicKeyContract]);
    const adminPrivateKey = process.env.DEV_ADMIN_PRIVATE_KEY as string;
    const keyPair = signatures.genKeyPair();

    // no public key signature (but DTO is signed by admin)
    const dto1 = await createValidSubmitDTO(RegisterUserDto, {
      user: "client|user1" as UserAlias,
      publicKey: keyPair.publicKey
    });
    const signedDto1 = dto1
      .withOperation("asset-channel_basic-asset_PublicKeyContract:RegisterUser")
      .signed(adminPrivateKey);

    // invalid public key signature (signed by wrong key) — new uniqueKey, first attempt consumed its key
    const dto2 = await createValidSubmitDTO(RegisterUserDto, {
      user: "client|user1" as UserAlias,
      publicKey: keyPair.publicKey
    });
    const signedDto2 = dto2
      .withOperation("asset-channel_basic-asset_PublicKeyContract:RegisterUser")
      .withPublicKeySignedBy(adminPrivateKey)
      .signed(adminPrivateKey);

    // When
    const response1 = await chaincode.invoke("PublicKeyContract:RegisterUser", signedDto1);
    const response2 = await chaincode.invoke("PublicKeyContract:RegisterUser", signedDto2);

    // Then
    expect(response1).toEqual(transactionErrorKey("VALIDATION_FAILED"));
    expect(response1).toEqual(transactionErrorMessageContains("Public key signature is missing"));

    expect(response2).toEqual(transactionErrorKey("VALIDATION_FAILED"));
    expect(response2).toEqual(transactionErrorMessageContains("Invalid secp256k1 public key signature"));
  });

  it("should fail when user publicKey and UserProfile are already registered", async () => {
    // Given
    const chaincode = new TestChaincode([PublicKeyContract]);
    const user = await createRegisteredUser(chaincode);

    const registerDto = await createValidSubmitDTO(RegisterUserDto, {
      publicKey: user.publicKey,
      user: user.alias
    });
    const signedRegisterDto = registerDto
      .withOperation("asset-channel_basic-asset_PublicKeyContract:RegisterUser")
      .withPublicKeySignedBy(user.privateKey)
      .signed(process.env.DEV_ADMIN_PRIVATE_KEY as string);

    // When
    const registerResponse = await chaincode.invoke("PublicKeyContract:RegisterUser", signedRegisterDto);

    // Then
    expect(registerResponse).toEqual(expect.objectContaining({ Status: 0, ErrorKey: "PK_EXISTS" }));
  });

  it("should fail when registering a new user with the same publiKey/eth address as existing user", async () => {
    // Given
    const chaincode = new TestChaincode([PublicKeyContract]);
    const user = await createRegisteredUser(chaincode);

    const registerDto = await createValidSubmitDTO(RegisterUserDto, {
      publicKey: user.publicKey,
      user: "client|new_user" as UserAlias
    });
    const signedRegisterDto = registerDto
      .withOperation("asset-channel_basic-asset_PublicKeyContract:RegisterUser")
      .withPublicKeySignedBy(user.privateKey)
      .signed(process.env.DEV_ADMIN_PRIVATE_KEY as string);

    // When
    const registerResponse = await chaincode.invoke("PublicKeyContract:RegisterUser", signedRegisterDto);

    // Then
    expect(registerResponse).toEqual(expect.objectContaining({ Status: 0, ErrorKey: "PROFILE_EXISTS" }));
  });

  it("should register user with valid public key signature", async () => {
    // Given
    const chaincode = new TestChaincode([PublicKeyContract]);
    const newPrivateKey = "62fa12aaf85829fab618755747a7f75c256bfc5ceab2cc24c668c55f1985cfad";
    const newPublicKey =
      "040e8bda5af346c5a7a7312a94b34023e8c9610abf40e550de9696422312a9a67ea748dbe2686f9a115c58021fe538163285a97368f44b6bf8b13a8306c86e8c5a";
    const ethAddress = signatures.getEthAddress(newPublicKey);

    const registerDto = await createValidSubmitDTO(RegisterUserDto, {
      user: "client|user-with-signature" as UserAlias,
      publicKey: newPublicKey
    });
    const signedRegisterDto = registerDto
      .withOperation("asset-channel_basic-asset_PublicKeyContract:RegisterUser")
      .withPublicKeySignedBy(newPrivateKey)
      .signed(process.env.DEV_ADMIN_PRIVATE_KEY as string);

    // When
    const response = await chaincode.invoke("PublicKeyContract:RegisterUser", signedRegisterDto);

    // Then
    expect(response).toEqual(transactionSuccess());

    expect(await getPublicKey(chaincode, registerDto.user)).toEqual(
      transactionSuccess({
        publicKey: PublicKeyService.normalizePublicKey(newPublicKey)
      })
    );

    expect(await getUserProfile(chaincode, ethAddress)).toEqual(
      transactionSuccess({
        alias: registerDto.user,
        ethAddress,
        roles: UserProfile.DEFAULT_ROLES,
        signatureQuorum: 1
      })
    );
  });

  it("should reject registration with missing or invalid public key signature", async () => {
    // Given
    const chaincode = new TestChaincode([PublicKeyContract]);
    const newPublicKey =
      "040e8bda5af346c5a7a7312a94b34023e8c9610abf40e550de9696422312a9a67ea748dbe2686f9a115c58021fe538163285a97368f44b6bf8b13a8306c86e8c5a";
    // Wrong private key that doesn't correspond to newPublicKey
    const wrongPrivateKey = "0000000000000000000000000000000000000000000000000000000000000001";

    const registerDto = await createValidSubmitDTO(RegisterUserDto, {
      user: "client|user-missing-sig" as UserAlias,
      publicKey: newPublicKey
    });

    // Missing public key signature
    const signedRegisterDto1 = registerDto
      .withOperation("asset-channel_basic-asset_PublicKeyContract:RegisterUser")
      .signed(process.env.DEV_ADMIN_PRIVATE_KEY as string);
    expect(signedRegisterDto1.publicKeySignature).toBeUndefined();

    // Invalid public key signature (signed by wrong private key that doesn't match newPublicKey)
    const registerDto2 = await createValidSubmitDTO(RegisterUserDto, {
      user: "client|user-missing-sig" as UserAlias,
      publicKey: newPublicKey
    });
    const signedRegisterDto2 = registerDto2
      .withOperation("asset-channel_basic-asset_PublicKeyContract:RegisterUser")
      .withPublicKeySignedBy(wrongPrivateKey)
      .signed(process.env.DEV_ADMIN_PRIVATE_KEY as string);
    expect(signedRegisterDto2.publicKeySignature).toBeDefined();

    // When
    const registerResponse1 = await chaincode.invoke("PublicKeyContract:RegisterUser", signedRegisterDto1);
    const registerResponse2 = await chaincode.invoke("PublicKeyContract:RegisterUser", signedRegisterDto2);

    // Then
    expect(registerResponse1).toEqual(transactionErrorKey("VALIDATION_FAILED"));
    expect(registerResponse1).toEqual(transactionErrorMessageContains("Public key signature is missing"));

    expect(registerResponse2).toEqual(transactionErrorKey("VALIDATION_FAILED"));
    expect(registerResponse2).toEqual(
      transactionErrorMessageContains("Invalid secp256k1 public key signature")
    );
  });

  // TODO: this test will be redesigned in a follow-up story
  it.skip("should fail when migrating existing user to UserProfile, but PublicKey doesn't match", async () => {
    // Given
    const chaincode = new TestChaincode([PublicKeyContract]);
    const user2 = await createUser();
    chaincode.setCallingUser(user2.alias);
    const dto = await createValidSubmitDTO<RegisterUserDto>(RegisterUserDto, {
      user: user2.alias,
      publicKey: user2.publicKey
    });

    const response = await chaincode.invoke("PublicKeyContract:SavePublicKey", dto);
    expect(response).toEqual(transactionSuccess());

    const newPublicKey =
      "048e1adb2489bdd6f387da77315a8902be3a7a06bc10bedbd099cdfc5a59a74a4c0e14c1bebc8e38e9f0e18a466e1e603b8faab4d4d354afbb57d979f2b16886db";
    expect(newPublicKey).not.toEqual(user2.publicKey);
    expect(user2.publicKey.length).toEqual(newPublicKey.length);

    chaincode.setCallingUser("client|admin");
    const registerDto = await createValidSubmitDTO(RegisterUserDto, {
      publicKey: newPublicKey,
      user: user2.alias
    });
    const signedRegisterDto = registerDto
      .withOperation("asset-channel_basic-asset_PublicKeyContract:RegisterUser")
      .signed(process.env.DEV_ADMIN_PRIVATE_KEY as string);

    // When
    const registerResponse = await chaincode.invoke("PublicKeyContract:RegisterUser", signedRegisterDto);

    // Then
    expect(registerResponse).toEqual(expect.objectContaining({ Status: 0, ErrorKey: "PK_MISMATCH" }));

    // New key is saved
    const getPublicKeyDto = await createValidDTO<GetPublicKeyDto>(GetPublicKeyDto, { user: user2.alias });
    const savedPk = await chaincode.invoke("PublicKeyContract:GetPublicKey", getPublicKeyDto);
    expect(savedPk).toEqual(
      transactionSuccess({
        publicKey: PublicKeyService.normalizePublicKey(user2.publicKey)
      })
    );
  });

  // TODO: this test will be redesigned in a follow-up story
  it.skip("should save UserProfile for existing legacy User", async () => {
    // Given
    const chaincode = new TestChaincode([PublicKeyContract]);
    const user2 = await createUser();
    chaincode.setCallingUser(user2.alias);
    const dto = await createValidSubmitDTO<RegisterUserDto>(RegisterUserDto, {
      user: user2.alias,
      publicKey: user2.publicKey
    });

    const response = await chaincode.invoke(
      "PublicKeyContract:RegisterUser",
      dto
        .withOperation("asset-channel_basic-asset_PublicKeyContract:RegisterUser")
        .signed(process.env.DEV_ADMIN_PRIVATE_KEY as string)
    );
    expect(response).toEqual(transactionSuccess());

    chaincode.setCallingUser("client|admin");
    const registerDto = await createValidSubmitDTO(RegisterUserDto, {
      publicKey: user2.publicKey,
      user: user2.alias
    });
    const signedRegisterDto = registerDto
      .withOperation("asset-channel_basic-asset_PublicKeyContract:RegisterUser")
      .signed(process.env.DEV_ADMIN_PRIVATE_KEY as string);

    // When
    const registerResponse = await chaincode.invoke("PublicKeyContract:RegisterUser", signedRegisterDto);

    // Then
    expect(registerResponse).toEqual(transactionSuccess());

    const getPublicKeyDto = await createValidDTO<GetPublicKeyDto>(GetPublicKeyDto, {
      user: registerDto.user
    });
    const getPublicKeyResponse = await chaincode.invoke("PublicKeyContract:GetPublicKey", getPublicKeyDto);
    expect(getPublicKeyResponse).toEqual(
      transactionSuccess({
        publicKey: PublicKeyService.normalizePublicKey(user2.publicKey)
      })
    );
  });

  it("RegisterEthUser should return deprecation message", async () => {
    // Given
    const chaincode = new TestChaincode([PublicKeyContract]);
    const dto = await createValidSubmitDTO(SubmitCallDTO, {});
    const signedDto = dto
      .withOperation("asset-channel_basic-asset_PublicKeyContract:RegisterEthUser")
      .signed(process.env.DEV_ADMIN_PRIVATE_KEY as string);

    // When
    const response = await chaincode.invoke("PublicKeyContract:RegisterEthUser", signedDto);

    // Then
    expect(response).toEqual(transactionSuccess("Registration of eth| users is no longer required."));
  });

  it("should allow registering a client alias over a role-only profile for the same key", async () => {
    // Given
    const chaincode = new TestChaincode([PublicKeyContract]);
    const adminPrivateKey = process.env.DEV_ADMIN_PRIVATE_KEY as string;
    const { privateKey, publicKey } = signatures.genKeyPair();
    const ethAddress = signatures.getEthAddress(publicKey);

    // a role update for the unregistered eth| user creates a provisional profile
    const rolesDto = await createValidSubmitDTO(UpdateUserRolesDto, {
      user: `eth|${ethAddress}` as UserAlias,
      roles: ["CUSTOM_ETH_ROLE"]
    })
      .withOperation("asset-channel_basic-asset_PublicKeyContract:UpdateUserRoles")
      .signed(adminPrivateKey);
    expect(await chaincode.invoke("PublicKeyContract:UpdateUserRoles", rolesDto)).toEqual(
      transactionSuccess()
    );

    // When
    const registerDto = await createValidSubmitDTO(RegisterUserDto, {
      user: "client|upgraded" as UserAlias,
      publicKey
    });
    const signedRegisterDto = registerDto
      .withOperation("asset-channel_basic-asset_PublicKeyContract:RegisterUser")
      .withPublicKeySignedBy(privateKey)
      .signed(adminPrivateKey);
    const response = await chaincode.invoke("PublicKeyContract:RegisterUser", signedRegisterDto);

    // Then
    expect(response).toEqual(transactionSuccess());
    expect(await getPublicKey(chaincode, registerDto.user)).toEqual(
      transactionSuccess({
        publicKey: PublicKeyService.normalizePublicKey(publicKey)
      })
    );

    // the address is now bound to the client alias and keeps the assigned roles
    expect(await getUserProfile(chaincode, ethAddress)).toEqual(
      transactionSuccess({
        alias: registerDto.user,
        ethAddress,
        roles: ["CUSTOM_ETH_ROLE"],
        signatureQuorum: 1
      })
    );
  });
});

describe("RegisterUser with state held under the eth address", () => {
  async function registerDto(user: UserAlias, keyPair: { publicKey: string; privateKey: string }) {
    const dto = await createValidSubmitDTO(RegisterUserDto, { user, publicKey: keyPair.publicKey });
    return dto
      .withOperation("asset-channel_basic-asset_PublicKeyContract:RegisterUser")
      .withPublicKeySignedBy(keyPair.privateKey)
      .signed(process.env.DEV_ADMIN_PRIVATE_KEY as string);
  }

  function ethAliasOf(keyPair: { publicKey: string }): UserAlias {
    return asValidUserAlias(`eth|${signatures.getEthAddress(keyPair.publicKey)}`);
  }

  function emptyBalanceFor(owner: UserAlias): TokenBalance {
    const classKey = currency.tokenClassKey();
    return new TokenBalance({
      owner,
      collection: classKey.collection,
      category: classKey.category,
      type: classKey.type,
      additionalKey: classKey.additionalKey
    });
  }

  it("should reject registration when the eth address holds a non-empty balance", async () => {
    // Given
    const keyPair = signatures.genKeyPair();
    const ethAlias = ethAliasOf(keyPair);
    const balance = emptyBalanceFor(ethAlias);
    balance.addQuantity(new BigNumber(100));
    const chaincode = new TestChaincode([PublicKeyContract], {
      [balance.getCompositeKey()]: balance.serialize()
    });
    const signedDto = await registerDto("client|user1" as UserAlias, keyPair);

    // When
    const response = await chaincode.invoke("PublicKeyContract:RegisterUser", signedDto);

    // Then
    expect(response).toEqual(transactionErrorKey("ORPHANED_STATE"));
    expect(response).toEqual(
      transactionErrorMessageContains(`already holds assets or allowances under ${ethAlias}`)
    );
  });

  it("should reject registration when the eth address holds an NFT instance", async () => {
    // Given
    const keyPair = signatures.genKeyPair();
    const ethAlias = ethAliasOf(keyPair);
    const nftClassKey = nft.tokenClassKey();
    const balance = new TokenBalance({
      owner: ethAlias,
      collection: nftClassKey.collection,
      category: nftClassKey.category,
      type: nftClassKey.type,
      additionalKey: nftClassKey.additionalKey
    });
    balance.addInstance(new BigNumber(1));
    const chaincode = new TestChaincode([PublicKeyContract], {
      [balance.getCompositeKey()]: balance.serialize()
    });
    const signedDto = await registerDto("client|user1" as UserAlias, keyPair);

    // When
    const response = await chaincode.invoke("PublicKeyContract:RegisterUser", signedDto);

    // Then
    expect(response).toEqual(transactionErrorKey("ORPHANED_STATE"));
    expect(response).toEqual(
      transactionErrorMessageContains(`already holds assets or allowances under ${ethAlias}`)
    );
  });

  it("should reject registration when an empty balance of the eth address has restricted destinations", async () => {
    // Given
    const keyPair = signatures.genKeyPair();
    const ethAlias = ethAliasOf(keyPair);
    const balance = emptyBalanceFor(ethAlias);
    balance.restrictTargets([asValidUserAlias("client|admin")], 0);
    const chaincode = new TestChaincode([PublicKeyContract], {
      [balance.getCompositeKey()]: balance.serialize()
    });
    const signedDto = await registerDto("client|user1" as UserAlias, keyPair);

    // When
    const response = await chaincode.invoke("PublicKeyContract:RegisterUser", signedDto);

    // Then
    expect(response).toEqual(transactionErrorKey("ORPHANED_STATE"));
  });

  it("should reject registration when an empty balance of the eth address is frozen", async () => {
    // Given
    const keyPair = signatures.genKeyPair();
    const ethAlias = ethAliasOf(keyPair);
    const balance = emptyBalanceFor(ethAlias);
    balance.freezeTargets();
    const chaincode = new TestChaincode([PublicKeyContract], {
      [balance.getCompositeKey()]: balance.serialize()
    });
    const signedDto = await registerDto("client|user1" as UserAlias, keyPair);

    // When
    const response = await chaincode.invoke("PublicKeyContract:RegisterUser", signedDto);

    // Then
    expect(response).toEqual(transactionErrorKey("ORPHANED_STATE"));
  });

  it("should allow registration when the destination restriction of an empty balance has been lifted", async () => {
    // Given
    const keyPair = signatures.genKeyPair();
    const ethAlias = ethAliasOf(keyPair);
    const balance = emptyBalanceFor(ethAlias);
    balance.freezeTargets();
    balance.allowAllTargets(0); // due long before the registration time
    const chaincode = new TestChaincode([PublicKeyContract], {
      [balance.getCompositeKey()]: balance.serialize()
    });
    const signedDto = await registerDto("client|user1" as UserAlias, keyPair);

    // When
    const response = await chaincode.invoke("PublicKeyContract:RegisterUser", signedDto);

    // Then
    expect(response).toEqual(transactionSuccess());
  });

  it("should reject registration when an allowance is granted to the eth address", async () => {
    // Given
    const keyPair = signatures.genKeyPair();
    const ethAlias = ethAliasOf(keyPair);
    const allowance = currency.tokenAllowance();
    allowance.grantedTo = ethAlias;
    allowance.grantedBy = asValidUserAlias("client|admin");
    const chaincode = new TestChaincode([PublicKeyContract], {
      [allowance.getCompositeKey()]: allowance.serialize()
    });
    const signedDto = await registerDto("client|user1" as UserAlias, keyPair);

    // When
    const response = await chaincode.invoke("PublicKeyContract:RegisterUser", signedDto);

    // Then
    expect(response).toEqual(transactionErrorKey("ORPHANED_STATE"));
    expect(response).toEqual(
      transactionErrorMessageContains(`already holds assets or allowances under ${ethAlias}`)
    );
  });

  it("should allow registration when an allowance is only granted by the eth address", async () => {
    // Given
    // Allowances are indexed by grantedTo, not by grantor, so grants made by
    // the eth address are not checked and do not block registration.
    const keyPair = signatures.genKeyPair();
    const ethAlias = ethAliasOf(keyPair);
    const allowance = currency.tokenAllowance();
    allowance.grantedTo = asValidUserAlias("client|admin");
    allowance.grantedBy = ethAlias;
    const chaincode = new TestChaincode([PublicKeyContract], {
      [allowance.getCompositeKey()]: allowance.serialize()
    });
    const signedDto = await registerDto("client|user1" as UserAlias, keyPair);

    // When
    const response = await chaincode.invoke("PublicKeyContract:RegisterUser", signedDto);

    // Then
    expect(response).toEqual(transactionSuccess());
  });

  it("should allow registration when the eth address holds only an empty balance", async () => {
    // Given
    const keyPair = signatures.genKeyPair();
    const ethAlias = ethAliasOf(keyPair);
    const balance = emptyBalanceFor(ethAlias);
    const chaincode = new TestChaincode([PublicKeyContract], {
      [balance.getCompositeKey()]: balance.serialize()
    });
    const signedDto = await registerDto("client|user1" as UserAlias, keyPair);

    // When
    const response = await chaincode.invoke("PublicKeyContract:RegisterUser", signedDto);

    // Then
    expect(response).toEqual(transactionSuccess());
  });

  it("should allow registration for a fresh address with no state", async () => {
    // Given
    const keyPair = signatures.genKeyPair();
    const chaincode = new TestChaincode([PublicKeyContract]);
    const signedDto = await registerDto("client|user1" as UserAlias, keyPair);

    // When
    const response = await chaincode.invoke("PublicKeyContract:RegisterUser", signedDto);

    // Then
    expect(response).toEqual(transactionSuccess());
  });

  it("should allow registration when the only allowance is expired", async () => {
    // Given
    const keyPair = signatures.genKeyPair();
    const ethAlias = ethAliasOf(keyPair);
    const allowance = currency.tokenAllowance();
    allowance.grantedTo = ethAlias;
    allowance.grantedBy = asValidUserAlias("client|admin");
    allowance.expires = 1;
    const chaincode = new TestChaincode([PublicKeyContract], {
      [allowance.getCompositeKey()]: allowance.serialize()
    });
    const signedDto = await registerDto("client|user1" as UserAlias, keyPair);

    // When
    const response = await chaincode.invoke("PublicKeyContract:RegisterUser", signedDto);

    // Then
    expect(response).toEqual(transactionSuccess());
  });

  it("should allow registration when the only allowance has exhausted uses", async () => {
    // Given
    const keyPair = signatures.genKeyPair();
    const ethAlias = ethAliasOf(keyPair);
    const allowance = currency.tokenAllowance();
    allowance.grantedTo = ethAlias;
    allowance.grantedBy = asValidUserAlias("client|admin");
    allowance.uses = new BigNumber(1);
    allowance.usesSpent = new BigNumber(1);
    const chaincode = new TestChaincode([PublicKeyContract], {
      [allowance.getCompositeKey()]: allowance.serialize()
    });
    const signedDto = await registerDto("client|user1" as UserAlias, keyPair);

    // When
    const response = await chaincode.invoke("PublicKeyContract:RegisterUser", signedDto);

    // Then
    expect(response).toEqual(transactionSuccess());
  });

  it("should allow registration when the only allowance has exhausted quantity", async () => {
    // Given
    const keyPair = signatures.genKeyPair();
    const ethAlias = ethAliasOf(keyPair);
    const allowance = currency.tokenAllowance();
    allowance.grantedTo = ethAlias;
    allowance.grantedBy = asValidUserAlias("client|admin");
    allowance.quantitySpent = allowance.quantity;
    const chaincode = new TestChaincode([PublicKeyContract], {
      [allowance.getCompositeKey()]: allowance.serialize()
    });
    const signedDto = await registerDto("client|user1" as UserAlias, keyPair);

    // When
    const response = await chaincode.invoke("PublicKeyContract:RegisterUser", signedDto);

    // Then
    expect(response).toEqual(transactionSuccess());
  });

  it("should allow registration when the only allowance has zero quantity", async () => {
    // Given
    const keyPair = signatures.genKeyPair();
    const ethAlias = ethAliasOf(keyPair);
    const allowance = currency.tokenAllowance();
    allowance.grantedTo = ethAlias;
    allowance.grantedBy = asValidUserAlias("client|admin");
    allowance.quantity = new BigNumber(0);
    const chaincode = new TestChaincode([PublicKeyContract], {
      [allowance.getCompositeKey()]: allowance.serialize()
    });
    const signedDto = await registerDto("client|user1" as UserAlias, keyPair);

    // When
    const response = await chaincode.invoke("PublicKeyContract:RegisterUser", signedDto);

    // Then
    expect(response).toEqual(transactionSuccess());
  });

  it("should allow registration when the only allowance has zero uses", async () => {
    // Given
    const keyPair = signatures.genKeyPair();
    const ethAlias = ethAliasOf(keyPair);
    const allowance = currency.tokenAllowance();
    allowance.grantedTo = ethAlias;
    allowance.grantedBy = asValidUserAlias("client|admin");
    allowance.uses = new BigNumber(0);
    const chaincode = new TestChaincode([PublicKeyContract], {
      [allowance.getCompositeKey()]: allowance.serialize()
    });
    const signedDto = await registerDto("client|user1" as UserAlias, keyPair);

    // When
    const response = await chaincode.invoke("PublicKeyContract:RegisterUser", signedDto);

    // Then
    expect(response).toEqual(transactionSuccess());
  });

  it("should reject registration when a usable allowance exists among exhausted ones", async () => {
    // Given
    const keyPair = signatures.genKeyPair();
    const ethAlias = ethAliasOf(keyPair);

    const exhausted = currency.tokenAllowance();
    exhausted.grantedTo = ethAlias;
    exhausted.grantedBy = asValidUserAlias("client|admin");
    exhausted.usesSpent = exhausted.uses;

    const usable = currency.tokenAllowance();
    usable.grantedTo = ethAlias;
    usable.grantedBy = asValidUserAlias("client|admin");
    usable.created = exhausted.created + 1;

    const chaincode = new TestChaincode([PublicKeyContract], {
      [exhausted.getCompositeKey()]: exhausted.serialize(),
      [usable.getCompositeKey()]: usable.serialize()
    });
    const signedDto = await registerDto("client|user1" as UserAlias, keyPair);

    // When
    const response = await chaincode.invoke("PublicKeyContract:RegisterUser", signedDto);

    // Then
    expect(response).toEqual(transactionErrorKey("ORPHANED_STATE"));
  });
});

describe("PublicKeyService.isRoleOnlyProfile", () => {
  it("treats a provisional role-only profile with no stored key as replaceable", async () => {
    // Given - a provisional profile for an unregistered eth| address, with no public key recorded
    const { ctx } = fixture(PublicKeyContract);
    const { ethAddress } = await createEthUser();
    const profile = PublicKeyService.getDefaultUserProfile(ethAddress);

    // When
    const result = await PublicKeyService.isRoleOnlyProfile(ctx, profile, ethAddress);

    // Then
    expect(result).toBe(true);
  });

  it("does not treat a completed self-custody profile with a stored key as role-only", async () => {
    // Given - the same alias/signers shape, but a public key is recorded under the alias
    const { ctx } = fixture(PublicKeyContract);
    const { publicKey, ethAddress } = await createEthUser();
    const profile = PublicKeyService.getDefaultUserProfile(ethAddress);
    await PublicKeyService.putPublicKey(ctx, publicKey, profile.alias);

    // When
    const result = await PublicKeyService.isRoleOnlyProfile(ctx, profile, ethAddress);

    // Then - a completed registration keeps reserving its address
    expect(result).toBe(false);
  });
});

describe("UpdatePublicKey", () => {
  it("should allow to update public key", async () => {
    // Given
    const { chaincode, user } = await setup();
    const newPrivateKey = "62fa12aaf85829fab618755747a7f75c256bfc5ceab2cc24c668c55f1985cfad";
    const newPublicKey =
      "040e8bda5af346c5a7a7312a94b34023e8c9610abf40e550de9696422312a9a67ea748dbe2686f9a115c58021fe538163285a97368f44b6bf8b13a8306c86e8c5a";
    expect(newPublicKey).not.toEqual(user.publicKey);

    const updateDto = await createValidSubmitDTO(UpdatePublicKeyDto, {
      publicKey: newPublicKey,
      userAlias: user.alias
    });
    const signedUpdateDto = updateDto
      .withOperation("asset-channel_basic-asset_PublicKeyContract:UpdatePublicKey")
      .withPublicKeySignedBy(newPrivateKey)
      .signed(user.privateKey);

    // When
    const updateResponse = await chaincode.invoke("PublicKeyContract:UpdatePublicKey", signedUpdateDto);

    // Then
    expect(updateResponse).toEqual(transactionSuccess());

    // New key is saved
    expect(await getPublicKey(chaincode, user.alias)).toEqual(
      transactionSuccess({
        publicKey: PublicKeyService.normalizePublicKey(newPublicKey)
      })
    );

    // New key works for signature verification
    const signedWithNewKey = updateDto
      .withOperation("asset-channel_basic-asset_PublicKeyContract:VerifySignature")
      .signed(newPrivateKey);
    const verifyResponse = await chaincode.invoke("PublicKeyContract:VerifySignature", signedWithNewKey);
    expect(verifyResponse).toEqual(transactionSuccess());
  });

  it("should allow rotating a key into an address that has only a role-only profile", async () => {
    // Given
    const { chaincode, user } = await setup();
    const adminPrivateKey = process.env.DEV_ADMIN_PRIVATE_KEY as string;
    const newPrivateKey = "62fa12aaf85829fab618755747a7f75c256bfc5ceab2cc24c668c55f1985cfad";
    const newPublicKey =
      "040e8bda5af346c5a7a7312a94b34023e8c9610abf40e550de9696422312a9a67ea748dbe2686f9a115c58021fe538163285a97368f44b6bf8b13a8306c86e8c5a";
    const newAddress = signatures.getEthAddress(newPublicKey);

    // a role update reserves the target address with a provisional profile
    const rolesDto = await createValidSubmitDTO(UpdateUserRolesDto, {
      user: `eth|${newAddress}` as UserAlias,
      roles: ["CUSTOM_ETH_ROLE"]
    })
      .withOperation("asset-channel_basic-asset_PublicKeyContract:UpdateUserRoles")
      .signed(adminPrivateKey);
    expect(await chaincode.invoke("PublicKeyContract:UpdateUserRoles", rolesDto)).toEqual(
      transactionSuccess()
    );

    // When
    const updateDto = await createValidSubmitDTO(UpdatePublicKeyDto, {
      publicKey: newPublicKey,
      userAlias: user.alias
    });
    const signedUpdateDto = updateDto
      .withOperation("asset-channel_basic-asset_PublicKeyContract:UpdatePublicKey")
      .withPublicKeySignedBy(newPrivateKey)
      .signed(user.privateKey);
    const updateResponse = await chaincode.invoke("PublicKeyContract:UpdatePublicKey", signedUpdateDto);

    // Then
    expect(updateResponse).toEqual(transactionSuccess());
    expect(await getPublicKey(chaincode, user.alias)).toEqual(
      transactionSuccess({
        publicKey: PublicKeyService.normalizePublicKey(newPublicKey)
      })
    );

    // the role granted to the provisional profile survives the rotation,
    // merged into the rotated user's own roles
    const expectedRoles = Array.from(new Set([...UserProfile.DEFAULT_ROLES, "CUSTOM_ETH_ROLE"])).sort();
    expect(await getUserProfile(chaincode, newAddress)).toEqual(
      transactionSuccess({
        alias: user.alias,
        ethAddress: newAddress,
        roles: expectedRoles,
        signatureQuorum: 1
      })
    );
  });

  it("should reject rotating a key into an address that holds a non-empty balance", async () => {
    // Given
    const newPrivateKey = "62fa12aaf85829fab618755747a7f75c256bfc5ceab2cc24c668c55f1985cfad";
    const newPublicKey =
      "040e8bda5af346c5a7a7312a94b34023e8c9610abf40e550de9696422312a9a67ea748dbe2686f9a115c58021fe538163285a97368f44b6bf8b13a8306c86e8c5a";
    const newAddress = signatures.getEthAddress(newPublicKey);
    const newEthAlias = asValidUserAlias(`eth|${newAddress}`);
    const classKey = currency.tokenClassKey();
    const balance = new TokenBalance({
      owner: newEthAlias,
      collection: classKey.collection,
      category: classKey.category,
      type: classKey.type,
      additionalKey: classKey.additionalKey
    });
    balance.addQuantity(new BigNumber(100));
    const chaincode = new TestChaincode([PublicKeyContract], {
      [balance.getCompositeKey()]: balance.serialize()
    });
    const user = await createRegisteredUser(chaincode);
    chaincode.setCallingUser(user.alias);

    const updateDto = await createValidSubmitDTO(UpdatePublicKeyDto, {
      publicKey: newPublicKey,
      userAlias: user.alias
    });
    const signedUpdateDto = updateDto
      .withOperation("asset-channel_basic-asset_PublicKeyContract:UpdatePublicKey")
      .withPublicKeySignedBy(newPrivateKey)
      .signed(user.privateKey);

    // When
    const updateResponse = await chaincode.invoke("PublicKeyContract:UpdatePublicKey", signedUpdateDto);

    // Then
    expect(updateResponse).toEqual(transactionErrorKey("ORPHANED_STATE"));
    expect(updateResponse).toEqual(
      transactionErrorMessageContains(`already holds assets or allowances under ${newEthAlias}`)
    );

    // the old key is kept, so the rotation did not take effect
    expect(await getPublicKey(chaincode, user.alias)).toEqual(
      transactionSuccess({
        publicKey: PublicKeyService.normalizePublicKey(user.publicKey)
      })
    );
  });

  it("should reject rotating a key into an address that an allowance is granted to", async () => {
    // Given
    const newPrivateKey = "62fa12aaf85829fab618755747a7f75c256bfc5ceab2cc24c668c55f1985cfad";
    const newPublicKey =
      "040e8bda5af346c5a7a7312a94b34023e8c9610abf40e550de9696422312a9a67ea748dbe2686f9a115c58021fe538163285a97368f44b6bf8b13a8306c86e8c5a";
    const newAddress = signatures.getEthAddress(newPublicKey);
    const newEthAlias = asValidUserAlias(`eth|${newAddress}`);
    const allowance = currency.tokenAllowance();
    allowance.grantedTo = newEthAlias;
    allowance.grantedBy = asValidUserAlias("client|admin");
    const chaincode = new TestChaincode([PublicKeyContract], {
      [allowance.getCompositeKey()]: allowance.serialize()
    });
    const user = await createRegisteredUser(chaincode);
    chaincode.setCallingUser(user.alias);

    const updateDto = await createValidSubmitDTO(UpdatePublicKeyDto, {
      publicKey: newPublicKey,
      userAlias: user.alias
    });
    const signedUpdateDto = updateDto
      .withOperation("asset-channel_basic-asset_PublicKeyContract:UpdatePublicKey")
      .withPublicKeySignedBy(newPrivateKey)
      .signed(user.privateKey);

    // When
    const updateResponse = await chaincode.invoke("PublicKeyContract:UpdatePublicKey", signedUpdateDto);

    // Then
    expect(updateResponse).toEqual(transactionErrorKey("ORPHANED_STATE"));
    expect(updateResponse).toEqual(
      transactionErrorMessageContains(`already holds assets or allowances under ${newEthAlias}`)
    );
  });

  it("should reject update public key when the new-key proof names a different user", async () => {
    // Given
    const { chaincode, user } = await setup();
    const otherUser = await createRegisteredUser(chaincode);
    const newPrivateKey = "62fa12aaf85829fab618755747a7f75c256bfc5ceab2cc24c668c55f1985cfad";
    const newPublicKey =
      "040e8bda5af346c5a7a7312a94b34023e8c9610abf40e550de9696422312a9a67ea748dbe2686f9a115c58021fe538163285a97368f44b6bf8b13a8306c86e8c5a";

    const updateDto = await createValidSubmitDTO(UpdatePublicKeyDto, {
      publicKey: newPublicKey,
      userAlias: otherUser.alias
    });
    const signedUpdateDto = updateDto
      .withOperation("asset-channel_basic-asset_PublicKeyContract:UpdatePublicKey")
      .withPublicKeySignedBy(newPrivateKey)
      .signed(user.privateKey);

    // When
    const updateResponse = await chaincode.invoke("PublicKeyContract:UpdatePublicKey", signedUpdateDto);

    // Then
    expect(updateResponse).toEqual(transactionErrorKey("UNAUTHORIZED"));

    // Old key is still there
    expect(await getPublicKey(chaincode, user.alias)).toEqual(
      transactionSuccess({
        publicKey: PublicKeyService.normalizePublicKey(user.publicKey)
      })
    );
  });

  it("should reject update public key with missing or invalid public key signature", async () => {
    // Given
    const { chaincode, user } = await setup();
    const newPublicKey =
      "040e8bda5af346c5a7a7312a94b34023e8c9610abf40e550de9696422312a9a67ea748dbe2686f9a115c58021fe538163285a97368f44b6bf8b13a8306c86e8c5a";
    expect(newPublicKey).not.toEqual(user.publicKey);

    const updateDto1 = await createValidSubmitDTO(UpdatePublicKeyDto, {
      publicKey: newPublicKey,
      userAlias: user.alias
    });
    const signedUpdateDto1 = updateDto1
      .withOperation("asset-channel_basic-asset_PublicKeyContract:UpdatePublicKey")
      .signed(user.privateKey);
    expect(signedUpdateDto1.publicKeySignature).toBeUndefined();

    // public key signature is signed by old private key — new uniqueKey, first attempt consumed its key
    const updateDto2 = await createValidSubmitDTO(UpdatePublicKeyDto, {
      publicKey: newPublicKey,
      userAlias: user.alias
    });
    const signedUpdateDto2 = updateDto2
      .withOperation("asset-channel_basic-asset_PublicKeyContract:UpdatePublicKey")
      .withPublicKeySignedBy(user.privateKey)
      .signed(user.privateKey);
    expect(signedUpdateDto2.publicKeySignature).toBeDefined();

    // When
    const updateResponse1 = await chaincode.invoke("PublicKeyContract:UpdatePublicKey", signedUpdateDto1);
    const updateResponse2 = await chaincode.invoke("PublicKeyContract:UpdatePublicKey", signedUpdateDto2);

    // Then
    expect(updateResponse1).toEqual(transactionErrorKey("VALIDATION_FAILED"));
    expect(updateResponse1).toEqual(transactionErrorMessageContains("Public key signature is missing"));

    expect(updateResponse2).toEqual(transactionErrorKey("VALIDATION_FAILED"));
    expect(updateResponse2).toEqual(transactionErrorMessageContains("Invalid public key signature"));

    // Old key is still there
    expect(await getPublicKey(chaincode, user.alias)).toEqual(
      transactionSuccess({
        publicKey: PublicKeyService.normalizePublicKey(user.publicKey)
      })
    );
  });

  it("should prevent new user from reusing old public key after update", async () => {
    // Given
    const { chaincode, user } = await setup();
    const oldPrivateKey = user.privateKey;
    const oldPublicKey = user.publicKey;

    const newPrivateKey = "62fa12aaf85829fab618755747a7f75c256bfc5ceab2cc24c668c55f1985cfad";
    const newPublicKey =
      "040e8bda5af346c5a7a7312a94b34023e8c9610abf40e550de9696422312a9a67ea748dbe2686f9a115c58021fe538163285a97368f44b6bf8b13a8306c86e8c5a";
    expect(newPublicKey).not.toEqual(user.publicKey);

    const updateDto = await createValidSubmitDTO(UpdatePublicKeyDto, {
      publicKey: newPublicKey,
      userAlias: user.alias
    });
    const signedUpdateDto = updateDto
      .withOperation("asset-channel_basic-asset_PublicKeyContract:UpdatePublicKey")
      .withPublicKeySignedBy(newPrivateKey)
      .signed(user.privateKey);

    // When
    const updateResponse = await chaincode.invoke("PublicKeyContract:UpdatePublicKey", signedUpdateDto);

    // Then
    expect(updateResponse).toEqual(transactionSuccess());

    // New key is saved
    expect(await getPublicKey(chaincode, user.alias)).toEqual(
      transactionSuccess({
        publicKey: PublicKeyService.normalizePublicKey(newPublicKey)
      })
    );

    // New key works for signature verification
    const signedWithNewKey = updateDto
      .withOperation("asset-channel_basic-asset_PublicKeyContract:VerifySignature")
      .signed(newPrivateKey);
    const verifyResponse = await chaincode.invoke("PublicKeyContract:VerifySignature", signedWithNewKey);
    expect(verifyResponse).toEqual(transactionSuccess());

    // Case 1: new User Register under old public key. It is not allowed,
    // and the old public key GCUP-key is marked as invalidated.

    // Given
    const dto = await createValidSubmitDTO<RegisterUserDto>(RegisterUserDto, {
      user: "client|newUser" as UserAlias,
      publicKey: oldPublicKey
    });
    const signedDto = dto
      .withOperation("asset-channel_basic-asset_PublicKeyContract:RegisterUser")
      .withPublicKeySignedBy(oldPrivateKey)
      .signed(process.env.DEV_ADMIN_PRIVATE_KEY as string);

    // When
    const response = await chaincode.invoke("PublicKeyContract:RegisterUser", signedDto);

    // Then
    expect(response).toEqual(transactionErrorKey("PROFILE_EXISTS"));
    expect(response).toEqual(transactionErrorMessageContains("user client|invalidated"));
    expect(await getPublicKey(chaincode, dto.user)).toEqual(transactionErrorKey("PK_NOT_FOUND"));

    // Case 2: UpdatePublicKey with old public key. It also won't work because
    // the old GCUP-key is marked as invalidated.

    // Given
    const updateDto2 = await createValidSubmitDTO(UpdatePublicKeyDto, {
      publicKey: oldPublicKey,
      userAlias: user.alias
    });
    const signedUpdateDto2 = updateDto2
      .withOperation("asset-channel_basic-asset_PublicKeyContract:UpdatePublicKey")
      .withPublicKeySignedBy(oldPrivateKey)
      .signed(newPrivateKey);

    // When
    const response2 = await chaincode.invoke("PublicKeyContract:UpdatePublicKey", signedUpdateDto2);

    // Then
    expect(response2).toEqual(transactionErrorKey("PROFILE_EXISTS"));
    expect(response2).toEqual(transactionErrorMessageContains("user client|invalidated"));

    // Case 3: UpdatePublicKey where dto is signed with old private key.
    // It won't work because the old key was retired by the rotation.

    // Given
    const randomKeyPair = signatures.genKeyPair();
    const updateDto3 = await createValidSubmitDTO(UpdatePublicKeyDto, {
      publicKey: randomKeyPair.publicKey,
      userAlias: "client|invalidated" as UserAlias
    });
    const signedUpdateDto3 = updateDto3
      .withOperation("asset-channel_basic-asset_PublicKeyContract:UpdatePublicKey")
      .signed(oldPrivateKey);

    // When
    const response3 = await chaincode.invoke("PublicKeyContract:UpdatePublicKey", signedUpdateDto3);

    // Then
    expect(response3).toEqual(transactionErrorKey("RETIRED_PUBLIC_KEY"));
    expect(response3).toEqual(transactionErrorMessageContains("replaced by a key rotation"));
  });
});

describe("New-key proof under a wallet main signature", () => {
  const walletSigningStyles: WalletSigningStyle[] = ["personal_sign", "EIP-712 typed data"];
  const newPrivateKey = "62fa12aaf85829fab618755747a7f75c256bfc5ceab2cc24c668c55f1985cfad";
  const newPublicKey = signatures.getPublicKey(newPrivateKey);

  it.each(walletSigningStyles)("should accept a key rotation signed with %s", async (style) => {
    // Given
    const { chaincode, user } = await setup();
    const proved = (
      await createValidSubmitDTO(UpdatePublicKeyDto, { publicKey: newPublicKey, userAlias: user.alias })
    )
      .withOperation("asset-channel_basic-asset_PublicKeyContract:UpdatePublicKey")
      .withPublicKeySignedBy(newPrivateKey);
    const signedDto = walletSigned(proved, "UpdatePublicKey", user.privateKey, style);

    // When
    const response = await chaincode.invoke("PublicKeyContract:UpdatePublicKey", signedDto);

    // Then
    expect(response).toEqual(transactionSuccess());
    expect(await getPublicKey(chaincode, user.alias)).toEqual(
      transactionSuccess({ publicKey: PublicKeyService.normalizePublicKey(newPublicKey) })
    );
  });

  it.each(walletSigningStyles)(
    "should reject a key rotation signed with %s when the proof covers other values",
    async (style) => {
      // Given
      const { chaincode, user } = await setup();
      const otherProof = (
        await createValidSubmitDTO(UpdatePublicKeyDto, { publicKey: newPublicKey, userAlias: user.alias })
      )
        .withOperation("asset-channel_basic-asset_PublicKeyContract:UpdatePublicKey")
        .withPublicKeySignedBy(newPrivateKey).publicKeySignature;
      const dto = (
        await createValidSubmitDTO(UpdatePublicKeyDto, { publicKey: newPublicKey, userAlias: user.alias })
      ).withOperation("asset-channel_basic-asset_PublicKeyContract:UpdatePublicKey");
      dto.domainName = "GalaChainDev";
      dto.publicKeySignature = otherProof;
      const signedDto = walletSigned(dto, "UpdatePublicKey", user.privateKey, style);

      // When
      const response = await chaincode.invoke("PublicKeyContract:UpdatePublicKey", signedDto);

      // Then
      expect(response).toEqual(transactionErrorKey("VALIDATION_FAILED"));
      expect(response).toEqual(transactionErrorMessageContains("Invalid public key signature"));
      expect(await getPublicKey(chaincode, user.alias)).toEqual(
        transactionSuccess({ publicKey: PublicKeyService.normalizePublicKey(user.publicKey) })
      );
    }
  );

  it.each(walletSigningStyles)("should accept a registration signed with %s", async (style) => {
    // Given
    const chaincode = new TestChaincode([PublicKeyContract]);
    const alias = "client|wallet-registered" as UserAlias;
    const proved = (await createValidSubmitDTO(RegisterUserDto, { user: alias, publicKey: newPublicKey }))
      .withOperation("asset-channel_basic-asset_PublicKeyContract:RegisterUser")
      .withPublicKeySignedBy(newPrivateKey);
    const signedDto = walletSigned(
      proved,
      "RegisterUser",
      process.env.DEV_ADMIN_PRIVATE_KEY as string,
      style
    );

    // When
    const response = await chaincode.invoke("PublicKeyContract:RegisterUser", signedDto);

    // Then
    expect(response).toEqual(transactionSuccess());
    expect(await getPublicKey(chaincode, alias)).toEqual(
      transactionSuccess({ publicKey: PublicKeyService.normalizePublicKey(newPublicKey) })
    );
  });

  it.each(walletSigningStyles)(
    "should reject a registration signed with %s when the proof covers other values",
    async (style) => {
      // Given
      const chaincode = new TestChaincode([PublicKeyContract]);
      const alias = "client|wallet-registered" as UserAlias;
      const otherProof = (
        await createValidSubmitDTO(RegisterUserDto, {
          user: "client|other" as UserAlias,
          publicKey: newPublicKey
        })
      )
        .withOperation("asset-channel_basic-asset_PublicKeyContract:RegisterUser")
        .withPublicKeySignedBy(newPrivateKey).publicKeySignature;
      const dto = (
        await createValidSubmitDTO(RegisterUserDto, { user: alias, publicKey: newPublicKey })
      ).withOperation("asset-channel_basic-asset_PublicKeyContract:RegisterUser");
      dto.domainName = "GalaChainDev";
      dto.publicKeySignature = otherProof;
      const signedDto = walletSigned(dto, "RegisterUser", process.env.DEV_ADMIN_PRIVATE_KEY as string, style);

      // When
      const response = await chaincode.invoke("PublicKeyContract:RegisterUser", signedDto);

      // Then
      expect(response).toEqual(transactionErrorKey("VALIDATION_FAILED"));
      expect(response).toEqual(transactionErrorMessageContains("Invalid secp256k1 public key signature"));
    }
  );
});

describe("Key rotation signed through chain-client", () => {
  it("should accept a rotation whose operation was set before the new-key proof", async () => {
    // Given
    const { chaincode, user } = await setup();
    const chainUser = new ChainUser({ name: "rotator", privateKey: user.privateKey });
    const newChainUser = ChainUser.withRandomKeys("rotator");
    const contractConfig = {
      channel: "asset-channel",
      chaincode: "basic-asset",
      contract: "PublicKeyContract"
    };
    const api = buildChainUserAPI(chainUser)({ contractConfig } as unknown as ChainClient);
    const dto = await createValidSubmitDTO(UpdatePublicKeyDto, {
      publicKey: newChainUser.publicKey,
      userAlias: user.alias
    });
    const proved = newChainUser.signPublicKey(
      dto.withOperation("asset-channel_basic-asset_PublicKeyContract:UpdatePublicKey")
    );

    // When
    const response = await chaincode.invoke(
      "PublicKeyContract:UpdatePublicKey",
      api.signFor("UpdatePublicKey", proved)
    );

    // Then
    expect(response).toEqual(transactionSuccess());
    expect(await getPublicKey(chaincode, user.alias)).toEqual(
      transactionSuccess({ publicKey: PublicKeyService.normalizePublicKey(newChainUser.publicKey) })
    );
  });
});

describe("VerifySignature", () => {
  const operation = "asset-channel_basic-asset_PublicKeyContract:VerifySignature";

  it("should verify signature", async () => {
    // Given
    const { chaincode, user } = await setup();
    const signedDto = createSignedDto(new ChainCallDTO().withOperation(operation), user.privateKey);

    // When
    const response = await chaincode.invoke("PublicKeyContract:VerifySignature", signedDto);

    // Then
    expect(response).toEqual(transactionSuccess());
  });

  it("should fail to verify signature if signerPublicKey is different", async () => {
    // Given
    const { chaincode, user } = await setup();
    const otherUserPublicKey = process.env.DEV_ADMIN_PUBLIC_KEY as string;
    expect(otherUserPublicKey).not.toEqual(user.publicKey);

    const dto = new ChainCallDTO().withOperation(operation);
    dto.signerPublicKey = otherUserPublicKey;
    const signedDto = createSignedDto(dto, user.privateKey);

    // When
    const response = await chaincode.invoke("PublicKeyContract:VerifySignature", signedDto);

    // Then
    expect(response).toEqual(transactionErrorKey("PUBLIC_KEY_MISMATCH"));
  });

  it("should verify DER signature", async () => {
    // Given
    const { chaincode, user } = await setup();
    const dto = new ChainCallDTO().withOperation(operation);
    dto.signerPublicKey = user.publicKey;
    const signedDto = createDerSignedDto(dto, user.privateKey);

    // When
    const response = await chaincode.invoke("PublicKeyContract:VerifySignature", signedDto);

    // Then
    expect(response).toEqual(transactionSuccess());
  });

  it("should fail to verify DER signature if signerPublicKey is different", async () => {
    // Given
    const { chaincode, user } = await setup();
    const otherUserPublicKey = process.env.DEV_ADMIN_PUBLIC_KEY as string;
    expect(otherUserPublicKey).not.toEqual(user.publicKey);

    const dto = new ChainCallDTO().withOperation(operation);
    dto.signerPublicKey = otherUserPublicKey;
    const signedDto = createDerSignedDto(dto, user.privateKey);

    // When
    const response = await chaincode.invoke("PublicKeyContract:VerifySignature", signedDto);

    // Then
    expect(response).toEqual(transactionErrorKey("PK_INVALID_SIGNATURE"));
  });

  it("should verify signature of an unregistered key (success does not prove registration)", async () => {
    // Given
    const chaincode = new TestChaincode([PublicKeyContract]);
    const unregistered = await createEthUser();
    const signedDto = createSignedDto(new ChainCallDTO().withOperation(operation), unregistered.privateKey);

    // When
    const response = await chaincode.invoke("PublicKeyContract:VerifySignature", signedDto);
    const publicKeyResponse = await getPublicKey(chaincode, asValidUserRef(unregistered.alias));

    // Then
    expect(response).toEqual(transactionSuccess());
    expect(publicKeyResponse).toEqual(transactionErrorKey("PK_NOT_FOUND"));
  });
});

describe("GetMyProfile", () => {
  it("should get saved profile (client|)", async () => {
    // Given
    const chaincode = new TestChaincode([PublicKeyContract]);
    const user = await createRegisteredUser(chaincode);
    expect(user.alias).toContain("client|");

    // regular signing
    const dto1 = new GetMyProfileDto().withOperation(
      "asset-channel_basic-asset_PublicKeyContract:GetMyProfile"
    );
    dto1.sign(user.privateKey);

    // DER + signerPublicKey
    const dto2 = new GetMyProfileDto().withOperation(
      "asset-channel_basic-asset_PublicKeyContract:GetMyProfile"
    );
    dto2.signerPublicKey = user.publicKey;
    dto2.sign(user.privateKey, true);

    // DER + signerAddress
    const dto3 = new GetMyProfileDto().withOperation(
      "asset-channel_basic-asset_PublicKeyContract:GetMyProfile"
    );
    dto3.signerAddress = asValidUserRef(user.ethAddress);
    dto3.sign(user.privateKey, true);

    // When
    const resp1 = await chaincode.invoke("PublicKeyContract:GetMyProfile", dto1);
    const resp2 = await chaincode.invoke("PublicKeyContract:GetMyProfile", dto2);
    const resp3 = await chaincode.invoke("PublicKeyContract:GetMyProfile", dto3);

    // Then
    expect(resp1).toEqual(
      transactionSuccess({
        alias: user.alias,
        ethAddress: user.ethAddress,
        roles: [UserRole.EVALUATE, UserRole.SUBMIT],
        signatureQuorum: 1,
        signers: [user.alias]
      })
    );
    expect(resp2).toEqual(resp1);
    expect(resp3).toEqual(resp1);
  });

  it("should authenticate a DER signature for a stable eth| alias after its key rotated", async () => {
    // Given
    const chaincode = new TestChaincode([PublicKeyContract]);
    const user = await createEthUser();
    const newKey = signatures.genKeyPair();
    const rotateDto = (
      await createValidSubmitDTO(UpdatePublicKeyDto, { publicKey: newKey.publicKey, userAlias: user.alias })
    )
      .withOperation("asset-channel_basic-asset_PublicKeyContract:UpdatePublicKey")
      .withPublicKeySignedBy(newKey.privateKey)
      .signed(user.privateKey);
    expect(await chaincode.invoke("PublicKeyContract:UpdatePublicKey", rotateDto)).toEqual(
      transactionSuccess()
    );

    const viaStableAlias = new GetMyProfileDto().withOperation(
      "asset-channel_basic-asset_PublicKeyContract:GetMyProfile"
    );
    viaStableAlias.signerAddress = asValidUserRef(user.alias);
    viaStableAlias.sign(newKey.privateKey, true);

    const viaRetiredAddress = new GetMyProfileDto().withOperation(
      "asset-channel_basic-asset_PublicKeyContract:GetMyProfile"
    );
    viaRetiredAddress.signerAddress = asValidUserRef(user.ethAddress);
    viaRetiredAddress.sign(newKey.privateKey, true);

    // When
    const stableResponse = await chaincode.invoke("PublicKeyContract:GetMyProfile", viaStableAlias);
    const retiredResponse = await chaincode.invoke("PublicKeyContract:GetMyProfile", viaRetiredAddress);

    // Then
    expect(stableResponse).toEqual(transactionSuccess(expect.objectContaining({ alias: user.alias })));
    expect(retiredResponse).not.toEqual(transactionSuccess(expect.anything()));
  });

  it("should get unregistered profile (eth|)", async () => {
    // Given
    const chaincode = new TestChaincode([PublicKeyContract]);
    const user = await createEthUser();
    expect(user.alias).toContain("eth|");

    // regular signing
    const dto1 = new GetMyProfileDto().withOperation(
      "asset-channel_basic-asset_PublicKeyContract:GetMyProfile"
    );
    dto1.sign(user.privateKey);

    // DER + signerPublicKey
    const dto2 = new GetMyProfileDto().withOperation(
      "asset-channel_basic-asset_PublicKeyContract:GetMyProfile"
    );
    dto2.signerPublicKey = user.publicKey;
    dto2.sign(user.privateKey, true);

    // DER + signerAddress
    const dto3 = new GetMyProfileDto().withOperation(
      "asset-channel_basic-asset_PublicKeyContract:GetMyProfile"
    );
    dto3.signerAddress = asValidUserRef(user.ethAddress);
    dto3.sign(user.privateKey, true);

    // When
    const resp1 = await chaincode.invoke("PublicKeyContract:GetMyProfile", dto1);
    const resp2 = await chaincode.invoke("PublicKeyContract:GetMyProfile", dto2);
    const resp3 = await chaincode.invoke("PublicKeyContract:GetMyProfile", dto3);

    // Then
    expect(resp1).toEqual(
      transactionSuccess({
        alias: user.alias,
        ethAddress: user.ethAddress,
        roles: [UserRole.EVALUATE, UserRole.SUBMIT],
        signatureQuorum: 1,
        signers: [user.alias]
      })
    );
    expect(resp2).toEqual(resp1);

    // it is not possible to recover public key from the provided payload
    expect(resp3).toEqual(transactionErrorKey("USER_NOT_REGISTERED"));
  });

  it("should get saved profile (client| with multiple signers)", async () => {
    // Given
    const chaincode = new TestChaincode([PublicKeyContract]);

    const user1 = await createRegisteredUser(chaincode);
    const user2 = await createRegisteredUser(chaincode);
    const user3 = await createRegisteredUser(chaincode);

    const { alias } = await createRegisteredMultiSigUserForUsers(chaincode, {
      users: [user1, user2, user3],
      quorum: 2
    });

    const operationId = "asset-channel_basic-asset_PublicKeyContract:GetMyProfile";

    // signed by first and second key
    const dto1 = new GetMyProfileDto()
      .expiresInMs(60_000)
      .withSigner(alias)
      .withOperation(operationId)
      .signed(user1.privateKey)
      .signed(user2.privateKey);

    // signed by second and third key
    const dto2 = new GetMyProfileDto()
      .expiresInMs(60_000)
      .withSigner(alias)
      .withOperation(operationId)
      .signed(user2.privateKey)
      .signed(user3.privateKey);

    // signed by all keys
    const dto3 = new GetMyProfileDto()
      .expiresInMs(60_000)
      .withSigner(alias)
      .withOperation(operationId)
      .signed(user1.privateKey)
      .signed(user2.privateKey)
      .signed(user3.privateKey);

    // signed by first key only
    const dto4 = new GetMyProfileDto().withSigner(alias).withOperation(operationId).signed(user1.privateKey);

    // When
    const resp1 = await chaincode.invoke("PublicKeyContract:GetMyProfile", dto1);
    const resp2 = await chaincode.invoke("PublicKeyContract:GetMyProfile", dto2);
    const resp3 = await chaincode.invoke("PublicKeyContract:GetMyProfile", dto3);
    const resp4 = await chaincode.invoke("PublicKeyContract:GetMyProfile", dto4);

    // Then
    expect(resp1).toEqual(
      transactionSuccess({
        alias,
        roles: [UserRole.EVALUATE, UserRole.SUBMIT],
        signatureQuorum: 2,
        signers: [user1.alias, user2.alias, user3.alias].sort()
      })
    );

    expect(resp2).toEqual(resp1);
    expect(resp3).toEqual(resp1);

    expect(resp4).toEqual(transactionErrorKey("UNAUTHORIZED"));
    expect(resp4).toEqual(
      transactionErrorMessageContains("Insufficient number of signatures: got 1, required 2.")
    );
  });
});

describe("UpdateUserRoles", () => {
  it("should allow registrar to update user roles for registered client| user", async () => {
    // Given
    const chaincode = new TestChaincode([PublicKeyContract]);

    const adminPrivateKey = process.env.DEV_ADMIN_PRIVATE_KEY as string;
    const adminProfile = await getMyProfile(chaincode, adminPrivateKey);
    expect(adminProfile.Data?.roles).toContain(UserRole.REGISTRAR);

    const user = await createRegisteredUser(chaincode);
    const userProfile = await getUserProfile(chaincode, user.ethAddress);
    expect(userProfile.Data?.roles).not.toContain("CUSTOM_CLIENT_ROLE");
    expect(userProfile.Data?.alias).toContain("client|");

    const dto = await createValidSubmitDTO(UpdateUserRolesDto, {
      user: user.alias,
      roles: ["CUSTOM_CLIENT_ROLE"]
    })
      .withOperation("asset-channel_basic-asset_PublicKeyContract:UpdateUserRoles")
      .signed(adminPrivateKey);

    // When
    const response = await chaincode.invoke("PublicKeyContract:UpdateUserRoles", dto);

    // Then
    expect(response).toEqual(transactionSuccess());

    const updatedUserProfile = await getUserProfile(chaincode, user.ethAddress);
    expect(updatedUserProfile.Data?.roles).toContain("CUSTOM_CLIENT_ROLE");
  });

  it("should allow registrar to update user roles for non-registered eth| user", async () => {
    // Given
    const chaincode = new TestChaincode([PublicKeyContract]);
    const adminPrivateKey = process.env.DEV_ADMIN_PRIVATE_KEY as string;

    const user = await createEthUser();
    const userProfile = await getUserProfile(chaincode, user.ethAddress);
    expect(userProfile.Data).toBeUndefined();

    const dto = await createValidSubmitDTO(UpdateUserRolesDto, {
      user: user.alias,
      roles: ["CUSTOM_ETH_ROLE"]
    })
      .withOperation("asset-channel_basic-asset_PublicKeyContract:UpdateUserRoles")
      .signed(adminPrivateKey);

    // When
    const response = await chaincode.invoke("PublicKeyContract:UpdateUserRoles", dto);

    // Then
    expect(response).toEqual(transactionSuccess());

    const updatedUserProfile = await getUserProfile(chaincode, user.ethAddress);
    expect(updatedUserProfile.Data?.roles).toContain("CUSTOM_ETH_ROLE");
  });

  it("should not allow user to update roles if they do not have the registrar role", async () => {
    // Given
    const chaincode = new TestChaincode([PublicKeyContract]);

    const user = await createRegisteredUser(chaincode);
    const userProfile = await getUserProfile(chaincode, user.ethAddress);
    expect(userProfile.Data?.roles).not.toContain(UserRole.REGISTRAR);

    const dto = await createValidSubmitDTO(UpdateUserRolesDto, {
      user: user.alias,
      roles: ["CUSTOM_ROLE"]
    })
      .withOperation("asset-channel_basic-asset_PublicKeyContract:UpdateUserRoles")
      .signed(user.privateKey);

    // When
    const response = await chaincode.invoke("PublicKeyContract:UpdateUserRoles", dto);

    // Then
    expect(response).toEqual(transactionErrorKey("MISSING_ROLE"));
    expect(response).toEqual(
      transactionErrorMessageContains("does not have one of required roles: REGISTRAR")
    );
  });

  it("should allow to remove only some of self-roles", async () => {
    // Given
    const chaincode = new TestChaincode([PublicKeyContract]);

    const adminPrivateKey = process.env.DEV_ADMIN_PRIVATE_KEY as string;
    const adminProfileResponse = await getMyProfile(chaincode, adminPrivateKey);
    expect(adminProfileResponse).toEqual(transactionSuccess());

    const adminProfile = adminProfileResponse.Data as UserProfileStrict;
    expect(adminProfile.roles).toEqual([
      UserRole.CURATOR,
      UserRole.EVALUATE,
      UserRole.REGISTRAR,
      UserRole.SUBMIT
    ]);

    const removeSubmitDto = await createValidSubmitDTO(UpdateUserRolesDto, {
      user: adminProfile.alias,
      roles: adminProfile.roles.filter((role) => role !== UserRole.SUBMIT)
    })
      .withOperation("asset-channel_basic-asset_PublicKeyContract:UpdateUserRoles")
      .signed(adminPrivateKey);

    const removeCuratorDto = await createValidSubmitDTO(UpdateUserRolesDto, {
      user: adminProfile.alias,
      roles: UserProfile.ADMIN_ROLES.filter((role) => role !== UserRole.CURATOR)
    })
      .withOperation("asset-channel_basic-asset_PublicKeyContract:UpdateUserRoles")
      .signed(adminPrivateKey);

    const removeRegistrarDto = await createValidSubmitDTO(UpdateUserRolesDto, {
      user: adminProfile.alias,
      roles: UserProfile.ADMIN_ROLES.filter((role) => role !== UserRole.REGISTRAR)
    })
      .withOperation("asset-channel_basic-asset_PublicKeyContract:UpdateUserRoles")
      .signed(adminPrivateKey);

    // When
    const removeSubmitResp = await chaincode.invoke("PublicKeyContract:UpdateUserRoles", removeSubmitDto);
    const removeCuratorResp = await chaincode.invoke("PublicKeyContract:UpdateUserRoles", removeCuratorDto);
    const removeRegistrarResp = await chaincode.invoke(
      "PublicKeyContract:UpdateUserRoles",
      removeRegistrarDto
    );

    // Then
    expect(removeSubmitResp).toEqual(transactionSuccess());
    expect(removeCuratorResp).toEqual(
      transactionErrorMessageContains("Cannot remove own admin role: CURATOR")
    );
    expect(removeRegistrarResp).toEqual(
      transactionErrorMessageContains("Cannot remove own admin role: REGISTRAR")
    );

    const updatedAdminProfile = await getMyProfile(chaincode, adminPrivateKey);
    expect(updatedAdminProfile).toEqual(transactionSuccess());
    expect(updatedAdminProfile.Data?.roles).toEqual([UserRole.EVALUATE, ...UserProfile.ADMIN_ROLES].sort());
  });
});

async function setup() {
  const chaincode = new TestChaincode([PublicKeyContract]);
  const user = await createRegisteredUser(chaincode);
  chaincode.setCallingUser(user.alias);
  return { chaincode, user };
}

type WalletSigningStyle = "personal_sign" | "EIP-712 typed data";

/**
 * Adds the account's main signature the way a wallet does: personal_sign keeps the
 * message prefix on the payload, EIP-712 keeps the types and domain.
 */
function walletSigned<T extends ChainCallDTO>(
  dto: T,
  method: string,
  privateKey: string,
  style: WalletSigningStyle
): T {
  const copy = dto.withOperation(dto.dtoOperation as string);
  if (style === "personal_sign") {
    copy.prefix = signatures.ethereumPersonalSignPrefix(signatures.personalSignMessage(copy));
  } else {
    const fields = Object.entries(instanceToPlain(copy)).map(([name, value]) => ({
      name,
      type: typeof value === "number" ? "uint256" : "string"
    }));
    copy.types = { [method]: fields };
    copy.domain = { name: "GalaChainDev" };
  }
  return copy.signed(privateKey);
}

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
  GalaChainResponse,
  GetMyProfileDto,
  GetObjectDto,
  GetPublicKeyDto,
  PublicKey,
  RegisterUserDto,
  UserAlias,
  UserProfile,
  UserRef,
  createValidDTO,
  createValidSubmitDTO,
  signatures
} from "@gala-chain/api";
import { TestChaincode, transactionSuccess } from "@gala-chain/test";
import { instanceToInstance } from "class-transformer";
import { randomUUID } from "crypto";

export interface User {
  alias: UserAlias;
  privateKey: string;
  publicKey: string;
  ethAddress: string;
}

export async function createUser(): Promise<User> {
  const name = ("client|user-" + randomUUID()) as UserAlias;
  const { privateKey, publicKey } = signatures.genKeyPair();
  const ethAddress = signatures.getEthAddress(publicKey);
  return { alias: name, privateKey, publicKey, ethAddress };
}

export async function createEthUser(): Promise<User> {
  const { privateKey, publicKey } = signatures.genKeyPair();
  const ethAddress = signatures.getEthAddress(publicKey);
  const alias = `eth|${ethAddress}` as UserAlias;
  return { alias, privateKey, publicKey, ethAddress };
}

export async function createRegisteredUser(chaincode: TestChaincode): Promise<User> {
  const { alias, privateKey, publicKey, ethAddress } = await createUser();
  const dto = await createValidSubmitDTO(RegisterUserDto, { user: alias, publicKey });
  const signedDto = dto
    .withOperation("asset-channel_basic-asset_PublicKeyContract:RegisterUser")
    .withPublicKeySignedBy(privateKey)
    .signed(process.env.DEV_ADMIN_PRIVATE_KEY as string);
  const response = await chaincode.invoke("PublicKeyContract:RegisterUser", signedDto);
  expect(response).toEqual(transactionSuccess());
  return { alias, privateKey, publicKey, ethAddress };
}

export async function createRegisteredMultiSigUserForUsers(
  chaincode: TestChaincode,
  p: { users: User[]; quorum: number }
): Promise<{ alias: UserAlias }> {
  const alias = ("client|multi-" + randomUUID()) as UserAlias;
  const dto = await createValidSubmitDTO(RegisterUserDto, {
    user: alias,
    signers: p.users.map((u) => u.alias),
    signatureQuorum: p.quorum
  });
  const signedDto = dto
    .withOperation("asset-channel_basic-asset_PublicKeyContract:RegisterUser")
    .signed(process.env.DEV_ADMIN_PRIVATE_KEY as string);
  const response = await chaincode.invoke("PublicKeyContract:RegisterUser", signedDto);
  expect(response).toEqual(transactionSuccess());
  return { alias };
}

export async function createRegisteredMultiSigUser(
  chaincode: TestChaincode,
  p: { keys: number; quorum: number }
): Promise<{ alias: UserAlias; keys: { publicKey: string; privateKey: string }[] }> {
  const alias = ("client|multi-" + randomUUID()) as UserAlias;
  const keys = Array.from({ length: p.keys }, () => signatures.genKeyPair());
  const dto = await createValidSubmitDTO(RegisterUserDto, {
    user: alias,
    signers: keys.map((k) => signatures.getEthAddress(k.publicKey)) as unknown as UserAlias[],
    signatureQuorum: p.quorum
  });
  const signedDto = dto
    .withOperation("asset-channel_basic-asset_PublicKeyContract:RegisterUser")
    .signed(process.env.DEV_ADMIN_PRIVATE_KEY as string);
  const response = await chaincode.invoke("PublicKeyContract:RegisterUser", signedDto);
  expect(response).toEqual(transactionSuccess());
  return { alias, keys };
}

export function createSignedDto(unsigned: ChainCallDTO, privateKey: string) {
  const dto = instanceToInstance(unsigned);
  dto.domainName ??= DEV_SIGNING_DOMAIN;
  const keyBuff = signatures.normalizePrivateKey(privateKey);
  dto.signature = signatures.getSignature(dto, keyBuff);
  expect(dto.signature).toHaveLength(130);
  return dto;
}

export function createDerSignedDto(unsigned: ChainCallDTO, privateKey: string) {
  const dto = instanceToInstance(unsigned);
  dto.domainName ??= DEV_SIGNING_DOMAIN;
  const keyBuff = signatures.normalizePrivateKey(privateKey);
  dto.signature = signatures.getDERSignature(dto, keyBuff);
  expect([138, 140, 142, 144]).toContain(dto.signature.length);
  return dto;
}

export async function getPublicKey(
  chaincode: TestChaincode,
  userRef: UserRef
): Promise<GalaChainResponse<PublicKey>> {
  const dto = await createValidDTO<GetPublicKeyDto>(GetPublicKeyDto, { user: userRef });
  return chaincode.invoke("PublicKeyContract:GetPublicKey", dto);
}

export async function getUserProfile(
  chaincode: TestChaincode,
  address: string
): Promise<GalaChainResponse<UserProfile>> {
  const dto = await createValidDTO(GetObjectDto, {
    objectId: `\u0000GCUP\u0000${address}\u0000`
  });
  return chaincode.invoke("PublicKeyContract:GetObjectByKey", dto);
}

export async function getMyProfile(
  chaincode: TestChaincode,
  privateKey: string
): Promise<GalaChainResponse<UserProfile>> {
  const dto = new GetMyProfileDto().withOperation("asset-channel_basic-asset_PublicKeyContract:GetMyProfile");
  dto.sign(privateKey);
  return chaincode.invoke("PublicKeyContract:GetMyProfile", dto);
}

test.skip("Workaround", () => {
  // workaround for: Your test suite must contain at least one test.
});

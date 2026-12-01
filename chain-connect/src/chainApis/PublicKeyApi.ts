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
  RegisterUserDto,
  UpdatePublicKeyDto,
  UserProfile,
  configuredDtoOperation,
  createValidDTO
} from "@gala-chain/api";

import { GalaChainProvider } from "../GalaChainClient";
import { RegisterUserRequest, UpdatePublicKeyRequest } from "../types";
import { GalaChainBaseApi } from "./GalaChainBaseApi";

/**
 * API client for public key and user profile operations on the GalaChain network.
 * Handles user registration, profile management, and public key updates.
 */
export class PublicKeyApi extends GalaChainBaseApi {
  /**
   * Creates a new PublicKeyApi instance.
   * @param chainCodeUrl - The URL of the public key chaincode service
   * @param connection - The GalaChain provider for network communication
   */
  constructor(chainCodeUrl: string, connection: GalaChainProvider, contract?: string) {
    super(chainCodeUrl, connection, contract);
  }

  // PublicKey Chaincode calls:
  /**
   * Retrieves the current user's profile information.
   * @returns Promise resolving to the user's profile
   */
  public GetMyProfile() {
    return this.submit<UserProfile, { signature?: string }>({
      method: "GetMyProfile",
      payload: {},
      sign: true,
      url: this.chainCodeUrl,
      responseConstructor: UserProfile
    });
  }

  /**
   * Registers a new user on the GalaChain network.
   * @param dto - The user registration request data. When it carries a new-key proof,
   *   prepare it with {@link withNewKeyProof}.
   * @returns Promise resolving to registration confirmation
   * @throws {Error} If a new-key proof is present but dtoOperation or domainName is missing
   */
  public async RegisterUser(dto: RegisterUserRequest) {
    this.requireNewKeyProofFields(dto);
    return this.submit<string, RegisterUserDto>({
      method: "RegisterUser",
      payload: dto,
      sign: true,
      url: this.chainCodeUrl,
      requestConstructor: RegisterUserDto
    });
  }

  /**
   * Updates the public key for the current user.
   * @param dto - The public key update request data, prepared with {@link withNewKeyProof}
   * @returns Promise resolving when the update is complete
   * @throws {Error} If a new-key proof is present but dtoOperation or domainName is missing
   */
  public async UpdatePublicKey(dto: UpdatePublicKeyRequest) {
    this.requireNewKeyProofFields(dto);
    return this.submit<void, UpdatePublicKeyDto>({
      method: "UpdatePublicKey",
      payload: dto,
      sign: true,
      url: this.chainCodeUrl,
      requestConstructor: UpdatePublicKeyDto
    });
  }

  /**
   * Prepares an UpdatePublicKey or RegisterUser payload and adds the proof by the new key.
   * The proof covers every field, so dtoOperation (from the client's channel, chaincode and
   * contract) and, outside mainnet, domainName (from the client's network) are set first.
   * Pass the result to UpdatePublicKey or RegisterUser, which add the account's signature.
   * @param method - The method the payload is submitted to
   * @param dto - The request data. A dtoOperation or domainName it already names is kept.
   * @param newPrivateKey - Private key of the public key being rotated to or registered
   * @returns The payload with dtoOperation, domainName and publicKeySignature set
   * @throws {Error} If no operation can be named because the client lacks channel, chaincode, or contract
   */
  public withNewKeyProof(
    method: "UpdatePublicKey",
    dto: UpdatePublicKeyRequest,
    newPrivateKey: string
  ): Promise<UpdatePublicKeyDto>;
  public withNewKeyProof(
    method: "RegisterUser",
    dto: RegisterUserRequest,
    newPrivateKey: string
  ): Promise<RegisterUserDto>;
  public async withNewKeyProof(
    method: "UpdatePublicKey" | "RegisterUser",
    dto: UpdatePublicKeyRequest | RegisterUserRequest,
    newPrivateKey: string
  ): Promise<UpdatePublicKeyDto | RegisterUserDto> {
    const dtoOperation =
      dto.dtoOperation ?? configuredDtoOperation(this.connection.operationParts(this.contract), method);
    if (dtoOperation === undefined) {
      throw new Error(
        "Cannot create a new-key proof without an operation. Set channel, chaincode, and contract " +
          "on the client, or set dtoOperation on the payload."
      );
    }
    const domainName = dto.domainName ?? this.connection.signingDomainName();
    const payload = { ...dto, dtoOperation, ...(domainName !== undefined ? { domainName } : {}) };
    const prepared =
      method === "RegisterUser"
        ? await createValidDTO(RegisterUserDto, payload as unknown as RegisterUserDto)
        : await createValidDTO(UpdatePublicKeyDto, payload as unknown as UpdatePublicKeyDto);
    return prepared.withPublicKeySignedBy(newPrivateKey);
  }

  /**
   * A new-key proof covers dtoOperation and domainName, and they cannot be added once it
   * exists, so a payload about to be signed without them is stopped here.
   */
  private requireNewKeyProofFields(dto: {
    publicKeySignature?: string;
    signature?: string;
    multisig?: string[];
    dtoOperation?: string;
    domainName?: string;
  }): void {
    const toBeSigned = !dto.signature && !(dto.multisig && dto.multisig.length > 0);
    if (!dto.publicKeySignature || !toBeSigned) {
      return;
    }
    if (!dto.dtoOperation) {
      throw new Error(
        "The new-key proof does not cover dtoOperation. Set dtoOperation before creating the " +
          "new-key proof, or prepare the payload with PublicKeyApi.withNewKeyProof."
      );
    }
    const domainName = this.connection.signingDomainName();
    if (domainName !== undefined && dto.domainName === undefined) {
      throw new Error(
        `The new-key proof does not cover domainName. Set domainName to ${domainName} before ` +
          "creating the new-key proof, or prepare the payload with PublicKeyApi.withNewKeyProof."
      );
    }
  }
}

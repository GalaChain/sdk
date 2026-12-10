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
  ChainError,
  ForbiddenError,
  PublicKey,
  UnauthorizedError,
  UserAlias,
  UserProfileStrict,
  UserRef,
  UserRefValidationResult,
  ValidationFailedError,
  asValidUserAlias,
  signatures,
  validateUserRef
} from "@gala-chain/api";

import { PkInvalidSignatureError, PublicKeyService, resolveUserAlias } from "../services";
import { PkMissingError } from "../services/PublicKeyError";
import { invalidatedUserAlias } from "../services/resolveUserAlias";
import { GalaChainContext } from "../types";
import { getChaincodeId } from "../types/OperationContext";
import { assertSigningDomainName } from "./signingDomainName";

class MissingSignatureError extends ValidationFailedError {
  constructor() {
    super("Signature is missing.");
  }
}

class InvalidSignatureParametersError extends ValidationFailedError {
  constructor(dto: ChainCallDTO | undefined) {
    super(
      `Invalid multisig parameters. A single signature string, or an array of at least 2 signatures is expected, ` +
        `but got 'signature': ${dto?.signature} and 'multisig': ${dto?.multisig}`
    );
  }
}

class MultipleSignaturesNotAllowedError extends ValidationFailedError {
  constructor() {
    super(
      `Multiple signature authentication requires valid signerAddress and dtoExpiresAt, ` +
        "and no signerPublicKey."
    );
  }
}

class CannotRecoverPublicKeyError extends ValidationFailedError {
  constructor(index: number, signature: string) {
    super(`Cannot recover public key from signature: ${signature}.`, { index, signature });
  }
}

class DuplicateSignerError extends ValidationFailedError {
  constructor(signedBy: string[]) {
    super(`Duplicate signer in: ${signedBy.join(", ")}.`, { signedBy });
  }
}

class RedundantSignerPublicKeyError extends ValidationFailedError {
  constructor(recovered: string, inDto: string) {
    super(
      "Public key is redundant when it can be recovered from the signature, or when the address is provided.",
      {
        recovered,
        inDto
      }
    );
  }
}

class PublicKeyMismatchError extends ValidationFailedError {
  constructor(recovered: string, inDto: string) {
    super("Public key recovered from signature is different from the one provided in dto.", {
      recovered,
      inDto
    });
  }
}

class RedundantSignerAddressError extends ValidationFailedError {
  constructor(recovered: string, inDto: string) {
    super("Signer address is redundant when it can be recovered from the signature.", {
      recovered,
      inDto
    });
  }
}

class AddressMismatchError extends ValidationFailedError {
  constructor(recovered: string, inDto: string) {
    super("Signer address recovered from signature is different from the one provided in dto.", {
      recovered,
      inDto
    });
  }
}

class MissingSignerError extends ValidationFailedError {
  constructor(signature: string) {
    super(`Missing signerPublicKey or signerAddress field in dto. Signature: ${signature}.`, { signature });
  }
}

class UserNotRegisteredError extends ValidationFailedError {
  constructor(userId: string) {
    super(`User ${userId} is not registered.`, { userId });
  }
}

export class ChaincodeAuthorizationError extends ForbiddenError {}

class RetiredPublicKeyError extends UnauthorizedError {
  constructor() {
    super(
      "The signing key was replaced by a key rotation and can no longer sign. Sign with the current key."
    );
  }
}

export interface AuthenticateResult {
  alias: UserAlias;
  ethAddress?: string;
  roles: string[];
  signedBy: UserAlias[];
  signatureQuorum: number;
  allowedSigners: UserAlias[];
  isMultisig: boolean;
}

/**
 *
 * @param ctx
 * @param dto
 * @returns User alias of the calling user.
 */
export async function authenticate(
  ctx: GalaChainContext,
  dto: ChainCallDTO | undefined,
  quorum: number | undefined
): Promise<AuthenticateResult> {
  return ctx.otel.send(
    "auth.authenticate",
    {
      "gala.auth.quorum": quorum ?? -1,
      "gala.auth.has_signature": !noSignatures(dto),
      "gala.auth.is_service": !!dto?.signerAddress?.startsWith("service|")
    },
    async (span) => {
      if (noSignatures(dto)) {
        if (dto?.signerAddress?.startsWith("service|")) {
          span?.setAttribute("gala.auth.mode", "origin_chaincode");
          return await authenticateAsOriginChaincode(ctx, dto, dto.signerAddress.slice(8));
        }

        throw new MissingSignatureError();
      }

      if (singleSignature(dto)) {
        span?.setAttribute("gala.auth.mode", "single");
        const result = await authenticateSingleSignature(ctx, dto);
        ensureSignatureQuorumIsMet(result, quorum);
        span?.setAttribute("gala.auth.user", result.alias);
        return result;
      }

      if (multipleSignatures(dto)) {
        span?.setAttribute("gala.auth.mode", "multisig");
        const result = await authenticateMultipleSignatures(ctx, dto);
        ensureSignatureQuorumIsMet(result, quorum);
        span?.setAttribute("gala.auth.user", result.alias);
        return result;
      }

      throw new InvalidSignatureParametersError(dto);
    }
  );
}

export async function authenticateSingleSignature(
  ctx: GalaChainContext,
  dto: ChainCallDTO & { signature: string }
): Promise<AuthenticateResult> {
  assertSigningDomainName(dto);
  const recoveredEth = tryRecoverEthPublicKey(dto.signature, dto);

  if (recoveredEth !== undefined) {
    if (dto.signerPublicKey !== undefined) {
      const hexKey = signatures.getNonCompactHexPublicKey(dto.signerPublicKey);
      if (recoveredEth.publicKeyHex !== hexKey) {
        throw new PublicKeyMismatchError(recoveredEth.publicKeyHex, hexKey);
      } else {
        throw new RedundantSignerPublicKeyError(recoveredEth.publicKeyHex, dto.signerPublicKey);
      }
    }
    if (dto.signerAddress !== undefined) {
      if (dto.signerAddress !== recoveredEth.address) {
        // potentially a multisig profile. The signer is identified by the key that signed,
        // the same way as for multisig arrays, so a key retired by rotation matches no roster.
        const p = await PublicKeyService.getUserProfile(ctx, dto.signerAddress);
        const signerProfile = await getUserProfile(ctx, recoveredEth.publicKeyHex);
        ensureKeyIsNotRetired(signerProfile);
        const alias = signerProfile.alias;
        if (p && (p.signers ?? []).includes(alias)) {
          return multisigAuthResult(p, [alias]);
        } else {
          throw new AddressMismatchError(recoveredEth.address, dto.signerAddress);
        }
      } else {
        throw new RedundantSignerAddressError(recoveredEth.address, dto.signerAddress);
      }
    }

    const p = await getUserProfile(ctx, recoveredEth.publicKeyHex);
    return singleSignAuthResult(p);
  } else if (dto.signerAddress !== undefined) {
    if (dto.signerPublicKey !== undefined) {
      throw new RedundantSignerPublicKeyError(dto.signerAddress, dto.signerPublicKey);
    }

    const resp = await getUserProfileAndPublicKey(ctx, dto.signerAddress);

    if (!dto.isSignatureValid(resp.publicKey.publicKey)) {
      throw new PkInvalidSignatureError(resp.profile.alias);
    }

    return singleSignAuthResult(resp.profile);
  } else if (dto.signerPublicKey !== undefined) {
    if (!dto.isSignatureValid(dto.signerPublicKey)) {
      const address = PublicKeyService.getUserAddress(dto.signerPublicKey);
      throw new PkInvalidSignatureError(address);
    }

    const p = await getUserProfile(ctx, dto.signerPublicKey);
    return singleSignAuthResult(p);
  } else {
    throw new MissingSignerError(dto.signature);
  }
}

async function authenticateMultipleSignatures(
  ctx: GalaChainContext,
  dto: ChainCallDTO & { multisig: string[] }
): Promise<AuthenticateResult> {
  if (
    dto.signerPublicKey !== undefined ||
    dto.signerAddress === undefined ||
    dto.dtoExpiresAt === undefined ||
    dto.multisig.length < 2
  ) {
    throw new MultipleSignaturesNotAllowedError();
  }

  const userAlias = await resolveUserAlias(ctx, dto.signerAddress);

  const multisigProfile = await PublicKeyService.getUserProfile(ctx, userAlias);
  if (multisigProfile === undefined) {
    throw new UserNotRegisteredError(userAlias);
  }

  if (!multisigProfile.signers) {
    throw new UnauthorizedError("Multisig profile does not have signers.");
  }

  const signedBy: UserAlias[] = [];
  const signedBySet = new Set<UserAlias>();

  assertSigningDomainName(dto);
  for (const [index, signature] of dto.multisig.entries()) {
    const recoveredEth = tryRecoverEthPublicKey(signature, dto);
    if (recoveredEth === undefined) {
      throw new CannotRecoverPublicKeyError(index, signature);
    }
    const profile = await getUserProfile(ctx, recoveredEth.publicKeyHex);
    ensureKeyIsNotRetired(profile);

    if (!multisigProfile.signers.includes(profile.alias)) {
      const msg = `Signer ${profile.alias} is not allowed to sign ${dto.signerAddress}.`;
      throw new UnauthorizedError(msg, { signer: profile.alias, signerAddress: dto.signerAddress });
    }

    if (signedBySet.has(profile.alias)) {
      throw new DuplicateSignerError([...signedBy, profile.alias]);
    }

    signedBySet.add(profile.alias);
    signedBy.push(profile.alias);
  }

  return multisigAuthResult(multisigProfile, signedBy);
}

async function getUserProfile(ctx: GalaChainContext, publicKey: string): Promise<UserProfileStrict> {
  const address = PublicKeyService.getUserAddress(publicKey);
  const profile = await PublicKeyService.getUserProfile(ctx, address);

  if (profile !== undefined) {
    return profile;
  }

  return PublicKeyService.getDefaultUserProfile(address);
}

async function getUserProfileAndPublicKey(
  ctx: GalaChainContext,
  signerAddress: string
): Promise<{ profile: UserProfileStrict; publicKey: PublicKey }> {
  const result = validateUserRef(signerAddress);
  const isClientAlias =
    result === UserRefValidationResult.VALID_USER_ALIAS && !signerAddress.startsWith("eth|");
  const isStableEthAlias =
    result === UserRefValidationResult.VALID_USER_ALIAS && signerAddress.startsWith("eth|");

  // it is allowed to use a prefixed or noncanonical eth address spelling
  const addr =
    result === UserRefValidationResult.VALID_ETH_ADDRESS
      ? signatures.normalizeEthAddress(signerAddress)
      : result === UserRefValidationResult.VALID_USER_ALIAS && signerAddress.startsWith("eth|")
        ? signatures.normalizeEthAddress(signerAddress.slice(4))
        : signerAddress;

  let profile = await PublicKeyService.getUserProfile(ctx, addr);

  if (profile === undefined && isClientAlias) {
    // A client alias registered with its own public key (not a multisig roster)
    // is keyed on chain by its derived eth address, not by the alias itself.
    // Resolve it through the registered public key before giving up.
    const aliasPublicKey = await PublicKeyService.getPublicKey(ctx, asValidUserAlias(signerAddress));
    if (aliasPublicKey !== undefined) {
      profile = await PublicKeyService.getUserProfile(
        ctx,
        PublicKeyService.getUserAddress(aliasPublicKey.publicKey)
      );
    }
  }

  if (profile?.alias === invalidatedUserAlias && isStableEthAlias) {
    // An eth|<address> account keeps that alias after rotating to a new key, while the address's
    // own profile is invalidated. Follow the key now registered under the alias. A bare address
    // still names the retired key and stays invalid.
    const aliasPublicKey = await PublicKeyService.getPublicKey(ctx, asValidUserAlias(signerAddress));
    if (aliasPublicKey !== undefined) {
      profile = await PublicKeyService.getUserProfile(
        ctx,
        PublicKeyService.getUserAddress(aliasPublicKey.publicKey)
      );
    }
  }

  if (profile === undefined) {
    throw new UserNotRegisteredError(addr);
  }

  const publicKey = await PublicKeyService.getPublicKey(ctx, profile.alias);

  if (publicKey === undefined) {
    throw new PkMissingError(profile.alias);
  }

  return { profile, publicKey };
}

function tryRecoverEthPublicKey(
  signature: string,
  dto: ChainCallDTO
): { publicKeyHex: string; address: string } | undefined {
  try {
    const publicKeyHex = signatures.recoverPublicKey(signature, dto);
    const address = signatures.getEthAddress(publicKeyHex);
    return { publicKeyHex, address };
  } catch (err) {
    // DER / no-recovery signatures cannot recover a key. Everything else
    // (payload hash, undeclared EIP-712 fields) must surface as-is.
    if (ChainError.from(err).key === "INVALID_SIGNATURE_FORMAT") {
      return undefined;
    }
    throw err;
  }
}

export async function ensureIsAuthenticatedBy(
  ctx: GalaChainContext,
  dto: ChainCallDTO,
  expectedAlias: string,
  quorum: number | undefined,
  options?: { allowRetiredKey?: boolean }
): Promise<{ alias: string; ethAddress?: string }> {
  try {
    const user = await authenticate(ctx, dto, quorum);

    if (user.alias !== expectedAlias) {
      throw new ForbiddenError(`Dto is authenticated by ${user.alias}, not by ${expectedAlias}.`, {
        authorized: user
      });
    }

    return user;
  } catch (err) {
    if (!options?.allowRetiredKey || !(err instanceof RetiredPublicKeyError)) {
      throw err;
    }
    return authenticateRetiredSigner(ctx, dto, expectedAlias);
  }
}

async function authenticateRetiredSigner(
  ctx: GalaChainContext,
  dto: ChainCallDTO,
  expectedAlias: string
): Promise<{ alias: string; ethAddress?: string }> {
  if (dto.signature === undefined && dto.multisig === undefined) {
    throw new MissingSignatureError();
  }

  assertSigningDomainName(dto);

  if (dto.signature !== undefined) {
    const address = await retiredSignerAddress(ctx, dto);
    return verifyRetiredKeyBelongsToAlias(ctx, address, expectedAlias);
  }

  if (dto.multisig !== undefined) {
    for (const [index, sig] of dto.multisig.entries()) {
      const recovered = tryRecoverEthPublicKey(sig, dto);
      if (recovered === undefined) {
        throw new CannotRecoverPublicKeyError(index, sig);
      }
      const profile = await getUserProfile(ctx, recovered.publicKeyHex);
      if (profile.alias === invalidatedUserAlias) {
        await verifyRetiredKeyBelongsToAlias(ctx, recovered.address, expectedAlias);
      }
    }
    return { alias: expectedAlias };
  }

  throw new MissingSignatureError();
}

async function retiredSignerAddress(ctx: GalaChainContext, dto: ChainCallDTO): Promise<string> {
  const recovered = tryRecoverEthPublicKey(dto.signature!, dto);
  if (recovered !== undefined) {
    return recovered.address;
  }
  if (dto.signerPublicKey !== undefined) {
    if (!dto.isSignatureValid(dto.signerPublicKey)) {
      throw new PkInvalidSignatureError(PublicKeyService.getUserAddress(dto.signerPublicKey));
    }
    return PublicKeyService.getUserAddress(dto.signerPublicKey);
  }
  if (dto.signerAddress !== undefined) {
    const resp = await getUserProfileAndPublicKey(ctx, dto.signerAddress);
    if (!dto.isSignatureValid(resp.publicKey.publicKey)) {
      throw new PkInvalidSignatureError(resp.profile.alias);
    }
    return resp.profile.ethAddress ?? PublicKeyService.getUserAddress(resp.publicKey.publicKey);
  }
  throw new MissingSignerError(dto.signature!);
}

async function verifyRetiredKeyBelongsToAlias(
  ctx: GalaChainContext,
  retiredAddress: string,
  expectedAlias: string
): Promise<{ alias: string }> {
  const record = await PublicKeyService.getRotatedKeyRecord(ctx, retiredAddress);
  if (record === undefined || record.previousAlias !== expectedAlias) {
    throw new UnauthorizedError(
      "The signing key was rotated and no rotation record links it to the expected authority.",
      { retiredAddress, expectedAlias }
    );
  }
  return { alias: expectedAlias };
}

/**
 * Authenticate as chaincode on the basis of the chaincodeId from the signed
 * proposal. This is a reliable way to authenticate as chaincode, because the
 * signed proposal is passed by a peer to the chaincode and can't be faked.
 */
export async function authenticateAsOriginChaincode(
  ctx: GalaChainContext,
  dto: ChainCallDTO,
  chaincode: string
): Promise<AuthenticateResult> {
  const chaincodeId = getChaincodeId(ctx);

  if (chaincodeId !== chaincode) {
    const message = `Chaincode authorization failed. Got DTO with signerAddress: ${dto.signerAddress}, but signed proposal has chaincodeId: ${chaincodeId}.`;
    throw new ChaincodeAuthorizationError(message);
  }

  return {
    alias: `service|${chaincode}` as UserAlias,
    roles: [],
    signedBy: [],
    signatureQuorum: 0,
    allowedSigners: [],
    isMultisig: false
  };
}

function noSignatures(dto: ChainCallDTO | undefined): dto is Omit<ChainCallDTO, "signature" | "multisig"> {
  return !!dto && dto.signature === undefined && dto.multisig === undefined;
}

function singleSignature(
  dto: ChainCallDTO | undefined
): dto is Omit<ChainCallDTO, "multisig"> & { signature: string } {
  return !!dto && dto.signature !== undefined && dto.multisig === undefined;
}

function multipleSignatures(
  dto: ChainCallDTO | undefined
): dto is Omit<ChainCallDTO, "signature"> & { multisig: string[] & { signerAddress: UserRef } } {
  return !!dto && dto.multisig !== undefined && dto.multisig.length >= 2 && dto.signature === undefined;
}

function singleSignAuthResult(profile: UserProfileStrict): AuthenticateResult {
  ensureKeyIsNotRetired(profile);
  return {
    alias: profile.alias,
    ethAddress: profile.ethAddress,
    roles: profile.roles,
    signedBy: [profile.alias],
    signatureQuorum: profile.signatureQuorum,
    allowedSigners: [profile.alias],
    isMultisig: false
  };
}

/**
 * Key rotation replaces the profile at the old key's address with the shared invalidated
 * profile. A signature made with that retired key must not authenticate at all.
 */
function ensureKeyIsNotRetired(profile: UserProfileStrict): void {
  if (profile.alias === invalidatedUserAlias) {
    throw new RetiredPublicKeyError();
  }
}

function multisigAuthResult(profile: UserProfileStrict, signedBy: UserAlias[]): AuthenticateResult {
  if (profile.signers === undefined) {
    throw new UnauthorizedError("Multisig profile does not have signers.");
  }
  return {
    alias: profile.alias,
    roles: profile.roles,
    signedBy,
    signatureQuorum: profile.signatureQuorum,
    allowedSigners: profile.signers,
    isMultisig: true
  };
}

export function ensureSignatureQuorumIsMet(a: AuthenticateResult, quorum: number | undefined) {
  const numberOfSignedKeys = a.signedBy.length;

  // Quorum from options overrides quorum from UserProfile
  const requiredQuorum = quorum ?? a.signatureQuorum ?? 1;

  if (requiredQuorum > numberOfSignedKeys) {
    throw new UnauthorizedError(
      `Insufficient number of signatures: got ${numberOfSignedKeys}, required ${requiredQuorum}.`
    );
  }
}

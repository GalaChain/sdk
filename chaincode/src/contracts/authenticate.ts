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

// An ML-DSA-65 signature is about 4.4 KB in base64. Errors carry a short form of such
// long signatures, so the complete value is not reflected back twice in every response.
const MAX_SIGNATURE_LENGTH_IN_ERROR = 200;
function signatureForError(signature: string): string {
  return signature.length <= MAX_SIGNATURE_LENGTH_IN_ERROR
    ? signature
    : `${signature.slice(0, 16)}... (${signature.length} characters)`;
}

class CannotRecoverPublicKeyError extends ValidationFailedError {
  constructor(index: number, signature: string) {
    const short = signatureForError(signature);
    super(`Cannot recover public key from signature: ${short}.`, { index, signature: short });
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
    const short = signatureForError(signature);
    super(`Missing signerPublicKey or signerAddress field in dto. Signature: ${short}.`, {
      signature: short
    });
  }
}

class MlDsaSignerPublicKeyNotAllowedError extends ValidationFailedError {
  constructor() {
    super(
      "ML-DSA-65 public keys are not accepted in signerPublicKey. " +
        "Rotate to the key with UpdatePublicKey, then sign with signerAddress."
    );
  }
}

class StoredPublicKeyMismatchError extends UnauthorizedError {
  constructor(address: string, alias: UserAlias) {
    super(`Public key at address ${address} does not match the key registered for user ${alias}.`, {
      address,
      alias
    });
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

    // a vote of a multisig member with an ML-DSA-65 key; multisig profiles are keyed by alias
    if (signatures.mlDsa65.isSignature(dto.signature) && isClientAlias(dto.signerAddress)) {
      const p = await PublicKeyService.getUserProfile(ctx, dto.signerAddress);
      if (p?.signers !== undefined) {
        const signer = await findMlDsaSigner(ctx, p.signers, dto.signature, dto);
        if (signer === undefined) {
          throw new PkInvalidSignatureError(p.alias);
        }
        return multisigAuthResult(p, [signer]);
      }
    }

    const resp = await getUserProfileAndPublicKey(ctx, dto.signerAddress);

    if (!dto.isSignatureValid(resp.publicKey.publicKey)) {
      throw new PkInvalidSignatureError(resp.profile.alias);
    }

    return singleSignAuthResult(resp.profile);
  } else if (dto.signerPublicKey !== undefined) {
    if (signatures.mlDsa65.isPublicKey(dto.signerPublicKey)) {
      throw new MlDsaSignerPublicKeyNotAllowedError();
    }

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
    let signer: UserAlias;

    if (recoveredEth !== undefined) {
      const profile = await getUserProfile(ctx, recoveredEth.publicKeyHex);
      ensureKeyIsNotRetired(profile);
      signer = profile.alias;
    } else {
      const mlDsaSigner = await findMlDsaSigner(ctx, multisigProfile.signers, signature, dto);
      if (mlDsaSigner === undefined) {
        throw new CannotRecoverPublicKeyError(index, signature);
      }
      signer = mlDsaSigner;
    }

    if (!multisigProfile.signers.includes(signer)) {
      const msg = `Signer ${signer} is not allowed to sign ${dto.signerAddress}.`;
      throw new UnauthorizedError(msg, { signer, signerAddress: dto.signerAddress });
    }

    if (signedBySet.has(signer)) {
      throw new DuplicateSignerError([...signedBy, signer]);
    }

    signedBySet.add(signer);
    signedBy.push(signer);
  }

  return multisigAuthResult(multisigProfile, signedBy);
}

/**
 * An ML-DSA-65 key cannot be recovered from a signature, so a multisig vote is matched
 * against the stored keys of the roster members. Only current keys are stored, so a key
 * retired by rotation matches no member. The roster has at most UserProfile.MAX_SIGNERS
 * members.
 */
async function findMlDsaSigner(
  ctx: GalaChainContext,
  roster: UserAlias[],
  signature: string,
  dto: ChainCallDTO
): Promise<UserAlias | undefined> {
  if (!signatures.mlDsa65.isSignature(signature)) {
    return undefined;
  }

  for (const member of roster) {
    const stored = (await PublicKeyService.getPublicKey(ctx, member))?.publicKey;
    if (
      stored !== undefined &&
      signatures.mlDsa65.isPublicKey(stored) &&
      signatures.mlDsa65.isValid(signature, dto, stored)
    ) {
      return member;
    }
  }

  return undefined;
}

/**
 * Finds the profile of the user who owns the public key. Profiles are indexed by the
 * address of the key, and an address is only 20 bytes, so a different key with the same
 * address must not authenticate as the user: when a key is stored for the user, it has
 * to be this key.
 */
async function getUserProfile(ctx: GalaChainContext, publicKey: string): Promise<UserProfileStrict> {
  const address = PublicKeyService.getUserAddress(publicKey);
  const profile = await PublicKeyService.getUserProfile(ctx, address);

  if (profile !== undefined) {
    await ensureStoredPublicKeyMatches(ctx, profile, address, publicKey);
    return profile;
  }

  return PublicKeyService.getDefaultUserProfile(address);
}

async function ensureStoredPublicKeyMatches(
  ctx: GalaChainContext,
  profile: UserProfileStrict,
  address: string,
  publicKey: string
): Promise<void> {
  // No stored key: an unregistered eth| user with a role-only profile, or a retired
  // key (invalidated profile, rejected later by ensureKeyIsNotRetired).
  const stored = await PublicKeyService.getPublicKey(ctx, profile.alias);
  if (stored?.publicKey === undefined) {
    return;
  }

  const normalize = PublicKeyService.normalizePublicKey;
  if (normalize(stored.publicKey) !== normalize(publicKey)) {
    throw new StoredPublicKeyMismatchError(address, profile.alias);
  }
}

function isClientAlias(signerAddress: string): boolean {
  return (
    validateUserRef(signerAddress) === UserRefValidationResult.VALID_USER_ALIAS &&
    !signerAddress.startsWith("eth|")
  );
}

async function getUserProfileAndPublicKey(
  ctx: GalaChainContext,
  signerAddress: string
): Promise<{ profile: UserProfileStrict; publicKey: PublicKey }> {
  const result = validateUserRef(signerAddress);

  // it is allowed to use a prefixed or noncanonical eth address spelling
  const addr =
    result === UserRefValidationResult.VALID_ETH_ADDRESS
      ? signatures.normalizeEthAddress(signerAddress)
      : result === UserRefValidationResult.VALID_USER_ALIAS && signerAddress.startsWith("eth|")
        ? signatures.normalizeEthAddress(signerAddress.slice(4))
        : signerAddress;

  let profile = await PublicKeyService.getUserProfile(ctx, addr);

  if (profile === undefined && isClientAlias(signerAddress)) {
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
  quorum: number | undefined
): Promise<{ alias: string; ethAddress?: string }> {
  const user = await authenticate(ctx, dto, quorum);

  if (user.alias !== expectedAlias) {
    throw new ForbiddenError(`Dto is authenticated by ${user.alias}, not by ${expectedAlias}.`, {
      authorized: user
    });
  }

  return user;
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

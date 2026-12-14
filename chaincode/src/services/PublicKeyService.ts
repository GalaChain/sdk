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
  ChainObject,
  NotImplementedError,
  PK_INDEX_KEY,
  PublicKey,
  TokenAllowance,
  TokenBalance,
  UP_INDEX_KEY,
  UnauthorizedError,
  UserAlias,
  UserProfile,
  UserProfileStrict,
  ValidationFailedError,
  asValidUserAlias,
  createValidChainObject,
  normalizePublicKey,
  signatures
} from "@gala-chain/api";
import { Context } from "fabric-contract-api";

import { isAllowanceExpired, isAllowanceSpent } from "../allowances";
import { assertNewKeyProofSigningDomainName } from "../contracts/signingDomainName";
import { GalaChainContext } from "../types";
import { TOTAL_RESULTS_LIMIT } from "../utils/state";
import {
  OrphanedStateError,
  OrphanedStateScanIncompleteError,
  PkExistsError,
  PkInvalidSignatureError,
  PkMissingError,
  PkNotFoundError,
  ProfileExistsError,
  UserProfileNotFoundError
} from "./PublicKeyError";
import { RotatedKeyRecord } from "./RotatedKeyRecord";

export class PublicKeyService {
  private static PK_INDEX_KEY = PK_INDEX_KEY;
  private static UP_INDEX_KEY = UP_INDEX_KEY;

  public static getPublicKeyKey(ctx: Context, userAlias: string): string {
    return ctx.stub.createCompositeKey(PublicKeyService.PK_INDEX_KEY, [userAlias]);
  }

  public static getUserProfileKey(ctx: Context, address: string): string {
    return ctx.stub.createCompositeKey(PublicKeyService.UP_INDEX_KEY, [address]);
  }

  public static normalizePublicKey = normalizePublicKey;

  public static async putPublicKey(
    ctx: GalaChainContext,
    publicKey: string,
    userAlias: string
  ): Promise<PublicKey> {
    const key = PublicKeyService.getPublicKeyKey(ctx, userAlias);
    const obj = new PublicKey();

    obj.publicKey = PublicKeyService.normalizePublicKey(publicKey);

    const data = Buffer.from(obj.serialize());
    await ctx.stub.putState(key, data);

    return obj;
  }

  public static async putUserProfile(
    ctx: GalaChainContext,
    userAlias: UserAlias,
    roles: string[] | undefined,
    address: { ethAddress?: string } | undefined,
    signers: UserAlias[] | undefined,
    signatureQuorum: number
  ): Promise<void> {
    const upKeyPart = address?.ethAddress ?? userAlias;
    const key = PublicKeyService.getUserProfileKey(ctx, upKeyPart);
    const obj = new UserProfile();
    obj.alias = userAlias;
    obj.signatureQuorum = signatureQuorum;
    obj.roles = roles ?? Array.from(UserProfile.DEFAULT_ROLES);

    if (address?.ethAddress) {
      obj.ethAddress = address.ethAddress;
    }

    if (signers) {
      // A transaction carries at most MAX_MULTISIG_SIGNERS signatures, so a larger roster or
      // quorum would leave the profile unable to authorize the change that repairs it.
      if (signers.length > UserProfile.MAX_SIGNERS) {
        throw new ValidationFailedError(
          `A multisig profile may have at most ${UserProfile.MAX_SIGNERS} signers, got ${signers.length}`
        );
      }
      const maxQuorum = Math.min(signers.length, ChainCallDTO.MAX_MULTISIG_SIGNERS);
      if (signatureQuorum > maxQuorum) {
        throw new ValidationFailedError(
          `Quorum ${signatureQuorum} cannot be reached: at most ${maxQuorum} signatures can authorize this profile`
        );
      }
      obj.signers = signers.sort();
    }

    const data = Buffer.from(obj.serialize());
    await ctx.stub.putState(key, data);
  }

  public static async invalidateUserProfile(ctx: GalaChainContext, address: string): Promise<void> {
    const key = PublicKeyService.getUserProfileKey(ctx, address);
    const userProfile = await createValidChainObject(UserProfile, {
      alias: asValidUserAlias(`client|invalidated`),
      ethAddress: "0000000000000000000000000000000000000000",
      roles: []
    });

    const data = Buffer.from(userProfile.serialize());
    await ctx.stub.putState(key, data);
  }

  public static async putRotatedKeyRecord(
    ctx: GalaChainContext,
    oldEthAddress: string,
    previousAlias: UserAlias
  ): Promise<void> {
    const record = new RotatedKeyRecord();
    record.ethAddress = oldEthAddress;
    record.previousAlias = previousAlias;
    const key = ChainObject.getCompositeKeyFromParts(RotatedKeyRecord.INDEX_KEY, [oldEthAddress]);
    await ctx.stub.putState(key, Buffer.from(record.serialize()));
  }

  public static async getRotatedKeyRecord(
    ctx: GalaChainContext,
    ethAddress: string
  ): Promise<RotatedKeyRecord | undefined> {
    const key = ChainObject.getCompositeKeyFromParts(RotatedKeyRecord.INDEX_KEY, [ethAddress]);
    const data = await ctx.stub.getCachedState(key);
    if (data.length === 0) {
      return undefined;
    }
    return ChainObject.deserialize<RotatedKeyRecord>(RotatedKeyRecord, data.toString());
  }

  public static getUserAddress(publicKey: string): string {
    return signatures.getEthAddress(signatures.getNonCompactHexPublicKey(publicKey));
  }

  public static async getUserProfile(
    ctx: GalaChainContext,
    address: string
  ): Promise<UserProfileStrict | undefined> {
    const key = PublicKeyService.getUserProfileKey(ctx, address);
    const data = await ctx.stub.getCachedState(key);

    if (data.length > 0) {
      const userProfile = ChainObject.deserialize<UserProfile>(UserProfile, data.toString());

      if (userProfile.roles === undefined) {
        userProfile.roles = Array.from(UserProfile.DEFAULT_ROLES);
      }

      if (userProfile.signatureQuorum === undefined) {
        userProfile.signatureQuorum = 1;
      }

      return userProfile as UserProfileStrict;
    }

    // check if we want the profile of the admin
    const adminPublicKey = ctx.config.adminPublicKey;
    if (adminPublicKey) {
      const nonCompactPK = signatures.getNonCompactHexPublicKey(adminPublicKey);
      const adminEthAddress = signatures.getEthAddress(nonCompactPK);

      if (adminEthAddress === address) {
        const message =
          `User Profile is not saved on chain for user ${adminEthAddress}. ` +
          `But an admin public key is configured for the user. ` +
          `Thus, the configured public key will be used with signature quorum 1. ` +
          `It is highly recommended to register the admin user with multisig enabled.`;
        ctx.logging.getLogger().warn(message);

        const alias = (ctx.config.adminUserId ?? `eth|${adminEthAddress}`) as UserAlias;

        if (!alias.startsWith("eth|") && !alias.startsWith("client|")) {
          const message = `Invalid alias for user: ${alias} with public key: ${adminPublicKey}`;
          throw new UnauthorizedError(message, { alias, publicKey: adminPublicKey });
        }

        const adminProfile = new UserProfile();
        adminProfile.ethAddress = adminEthAddress;
        adminProfile.alias = alias;
        adminProfile.roles = [...UserProfile.ADMIN_ROLES, ...UserProfile.DEFAULT_ROLES].sort();
        adminProfile.signatureQuorum = 1;

        return adminProfile as UserProfileStrict;
      }
    }

    return undefined;
  }

  public static getDefaultPublicKey(publicKey: string): PublicKey {
    const pk = new PublicKey();
    pk.publicKey = publicKey;

    return pk;
  }

  public static getDefaultUserProfile(address: string): UserProfileStrict {
    const profile = new UserProfile();
    profile.alias = asValidUserAlias(`eth|${address}`);
    profile.ethAddress = address;
    profile.roles = Array.from(UserProfile.DEFAULT_ROLES);
    profile.signatureQuorum = 1;

    return profile as UserProfileStrict;
  }

  /**
   * A role-only profile is a provisional profile created by a role update for an
   * otherwise unregistered eth| user. It is keyed by the user's eth address,
   * carries the self-custody eth| alias for that address, has no signers, and has
   * no public key recorded. Such a profile does not complete registration, so it
   * must not permanently reserve the address: registration or key rotation that
   * proves possession of the matching key may replace it.
   *
   * A completed self-custody registration has the same alias/signers shape but
   * stores a public key under its alias, so it is not role-only and keeps
   * reserving the address against registration and key rotation.
   */
  public static async isRoleOnlyProfile(
    ctx: GalaChainContext,
    profile: UserProfileStrict,
    address: string
  ): Promise<boolean> {
    const matchesShape =
      profile.signers === undefined &&
      profile.alias.startsWith("eth|") &&
      profile.alias.slice(4).toLowerCase() === address.toLowerCase();

    if (!matchesShape) {
      return false;
    }

    const existingPublicKey = await PublicKeyService.getPublicKey(ctx, profile.alias);
    return existingPublicKey === undefined;
  }

  /**
   * When registration or key rotation replaces a provisional role-only profile,
   * the roles already granted to that profile must be kept rather than dropped.
   * This merges those roles into the roles of the profile being written. The
   * base roles are returned unchanged when there is no role-only profile to
   * merge (a fresh registration or a rotation into an unused address).
   */
  private static mergeRoleOnlyProfileRoles(
    baseRoles: string[] | undefined,
    roleOnlyProfile: UserProfileStrict | undefined
  ): string[] | undefined {
    if (roleOnlyProfile === undefined) {
      return baseRoles;
    }

    if (baseRoles === undefined) {
      return roleOnlyProfile.roles;
    }

    return Array.from(new Set([...baseRoles, ...roleOnlyProfile.roles])).sort();
  }

  public static async getPublicKey(ctx: GalaChainContext, userId: UserAlias): Promise<PublicKey | undefined> {
    const key = PublicKeyService.getPublicKeyKey(ctx, userId);
    const data = await ctx.stub.getCachedState(key);

    if (data.length > 0) {
      const publicKey = ChainObject.deserialize<PublicKey>(PublicKey, data.toString());
      return publicKey;
    }

    const adminUserId = ctx.config.adminUserId;
    const adminPublicKey = ctx.config.adminPublicKey;
    if (adminUserId !== undefined && userId === adminUserId && adminPublicKey !== undefined) {
      const message =
        `Public key is not saved on chain for user ${userId}. ` +
        `But an admin user id and admin public key are configured for the user. ` +
        `Thus, the configured public key will be used.`;
      ctx.logging.getLogger().warn(message);

      const pk = new PublicKey();
      pk.publicKey = adminPublicKey;
      return pk;
    }

    return undefined;
  }

  /**
   * Ensures a signer entry can contribute a signature vote during multisig
   * authentication. Unregistered Ethereum signers are supported, as a leaf
   * signature recovers the eth| alias directly; only the zero address can never
   * sign. Every other entry must have a single public key registered on chain
   * so that a recovered leaf key maps back to it. This rejects service and
   * system identities, nested multisig aliases, and unregistered client
   * aliases, none of which can supply a matching vote.
   */
  public static async ensureSignerCanAuthenticate(ctx: GalaChainContext, signer: UserAlias): Promise<void> {
    if (signer.startsWith("eth|")) {
      const address = signer.slice(4).toLowerCase();
      if (/^0+$/.test(address)) {
        throw new ValidationFailedError(`Signer ${signer} cannot supply a signature`, { signer });
      }
      return;
    }

    const publicKey = await PublicKeyService.getPublicKey(ctx, signer);
    if (publicKey?.publicKey === undefined) {
      throw new ValidationFailedError(
        `Signer ${signer} cannot supply a signature and is not allowed as a signer`,
        { signer }
      );
    }
  }

  /**
   * Rejects registering an address under a new alias while its self-custody
   * eth| alias still holds state that would be left behind.
   *
   * Only token balances and allowances are checked, on purpose: these are the
   * references that would make assets unreachable under the new alias. An
   * empty balance counts when it carries destination restrictions, so a new
   * alias cannot be used to receive tokens free of them. Other
   * references (token class authorities, multisig rosters, and similar) are out
   * of scope here and will be handled if they turn out to matter.
   *
   * The checks are bounded: the balance query and the allowance query both use
   * the alias as the leading chain key and stop at the first match. A query
   * that reaches the peer's row limit without a match fails rather than
   * passing, because the rows it did not read could hold state. Only
   * allowances granted to the alias are checked; allowances granted by the
   * alias are not indexed by grantor and are left out of this check.
   */
  private static async ensureAddressHoldsNoOrphanableState(
    ctx: GalaChainContext,
    ethAlias: UserAlias
  ): Promise<void> {
    if (await PublicKeyService.holdsNonEmptyBalance(ctx, ethAlias)) {
      throw new OrphanedStateError(ethAlias);
    }

    if (await PublicKeyService.holdsAnyAllowance(ctx, ethAlias)) {
      throw new OrphanedStateError(ethAlias);
    }
  }

  private static async holdsNonEmptyBalance(ctx: GalaChainContext, owner: UserAlias): Promise<boolean> {
    return PublicKeyService.anyRowUnderAlias(ctx, TokenBalance.INDEX_KEY, owner, (value) => {
      const balance = ChainObject.deserialize<TokenBalance>(TokenBalance, value);
      // Non-zero fungible quantity or any held NFT instance ids.
      if (balance.getAllowanceCheckInstanceIds().length > 0) {
        return true;
      }
      // An empty balance still carries curator-set destination restrictions. Under a new alias the
      // owner would receive into a fresh, unrestricted balance, so keep the restriction in force.
      return PublicKeyService.hasDestinationRestriction(ctx, balance);
    });
  }

  /**
   * Returns true at the first row stored under the alias that `matches` accepts.
   *
   * The peer stops a range query at TOTAL_RESULTS_LIMIT rows, so running out of rows at that count
   * does not show that the alias holds nothing further on. A scan that reaches the limit without a
   * match fails instead of being treated as complete.
   */
  private static async anyRowUnderAlias(
    ctx: GalaChainContext,
    indexKey: string,
    alias: UserAlias,
    matches: (value: string) => boolean
  ): Promise<boolean> {
    const iterator = ctx.stub.getCachedStateByPartialCompositeKey(indexKey, [alias]);

    // Rows hidden by deletes staged in this transaction are dropped by the cached iterator, but
    // the peer still read them, so count them too.
    const ledgerRowsBefore = ctx.stub.getReadRowCount();
    let scanned = 0;
    const reachedLimit = () =>
      Math.max(scanned, ctx.stub.getReadRowCount() - ledgerRowsBefore) >= TOTAL_RESULTS_LIMIT;

    for await (const res of iterator) {
      scanned++;
      if (matches(Buffer.from(res.value).toString("utf8"))) {
        return true;
      }
      if (reachedLimit()) {
        throw new OrphanedStateScanIncompleteError(alias, TOTAL_RESULTS_LIMIT);
      }
    }

    if (reachedLimit()) {
      throw new OrphanedStateScanIncompleteError(alias, TOTAL_RESULTS_LIMIT);
    }
    return false;
  }

  private static hasDestinationRestriction(ctx: GalaChainContext, balance: TokenBalance): boolean {
    const targets = balance.targets;
    if (targets === undefined) {
      return false;
    }
    targets.promoteDue(ctx.txUnixTime);
    return targets.allowed !== undefined || targets.pendingAllowed !== undefined;
  }

  private static async holdsAnyAllowance(ctx: GalaChainContext, alias: UserAlias): Promise<boolean> {
    // Only allowances granted to the alias are checked. grantedTo is the
    // leading chain key, so the alias targets those records directly and the
    // query stops at the first match that has usable capacity.
    //
    // Allowances granted by the alias are not checked: the allowance index is
    // keyed by grantedTo, not by grantor, so there is no bounded query for
    // them. Walking the whole allowance table on every registration is not
    // acceptable, so grants made by the address are left out of this check.
    return PublicKeyService.anyRowUnderAlias(ctx, TokenAllowance.INDEX_KEY, alias, (value) => {
      const allowance = ChainObject.deserialize<TokenAllowance>(TokenAllowance, value);
      return (
        !isAllowanceExpired(ctx, allowance) && !isAllowanceSpent(allowance) && !allowance.quantity.isZero()
      );
    });
  }

  public static async registerUser(
    ctx: GalaChainContext,
    publicKey: string | undefined,
    signers: UserAlias[] | undefined,
    userAlias: UserAlias,
    signatureQuorum: number,
    dto?: ChainCallDTO & { publicKeySignature?: string }
  ): Promise<string> {
    if (publicKey && signers) {
      throw new ValidationFailedError("Cannot use both publicKey and signers");
    }

    const isMultisig = signers && !publicKey;

    if (!isMultisig && signatureQuorum !== 1) {
      throw new ValidationFailedError("Signature quorum must be 1 for non-multisig users");
    }

    // Validate signature quorum doesn't exceed number of public keys
    if (signatureQuorum > (signers?.length ?? 1)) {
      throw new ValidationFailedError("Signature quorum cannot exceed number of signers");
    }

    // Check for duplicate signers. Note: at this point signers is a list
    // of UserAlias objects (unambiguous user identifiers on chain)
    if (signers && signers.length !== new Set(signers).size) {
      throw new ValidationFailedError(`Found duplicate signers in: ${signers.join(",")}`);
    }

    // Require every signer to be able to contribute a signature vote, so the
    // quorum bound over the roster length matches the usable distinct identities
    if (signers) {
      for (const signer of signers) {
        await PublicKeyService.ensureSignerCanAuthenticate(ctx, signer);
      }
    }

    // Validate public key signature when publicKey is provided (for single-signed users)
    if (publicKey && !signers && dto) {
      const publicKeySignature = dto.publicKeySignature;

      if (publicKeySignature === undefined) {
        throw new ValidationFailedError("Public key signature is missing");
      }

      const isSignatureValid = signatures.isValidSignature(
        publicKeySignature,
        signatures.newKeyProofPayload(dto),
        publicKey
      );
      if (!isSignatureValid) {
        throw new ValidationFailedError(`Invalid secp256k1 public key signature`);
      }
      assertNewKeyProofSigningDomainName(dto);
    }

    const currPublicKey = await PublicKeyService.getPublicKey(ctx, userAlias);

    if (currPublicKey) {
      throw new PkExistsError(userAlias);
    }

    // If public key is used, use the address derived from the public key
    // Otherwise, for multisig, we use the provided user alias as the address
    const address = publicKey ? PublicKeyService.getUserAddress(publicKey) : userAlias;

    // If a user profile already exists on chain for this ethereum address, we
    // should not allow registering the same user again. A provisional role-only
    // profile is the exception: it does not complete registration, so possession
    // of the matching key may upgrade it while keeping its assigned roles. This is
    // determined before writing the new public key so the role-only check reflects
    // the pre-registration state of the address.
    const existingUserProfile = await PublicKeyService.getUserProfile(ctx, address);
    const upgradeRoleOnlyProfile =
      existingUserProfile !== undefined &&
      (await PublicKeyService.isRoleOnlyProfile(ctx, existingUserProfile, address));
    if (existingUserProfile !== undefined && !upgradeRoleOnlyProfile) {
      throw new ProfileExistsError(address, existingUserProfile.alias);
    }

    // If multisig user profile already exists on chain for this alias,
    // we should not allow registering the same user again
    const existingMultisigUserProfile = await PublicKeyService.getUserProfile(ctx, userAlias);
    if (existingMultisigUserProfile !== undefined) {
      throw new ProfileExistsError(userAlias, existingMultisigUserProfile.alias);
    }

    // A single-signed registration moves the address from its self-custody
    // eth| alias to the provided alias. Reject it while the eth| alias still
    // holds state that the new alias could not reach, so the owner moves or
    // uses it first. Only skipped when the address registers under its own
    // eth| alias, where there is no such transition.
    if (publicKey && !signers) {
      const selfCustodyAlias = asValidUserAlias(`eth|${address}`);
      if (userAlias !== selfCustodyAlias) {
        await PublicKeyService.ensureAddressHoldsNoOrphanableState(ctx, selfCustodyAlias);
      }
    }

    // put public key only for single signed users
    if (publicKey && !signers) {
      await PublicKeyService.putPublicKey(ctx, publicKey, userAlias);
    }

    const addressObj = signers ? {} : { ethAddress: address };

    // Keep roles already assigned to a provisional profile being upgraded;
    // otherwise assign the default roles for a fresh registration.
    const profileRoles = PublicKeyService.mergeRoleOnlyProfileRoles(
      undefined,
      upgradeRoleOnlyProfile ? existingUserProfile : undefined
    );

    // Create user profile for this address
    await PublicKeyService.putUserProfile(ctx, userAlias, profileRoles, addressObj, signers, signatureQuorum);

    return userAlias;
  }

  public static async updatePublicKey(
    ctx: GalaChainContext,
    dto: { publicKey: string; userAlias: UserAlias; publicKeySignature?: string }
  ): Promise<void> {
    const userAlias = ctx.callingUser;
    const newPublicKey = dto.publicKey;
    const newPublicKeySignature = dto.publicKeySignature;

    if (ctx.callingUserSignedBy.length !== 1) {
      const msg =
        `Expected exactly 1 signed by key for user ${userAlias}, ` +
        `but was signed by: ${ctx.callingUserSignedBy.join(", ")}`;
      throw new UnauthorizedError(msg);
    }

    if (dto.userAlias !== userAlias) {
      throw new UnauthorizedError(
        `New key proof is for user ${dto.userAlias}, but the calling user is ${userAlias}`
      );
    }

    if (newPublicKeySignature === undefined) {
      throw new ValidationFailedError("Public key signature is missing");
    }

    const isSignatureValid = signatures.isValidSignature(
      newPublicKeySignature,
      signatures.newKeyProofPayload(dto),
      newPublicKey
    );
    if (!isSignatureValid) {
      throw new ValidationFailedError(`Invalid public key signature`);
    }
    assertNewKeyProofSigningDomainName(dto);

    const currentPublicKeyObj = await PublicKeyService.getPublicKey(ctx, userAlias);
    const oldAddress = ctx.callingUserAddress;

    // If public key exists, verify ownership by checking address match
    if (currentPublicKeyObj !== undefined) {
      if (currentPublicKeyObj.publicKey === undefined) {
        throw new NotImplementedError("UpdatePublicKey for multisig is not supported");
      }

      // Verify ownership: ensure the address derived from the stored public key matches the calling user's address
      const storedAddress = PublicKeyService.getUserAddress(currentPublicKeyObj.publicKey);
      if (storedAddress !== oldAddress) {
        throw new UnauthorizedError(
          `Public key address mismatch: stored public key maps to ${storedAddress} but signature-derived address is ${oldAddress}`
        );
      }
    } else {
      // No public key exists - only allow creation for eth| users
      if (!userAlias.startsWith("eth|")) {
        throw new PkNotFoundError(userAlias);
      }
    }

    // need to fetch userProfile from old address
    const userProfile = await PublicKeyService.getUserProfile(ctx, oldAddress);
    const signatureQuorum = userProfile?.signatureQuorum ?? 1;

    // invalidate old user profile to prevent double registration under old public key
    // do it also for unregistered users (no check if profile exists)
    await PublicKeyService.invalidateUserProfile(ctx, oldAddress);

    // Record which alias the retired address belonged to so historical proofs
    // signed before this rotation can still be verified.
    await PublicKeyService.putRotatedKeyRecord(ctx, oldAddress, userAlias);

    // ensure no user profile exists under new address, unless it is a
    // provisional role-only profile that possession of the new key may replace
    const newAddress = PublicKeyService.getUserAddress(newPublicKey);
    const newUserProfile = await PublicKeyService.getUserProfile(ctx, newAddress);
    const replacesRoleOnlyProfile =
      newUserProfile !== undefined &&
      (await PublicKeyService.isRoleOnlyProfile(ctx, newUserProfile, newAddress));
    if (newUserProfile !== undefined && !replacesRoleOnlyProfile) {
      throw new ProfileExistsError(newAddress, newUserProfile.alias);
    }

    // Rotating the key binds the alias to a new address. If that address still
    // has a self-custody eth| alias holding state, moving the alias onto it
    // would leave that state unreachable under the alias, so reject the
    // rotation until the owner moves or uses it first. Skipped when the alias
    // is that same eth| alias, where there is no such transition.
    const newSelfCustodyAlias = asValidUserAlias(`eth|${newAddress}`);
    if (userAlias !== newSelfCustodyAlias) {
      await PublicKeyService.ensureAddressHoldsNoOrphanableState(ctx, newSelfCustodyAlias);
    }

    const newNormalizedPublicKey = PublicKeyService.normalizePublicKey(newPublicKey);

    const addressObj = { ethAddress: newAddress };

    // Keep the roles already granted to a provisional role-only profile at the
    // new address by merging them into the rotated profile, the same way
    // registration does.
    const profileRoles = PublicKeyService.mergeRoleOnlyProfileRoles(
      userProfile?.roles,
      replacesRoleOnlyProfile ? newUserProfile : undefined
    );

    // update PublicKey, and add user profile under new eth address
    await PublicKeyService.putPublicKey(ctx, newNormalizedPublicKey, userAlias);
    await PublicKeyService.putUserProfile(
      ctx,
      userAlias,
      profileRoles,
      addressObj,
      undefined,
      signatureQuorum
    );
  }

  public static async updateUserRoles(
    ctx: GalaChainContext,
    user: UserAlias,
    roles: string[]
  ): Promise<void> {
    const publicKey = await PublicKeyService.getPublicKey(ctx, user);
    const allowedUnregisteredUsers = user.startsWith("eth|");

    const address = publicKey
      ? PublicKeyService.getUserAddress(publicKey.publicKey)
      : allowedUnregisteredUsers
        ? user.slice(4)
        : user;

    let userProfile = await PublicKeyService.getUserProfile(ctx, address);
    if (userProfile === undefined) {
      if (allowedUnregisteredUsers) {
        userProfile = PublicKeyService.getDefaultUserProfile(address);
      } else {
        throw new UserProfileNotFoundError(user);
      }
    }

    if (!Array.isArray(roles) || roles.some((role) => typeof role !== "string" || role.length === 0)) {
      throw new ValidationFailedError("roles must be an array of non-empty strings");
    }

    const currentRolesSet = new Set(userProfile.roles);
    const newRolesSet = new Set(roles);

    // cannot remove own admin role
    if (user === ctx.callingUser) {
      UserProfile.ADMIN_ROLES.forEach((role) => {
        if (currentRolesSet.has(role) && !newRolesSet.has(role)) {
          throw new ValidationFailedError(`Cannot remove own admin role: ${role}`);
        }
        // note: since only the registrar can update user roles, there is no need
        // to verify self-adding of REGISTRAR role, and self-adding of CURATOR role
        // is allowed.
      });
    }

    await PublicKeyService.putUserProfile(
      ctx,
      user,
      Array.from(newRolesSet).sort(),
      userProfile,
      userProfile.signers,
      userProfile.signatureQuorum
    );
  }

  public static async addSigner(ctx: GalaChainContext, newSigner: UserAlias): Promise<void> {
    const userAlias = ctx.callingUser;
    const currentUserProfile = await PublicKeyService.getUserProfile(ctx, userAlias);

    if (currentUserProfile === undefined) {
      throw new UserProfileNotFoundError(userAlias);
    }

    if (currentUserProfile.signers === undefined) {
      throw new ValidationFailedError("Cannot add signer to a single signed user");
    }

    await PublicKeyService.ensureSignerCanAuthenticate(ctx, newSigner);

    const allSigners = currentUserProfile.signers ?? [];

    // Check if the new signer already exists
    if (allSigners.includes(newSigner)) {
      throw new ValidationFailedError(`Signer ${newSigner} is already in the list of signers`);
    }

    // Add the new signer
    allSigners.push(newSigner);
    allSigners.sort();

    await PublicKeyService.putUserProfile(
      ctx,
      userAlias,
      currentUserProfile.roles,
      currentUserProfile,
      allSigners,
      currentUserProfile.signatureQuorum
    );
  }

  public static async removeSigner(
    ctx: GalaChainContext,
    signerToRemove: UserAlias,
    storedReference?: UserAlias
  ): Promise<void> {
    const userAlias = ctx.callingUser;
    const currentUserProfile = await PublicKeyService.getUserProfile(ctx, userAlias);

    if (currentUserProfile === undefined) {
      throw new UserProfileNotFoundError(userAlias);
    }

    const allSigners = currentUserProfile.signers ?? [];

    // Prefer removing a specifically stored eth| reference over the alias its
    // address may have later been registered under, so a stale entry can be removed.
    const signer =
      storedReference !== undefined && allSigners.includes(storedReference)
        ? storedReference
        : signerToRemove;

    // Require the signer to actually be present, so a removal cannot report
    // success without changing the roster.
    if (!allSigners.includes(signer)) {
      throw new ValidationFailedError(`Signer ${signer} is not in the list of signers`);
    }

    // Check if we have multiple signers (multisig setup)
    if (allSigners.length <= 1) {
      throw new ValidationFailedError("Cannot remove the only signer");
    }

    // Check if removing this key would make the number of keys below quorum
    if (allSigners.length - 1 < currentUserProfile.signatureQuorum) {
      throw new ValidationFailedError("Cannot remove signer: would make number of signers below quorum");
    }

    // Check if the signer to remove is the calling transaction signer
    if (ctx.callingUserSignedBy.includes(signer)) {
      const msg = `Cannot remove the signer ${signer} that is the calling transaction signer`;
      throw new ValidationFailedError(msg);
    }

    // Update signers list by removing the signer
    const updatedSigners = allSigners.filter((s) => s !== signer);
    updatedSigners.sort();

    await PublicKeyService.putUserProfile(
      ctx,
      userAlias,
      currentUserProfile.roles,
      currentUserProfile,
      updatedSigners,
      currentUserProfile.signatureQuorum
    );
  }

  public static async updateQuorum(ctx: GalaChainContext, newQuorum: number): Promise<void> {
    const userAlias = ctx.callingUser;
    const currentUserProfile = await PublicKeyService.getUserProfile(ctx, userAlias);

    if (currentUserProfile === undefined) {
      throw new UserProfileNotFoundError(userAlias);
    }

    if (currentUserProfile.signers === undefined) {
      throw new ValidationFailedError("Quorum can only be updated for multisig users");
    }

    const allSigners = currentUserProfile.signers ?? [];

    // Check if new quorum exceeds number of signers
    if (newQuorum > allSigners.length) {
      throw new ValidationFailedError(`Quorum cannot exceed number of signers (${allSigners.length})`);
    }

    await PublicKeyService.putUserProfile(
      ctx,
      userAlias,
      currentUserProfile.roles,
      currentUserProfile,
      allSigners,
      newQuorum
    );
  }

  /**
   * Verifies if the data is properly signed. Throws exception instead.
   */
  public static async ensurePublicKeySignatureIsValid(
    ctx: GalaChainContext,
    userAlias: UserAlias,
    dto: ChainCallDTO
  ): Promise<PublicKey> {
    const pk = await PublicKeyService.getPublicKey(ctx, userAlias);

    if (pk === undefined) {
      throw new PkMissingError(userAlias);
    }

    const isSignatureValid = dto.isSignatureValid(pk.publicKey ?? "");

    if (!isSignatureValid) {
      throw new PkInvalidSignatureError(userAlias);
    }

    return pk;
  }
}

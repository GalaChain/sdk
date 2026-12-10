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
  NftCollectionAuthorization,
  NftCollectionNameReservation,
  UserAlias,
  UserRef
} from "@gala-chain/api";

import { PublicKeyService, resolveUserAlias } from "../services";
import { GalaChainContext } from "../types";
import { getObjectByKey, getObjectsByPartialCompositeKey, objectExists, putChainObject } from "../utils";
import {
  CannotRevokeLastCollectionUserError,
  CollectionNameAlreadyClaimedError,
  TooManyCollectionUsersError,
  UserNotAuthorizedForCollectionError
} from "./NftCollectionError";

// Upper bound on how many authorized users a single collection can hold, so the record
// stays small enough to read, update and revoke from within transaction limits.
export const MAX_AUTHORIZED_USERS_PER_COLLECTION = 1000;

// Upper bound on how many existing authorizations the legacy case-variant scan will read
// before failing closed, so a first-time claim stays within transaction limits instead of
// walking an unbounded range.
export const MAX_SCANNED_COLLECTION_AUTHORIZATIONS = 10000;

export async function grantNftCollectionAuthorization(
  ctx: GalaChainContext,
  collection: string,
  authorizedUser: UserRef
): Promise<NftCollectionAuthorization> {
  // Resolve the reference to its canonical alias so membership is stored in the same
  // form the user authenticates with, keeping grants and later revocations consistent.
  const resolvedUser = await resolveUserAlias(ctx, authorizedUser);

  const authorizationKey = NftCollectionAuthorization.getCompositeKeyFromParts(
    NftCollectionAuthorization.INDEX_KEY,
    [collection]
  );

  let authorization: NftCollectionAuthorization;

  const exists = await objectExists(ctx, authorizationKey);
  if (exists) {
    authorization = await getObjectByKey(ctx, NftCollectionAuthorization, authorizationKey);

    // only authorized users can grant authorization to other users
    if (!authorization.authorizedUsers.includes(ctx.callingUser)) {
      throw new UserNotAuthorizedForCollectionError(ctx.callingUser, collection);
    }

    // Keep the normalized-name reservation consistent. Authorizations created before the
    // reservation index existed have no companion reservation, so backfill it on update.
    await reconcileNftCollectionNameReservation(ctx, collection);

    // Add user if not already in the list
    if (!authorization.authorizedUsers.includes(resolvedUser)) {
      if (authorization.authorizedUsers.length >= MAX_AUTHORIZED_USERS_PER_COLLECTION) {
        throw new TooManyCollectionUsersError(collection, MAX_AUTHORIZED_USERS_PER_COLLECTION);
      }
      authorization.authorizedUsers.push(resolvedUser);
      authorization.authorizedUsers.sort(); // Keep sorted for consistency
    }
  } else {
    // A first-time claim: the reservation index blocks case variants of names claimed after
    // reservations existed, but not case variants of legacy authorizations created before the
    // index, which have no companion reservation. Scan the exact-name-keyed authorizations and
    // reject the claim if one shares this name's lower-cased form but a different exact name.
    await assertNoLegacyCollectionNameConflict(ctx, collection);

    await reconcileNftCollectionNameReservation(ctx, collection);

    // Create new authorization object
    authorization = new NftCollectionAuthorization();
    authorization.collection = collection;
    authorization.authorizedUsers = [resolvedUser];
  }

  await putChainObject(ctx, authorization);
  return authorization;
}

// Ensure a normalized-name reservation exists for the collection, creating it when absent so
// legacy authorizations get backfilled. A collection name is claimed across every letter case,
// so a name that differs from an existing claim only by case cannot be claimed by anyone else.
async function reconcileNftCollectionNameReservation(
  ctx: GalaChainContext,
  collection: string
): Promise<void> {
  const reservation = await fetchNftCollectionNameReservation(ctx, collection);

  if (reservation !== undefined && reservation.collection !== collection) {
    throw new CollectionNameAlreadyClaimedError(collection, reservation.collection);
  }

  if (reservation === undefined) {
    const newReservation = new NftCollectionNameReservation();
    newReservation.normalizedName = NftCollectionNameReservation.normalize(collection);
    newReservation.collection = collection;
    await putChainObject(ctx, newReservation);
  }
}

// Reject a first-time claim whose lower-cased name collides with an existing authorization that
// has a different exact name. Authorizations are keyed by exact name, so this needs a range read
// over every authorization record. It exists to cover claims created before the reservation index,
// which carry no companion reservation the normalized lookup could find. The read is bounded: if
// there are more authorizations than the limit, getObjectsByPartialCompositeKey throws rather than
// walking an unbounded range, so the claim fails closed.
async function assertNoLegacyCollectionNameConflict(
  ctx: GalaChainContext,
  collection: string
): Promise<void> {
  const normalizedName = NftCollectionNameReservation.normalize(collection);

  const authorizations = await getObjectsByPartialCompositeKey(
    ctx,
    NftCollectionAuthorization.INDEX_KEY,
    [],
    NftCollectionAuthorization,
    MAX_SCANNED_COLLECTION_AUTHORIZATIONS
  );

  for (const authorization of authorizations) {
    if (
      authorization.collection !== collection &&
      NftCollectionNameReservation.normalize(authorization.collection) === normalizedName
    ) {
      throw new CollectionNameAlreadyClaimedError(collection, authorization.collection);
    }
  }
}

async function fetchNftCollectionNameReservation(
  ctx: GalaChainContext,
  collection: string
): Promise<NftCollectionNameReservation | undefined> {
  const reservationKey = NftCollectionNameReservation.getCompositeKeyFromParts(
    NftCollectionNameReservation.INDEX_KEY,
    [NftCollectionNameReservation.normalize(collection)]
  );

  const exists = await objectExists(ctx, reservationKey);

  return exists ? await getObjectByKey(ctx, NftCollectionNameReservation, reservationKey) : undefined;
}

export async function revokeNftCollectionAuthorization(
  ctx: GalaChainContext,
  collection: string,
  authorizedUser: UserRef
): Promise<NftCollectionAuthorization> {
  // Resolve the reference to its canonical alias so the removal matches the stored form,
  // keeping it consistent with how the user was granted.
  const resolvedUser = await resolveUserAlias(ctx, authorizedUser);

  const authorizationKey = NftCollectionAuthorization.getCompositeKeyFromParts(
    NftCollectionAuthorization.INDEX_KEY,
    [collection]
  );

  const authorization = await getObjectByKey(ctx, NftCollectionAuthorization, authorizationKey);

  // only authorized users can revoke authorization
  if (!authorization.authorizedUsers.includes(ctx.callingUser)) {
    throw new UserNotAuthorizedForCollectionError(ctx.callingUser, collection);
  }

  const index = authorization.authorizedUsers.indexOf(resolvedUser);
  if (index === -1) {
    // User not in list, return authorization as-is (idempotent)
    // Don't write if nothing changed
    return authorization;
  }

  if (authorization.authorizedUsers.length === 1) {
    throw new CannotRevokeLastCollectionUserError(collection);
  }

  // Removing yourself must leave at least one member that can still act on the collection,
  // so membership stays recoverable. A stored alias may be one that cannot authenticate (for
  // example a retired address), which would strand the collection even though the list is
  // not empty. Require a remaining member that some supported authentication mode accepts.
  if (resolvedUser === ctx.callingUser) {
    const remaining = authorization.authorizedUsers.filter((user) => user !== resolvedUser);
    if (!(await anyMemberCanAuthenticate(ctx, remaining))) {
      throw new CannotRevokeLastCollectionUserError(collection);
    }
  }

  authorization.authorizedUsers.splice(index, 1);
  await putChainObject(ctx, authorization);
  return authorization;
}

async function anyMemberCanAuthenticate(ctx: GalaChainContext, users: UserAlias[]): Promise<boolean> {
  for (const user of users) {
    if (await canAuthenticateAs(ctx, user)) {
      return true;
    }
  }

  return false;
}

async function canAuthenticateAs(ctx: GalaChainContext, user: UserAlias): Promise<boolean> {
  // A key registered under the alias, including a stable eth| alias after rotation.
  if ((await PublicKeyService.getPublicKey(ctx, user)) !== undefined) {
    return true;
  }

  // A self-custody eth| account signs with the key of its address, unless that address was
  // retired by a rotation or now belongs to a differently named account.
  if (user.startsWith("eth|")) {
    const profile = await PublicKeyService.getUserProfile(ctx, user.slice("eth|".length));
    return profile === undefined || profile.alias === user;
  }

  // A multisig account whose roster can still reach its quorum.
  const profile = await PublicKeyService.getUserProfile(ctx, user);
  return profile?.signers !== undefined && profile.signers.length >= profile.signatureQuorum;
}

export async function fetchNftCollectionAuthorization(
  ctx: GalaChainContext,
  collection: string
): Promise<NftCollectionAuthorization> {
  const authorizationKey = NftCollectionAuthorization.getCompositeKeyFromParts(
    NftCollectionAuthorization.INDEX_KEY,
    [collection]
  );

  return await getObjectByKey(ctx, NftCollectionAuthorization, authorizationKey);
}

export async function isUserAuthorizedForCollection(
  ctx: GalaChainContext,
  collection: string,
  user: UserAlias
): Promise<boolean> {
  try {
    const authorization = await fetchNftCollectionAuthorization(ctx, collection);
    return authorization.authorizedUsers.includes(user);
  } catch (e) {
    // If authorization doesn't exist, user is not authorized
    return false;
  }
}

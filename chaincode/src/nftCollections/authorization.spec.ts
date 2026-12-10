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
  UP_INDEX_KEY,
  UserAlias,
  UserProfile,
  UserRef,
  signatures
} from "@gala-chain/api";
import { fixture, users, writesMap } from "@gala-chain/test";
import { plainToInstance } from "class-transformer";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { GalaChainContext } from "../types";
import {
  CannotRevokeLastCollectionUserError,
  CollectionNameAlreadyClaimedError,
  TooManyCollectionUsersError,
  UserNotAuthorizedForCollectionError
} from "./NftCollectionError";
import {
  MAX_AUTHORIZED_USERS_PER_COLLECTION,
  grantNftCollectionAuthorization,
  revokeNftCollectionAuthorization
} from "./authorization";

const collection = "TestCollection";

function existingAuthorization(authorizedUsers: string[], name = collection): NftCollectionAuthorization {
  return plainToInstance(NftCollectionAuthorization, { collection: name, authorizedUsers });
}

function existingReservation(name: string): NftCollectionNameReservation {
  return plainToInstance(NftCollectionNameReservation, {
    normalizedName: NftCollectionNameReservation.normalize(name),
    collection: name
  });
}

describe("grantNftCollectionAuthorization", () => {
  it("should create a new authorization when none exists", async () => {
    // Given
    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(
      GalaChainTokenContract
    ).callingUser(users.testUser1);

    const expectedAuthorization = existingAuthorization([users.testUser2.identityKey]);
    const expectedReservation = existingReservation(collection);

    // When
    const result = await grantNftCollectionAuthorization(ctx, collection, users.testUser2.identityKey).then(
      (res) => ctx.stub.flushWrites().then(() => res)
    );

    // Then
    expect(result).toEqual(expectedAuthorization);
    expect(getWrites()).toEqual(writesMap(expectedAuthorization, expectedReservation));
  });

  it("should add a user when the calling user is already authorized", async () => {
    // Given
    const saved = existingAuthorization([users.testUser1.identityKey]);

    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(saved, existingReservation(collection));

    const expectedAuthorization = existingAuthorization(
      [users.testUser1.identityKey, users.testUser2.identityKey].sort()
    );

    // When
    const result = await grantNftCollectionAuthorization(ctx, collection, users.testUser2.identityKey).then(
      (res) => ctx.stub.flushWrites().then(() => res)
    );

    // Then
    expect(result.authorizedUsers).toEqual(expectedAuthorization.authorizedUsers);
    expect(getWrites()).toEqual(writesMap(expectedAuthorization));
  });

  it("should throw when the calling user is not authorized for the existing collection", async () => {
    // Given
    const saved = existingAuthorization([users.testUser1.identityKey]);

    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser2)
      .savedState(saved);

    // When
    const result = await grantNftCollectionAuthorization(ctx, collection, users.admin.identityKey)
      .then(() => ctx.stub.flushWrites())
      .catch((e) => e);

    // Then
    expect(result).toEqual(new UserNotAuthorizedForCollectionError(users.testUser2.identityKey, collection));
    expect(getWrites()).toEqual({});
  });

  it("should resolve a user reference to the registered alias before storing it", async () => {
    // Given: testUser2 is registered, so its eth-address reference resolves to its client alias
    const saved = existingAuthorization([users.testUser1.identityKey]);

    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .registeredUsers(users.testUser2)
      .savedState(saved, existingReservation(collection));

    const expectedAuthorization = existingAuthorization(
      [users.testUser1.identityKey, users.testUser2.identityKey].sort()
    );

    // When: a direct caller grants the eth-address form of the same user
    const result = await grantNftCollectionAuthorization(
      ctx,
      collection,
      `eth|${users.testUser2.ethAddress}` as UserRef
    ).then((res) => ctx.stub.flushWrites().then(() => res));

    // Then: the canonical alias is stored, not the unresolved reference
    expect(result.authorizedUsers).toEqual(expectedAuthorization.authorizedUsers);
    expect(getWrites()).toEqual(writesMap(expectedAuthorization));
  });

  it("should not duplicate a user already in the list (idempotent) for an authorized caller", async () => {
    // Given
    const saved = existingAuthorization([users.testUser1.identityKey, users.testUser2.identityKey].sort());

    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(saved, existingReservation(collection));

    // When
    const result = await grantNftCollectionAuthorization(ctx, collection, users.testUser2.identityKey).then(
      (res) => ctx.stub.flushWrites().then(() => res)
    );

    // Then
    expect(result.authorizedUsers).toEqual(saved.authorizedUsers);
    expect(getWrites()).toEqual(writesMap(saved));
  });
});

describe("grantNftCollectionAuthorization membership cap", () => {
  // A full member list: the calling user plus filler aliases, up to the cap.
  function fullMemberList(): string[] {
    const fillers = Array.from(
      { length: MAX_AUTHORIZED_USERS_PER_COLLECTION - 1 },
      (_unused, i) => `client|filler${i}`
    );
    return [users.testUser1.identityKey, ...fillers].sort();
  }

  it("should reject adding a new user once the membership limit is reached", async () => {
    // Given
    const saved = existingAuthorization(fullMemberList());

    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(saved, existingReservation(collection));

    // When
    const result = await grantNftCollectionAuthorization(ctx, collection, users.testUser2.identityKey)
      .then(() => ctx.stub.flushWrites())
      .catch((e) => e);

    // Then
    expect(result).toEqual(new TooManyCollectionUsersError(collection, MAX_AUTHORIZED_USERS_PER_COLLECTION));
    expect(getWrites()).toEqual({});
  });

  it("should still allow an idempotent re-grant of an existing user at the limit", async () => {
    // Given
    const members = fullMemberList();
    const saved = existingAuthorization(members);

    const { ctx } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(saved, existingReservation(collection));

    // When
    const result = await grantNftCollectionAuthorization(ctx, collection, users.testUser1.identityKey).then(
      (res) => ctx.stub.flushWrites().then(() => res)
    );

    // Then
    expect(result.authorizedUsers).toEqual(members);
  });
});

describe("grantNftCollectionAuthorization case-variant squatting", () => {
  const claimed = "Mirandus";

  // A claimed name is reserved across every letter case, so no one can claim a variant of it.
  it.each([
    ["lower case", "mirandus"],
    ["upper case", "MIRANDUS"],
    ["mixed case", "MiRaNdUs"]
  ])("should reject claiming the %s variant of an already-claimed collection", async (_label, variant) => {
    // Given: testUser1 owns "Mirandus"; testUser2 is a stranger to it
    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser2)
      .savedState(
        existingAuthorization([users.testUser1.identityKey], claimed),
        existingReservation(claimed)
      );

    // When
    const result = await grantNftCollectionAuthorization(ctx, variant, users.testUser2.identityKey)
      .then(() => ctx.stub.flushWrites())
      .catch((e) => e);

    // Then
    expect(result).toEqual(new CollectionNameAlreadyClaimedError(variant, claimed));
    expect(getWrites()).toEqual({});
  });

  it("should still allow the exact claimed casing to be granted by an authorized user", async () => {
    // Given
    const saved = existingAuthorization([users.testUser1.identityKey], claimed);

    const { ctx } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(saved, existingReservation(claimed));

    // When
    const result = await grantNftCollectionAuthorization(ctx, claimed, users.testUser2.identityKey).then(
      (res) => ctx.stub.flushWrites().then(() => res)
    );

    // Then
    expect(result.collection).toEqual(claimed);
    expect(result.authorizedUsers).toEqual([users.testUser1.identityKey, users.testUser2.identityKey].sort());
  });

  it("should allow an unrelated collection name to be claimed freely", async () => {
    // Given
    const { ctx } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser2)
      .savedState(
        existingAuthorization([users.testUser1.identityKey], claimed),
        existingReservation(claimed)
      );

    // When
    const result = await grantNftCollectionAuthorization(ctx, "Legacy", users.testUser2.identityKey).then(
      (res) => ctx.stub.flushWrites().then(() => res)
    );

    // Then
    expect(result.collection).toEqual("Legacy");
    expect(result.authorizedUsers).toEqual([users.testUser2.identityKey]);
  });

  it("should backfill the reservation when a member updates an authorization without one", async () => {
    // Given: an authorization exists without a companion reservation (pre-index state)
    const legacy = existingAuthorization([users.testUser1.identityKey], claimed);

    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(legacy);

    const expectedAuthorization = existingAuthorization(
      [users.testUser1.identityKey, users.testUser2.identityKey].sort(),
      claimed
    );
    const expectedReservation = existingReservation(claimed);

    // When
    await grantNftCollectionAuthorization(ctx, claimed, users.testUser2.identityKey).then(() =>
      ctx.stub.flushWrites()
    );

    // Then
    expect(getWrites()).toEqual(writesMap(expectedAuthorization, expectedReservation));
  });

  it("should reject a case variant after an authorization is reconciled on update", async () => {
    // Given: an authorization without a companion reservation
    const legacy = existingAuthorization([users.testUser1.identityKey], claimed);

    const { ctx } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(legacy);

    // When: the owner updates it (backfilling the reservation), then a stranger attempts a variant
    await grantNftCollectionAuthorization(ctx, claimed, users.testUser2.identityKey);
    await ctx.stub.flushWrites();

    ctx.resetCallingUser();
    ctx.callingUserData = {
      alias: users.testUser3.identityKey,
      ethAddress: users.testUser3.ethAddress,
      roles: users.testUser3.roles,
      signedBy: [],
      signatureQuorum: 0,
      allowedSigners: [],
      isMultisig: false
    };

    const result = await grantNftCollectionAuthorization(ctx, "mirandus", users.testUser3.identityKey).catch(
      (e) => e
    );

    // Then
    expect(result).toEqual(new CollectionNameAlreadyClaimedError("mirandus", claimed));
  });

  it("should block a first-time variant of a legacy claim that has no reservation", async () => {
    // Given: a legacy authorization "Foo" exists with no companion reservation (pre-index state)
    const legacy = existingAuthorization([users.testUser1.identityKey], "Foo");

    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser2)
      .savedState(legacy);

    // When: a stranger attempts to claim the upper-case variant for the first time
    const result = await grantNftCollectionAuthorization(ctx, "FOO", users.testUser2.identityKey)
      .then(() => ctx.stub.flushWrites())
      .catch((e) => e);

    // Then
    expect(result).toEqual(new CollectionNameAlreadyClaimedError("FOO", "Foo"));
    expect(getWrites()).toEqual({});
  });

  it("should allow an unrelated first-time claim alongside a legacy authorization without a reservation", async () => {
    // Given: a legacy authorization "Foo" exists with no companion reservation (pre-index state)
    const legacy = existingAuthorization([users.testUser1.identityKey], "Foo");

    const { ctx } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser2)
      .savedState(legacy);

    // When
    const result = await grantNftCollectionAuthorization(ctx, "Bar", users.testUser2.identityKey).then(
      (res) => ctx.stub.flushWrites().then(() => res)
    );

    // Then
    expect(result.collection).toEqual("Bar");
    expect(result.authorizedUsers).toEqual([users.testUser2.identityKey]);
  });

  it("should reserve the name on first claim so a later variant is blocked", async () => {
    // Given: nothing claimed yet
    const { ctx } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState();

    // When: testUser1 claims "Mirandus", then testUser2 attempts "mirandus" against that same state
    await grantNftCollectionAuthorization(ctx, claimed, users.testUser1.identityKey);
    await ctx.stub.flushWrites();

    ctx.resetCallingUser();
    ctx.callingUserData = {
      alias: users.testUser2.identityKey,
      ethAddress: users.testUser2.ethAddress,
      roles: users.testUser2.roles,
      signedBy: [],
      signatureQuorum: 0,
      allowedSigners: [],
      isMultisig: false
    };

    const result = await grantNftCollectionAuthorization(ctx, "mirandus", users.testUser2.identityKey).catch(
      (e) => e
    );

    // Then
    expect(result).toEqual(new CollectionNameAlreadyClaimedError("mirandus", claimed));
  });
});

describe("revokeNftCollectionAuthorization", () => {
  it("should reject removal of the only authorized user and still allow a later grant", async () => {
    // Given
    const saved = existingAuthorization([users.testUser1.identityKey]);

    const { ctx } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(saved);

    // When
    const revoked = await revokeNftCollectionAuthorization(
      ctx,
      collection,
      users.testUser1.identityKey
    ).catch((e) => e);

    const granted = await grantNftCollectionAuthorization(ctx, collection, users.testUser2.identityKey).then(
      (res) => ctx.stub.flushWrites().then(() => res)
    );

    // Then
    expect(revoked).toEqual(new CannotRevokeLastCollectionUserError(collection));
    expect(granted.authorizedUsers).toEqual(
      [users.testUser1.identityKey, users.testUser2.identityKey].sort()
    );
  });

  it("should remove one user when another authorized user remains", async () => {
    // Given
    const saved = existingAuthorization([users.testUser1.identityKey, users.testUser2.identityKey].sort());

    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(saved);

    const expected = existingAuthorization([users.testUser1.identityKey]);

    // When
    const result = await revokeNftCollectionAuthorization(ctx, collection, users.testUser2.identityKey).then(
      (res) => ctx.stub.flushWrites().then(() => res)
    );

    // Then
    expect(result.authorizedUsers).toEqual(expected.authorizedUsers);
    expect(getWrites()).toEqual(writesMap(expected));
  });

  it("should resolve a user reference to the registered alias before removing it", async () => {
    // Given: testUser2 is a stored member and is registered, so its eth-address reference resolves
    const saved = existingAuthorization([users.testUser1.identityKey, users.testUser2.identityKey].sort());

    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .registeredUsers(users.testUser2)
      .savedState(saved);

    const expected = existingAuthorization([users.testUser1.identityKey]);

    // When: a direct caller revokes the eth-address form of the stored member
    const result = await revokeNftCollectionAuthorization(
      ctx,
      collection,
      `eth|${users.testUser2.ethAddress}` as UserRef
    ).then((res) => ctx.stub.flushWrites().then(() => res));

    // Then: the resolved member is removed
    expect(result.authorizedUsers).toEqual(expected.authorizedUsers);
    expect(getWrites()).toEqual(writesMap(expected));
  });

  it("should reject self-removal when no remaining member can authenticate", async () => {
    // Given
    const unusable = "client|never-registered";
    const saved = existingAuthorization([users.testUser1.identityKey, unusable].sort());

    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(saved);

    // When
    const result = await revokeNftCollectionAuthorization(ctx, collection, users.testUser1.identityKey)
      .then(() => ctx.stub.flushWrites())
      .catch((e) => e);

    // Then
    expect(result).toEqual(new CannotRevokeLastCollectionUserError(collection));
    expect(getWrites()).toEqual({});
  });

  it("should allow self-removal when a remaining member can authenticate", async () => {
    // Given
    const saved = existingAuthorization([users.testUser1.identityKey, users.testUser2.identityKey].sort());

    const { ctx, getWrites } = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .registeredUsers(users.testUser2)
      .savedState(saved);

    const expected = existingAuthorization([users.testUser2.identityKey]);

    // When
    const result = await revokeNftCollectionAuthorization(ctx, collection, users.testUser1.identityKey).then(
      (res) => ctx.stub.flushWrites().then(() => res)
    );

    // Then
    expect(result.authorizedUsers).toEqual(expected.authorizedUsers);
    expect(getWrites()).toEqual(writesMap(expected));
  });

  it.each([
    ["an unregistered self-custody eth| account", false],
    ["a multisig account", true]
  ])("should allow self-removal when the remaining member is %s", async (_kind, multisig) => {
    // Given
    const successor = multisig
      ? ("client|collection-multisig" as UserAlias)
      : (`eth|${signatures.getEthAddress(signatures.genKeyPair().publicKey)}` as UserAlias);
    const saved = existingAuthorization([users.testUser1.identityKey, successor].sort());
    const multisigProfile = plainToInstance(UserProfile, {
      alias: successor,
      roles: [...UserProfile.DEFAULT_ROLES],
      signers: [users.testUser2.identityKey, users.testUser3.identityKey],
      signatureQuorum: 2
    });

    const f = fixture<GalaChainContext, GalaChainTokenContract>(GalaChainTokenContract)
      .callingUser(users.testUser1)
      .savedState(saved);
    if (multisig) {
      await f.ctx.stub.putState(
        f.ctx.stub.createCompositeKey(UP_INDEX_KEY, [successor]),
        Buffer.from(multisigProfile.serialize())
      );
      await f.ctx.stub.flushWrites();
    }

    // When
    const result = await revokeNftCollectionAuthorization(f.ctx, collection, users.testUser1.identityKey);

    // Then
    expect(result.authorizedUsers).toEqual([successor]);
  });
});

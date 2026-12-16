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
import { X509Certificate, createHash, createHmac, randomBytes } from "crypto";
import FabricCAServices from "fabric-ca-client";
import { Wallet, Wallets } from "fabric-network";
import { Identity } from "fabric-network/lib/impl/wallet/identity";
import fs from "fs";

/**
 * How a CA client treats the admin credentials it is given when identities are already cached.
 *
 * - `"reuse"` (the default): the CA/wallet scope is the connection profile alone. A client built
 *   with a different admin secret for the same profile shares the wallet and its cached
 *   identities, so constructing it does not check that secret against the CA.
 * - `"fresh"`: the scope also covers the admin credentials. A client with a different admin id or
 *   secret gets its own wallet and must enroll the admin against the CA before it is ready, so a
 *   wrong secret fails instead of reusing identities provisioned with another one. Clients built
 *   with the same credentials still share their scope.
 */
export type CredentialCheck = "reuse" | "fresh";

export interface CAClientOptions {
  credentialCheck?: CredentialCheck;
}

/**
 * Enrolls and registers Fabric identities against a CA, caching the results in a wallet
 * keyed by CA/wallet scope and user id. Within that scope, identities are reused by user id:
 * once an identity for a user id exists in the wallet, later calls return it as-is and do not
 * contact the CA, so any enrollment secret passed afterward for that same user id is not
 * checked. By default the scope is the connection profile alone, so clients built with different
 * admin credentials for the same profile share it; pass `credentialCheck: "fresh"` to make the
 * admin credentials part of the scope (see `CredentialCheck`). A wallet is retained in that process-global cache for the life of
 * the process unless a caller explicitly removes an identity with `invalidateIdentity` (to
 * force a refresh of one user) or the whole scope with `retireWallet` (once a connection
 * profile is no longer in use).
 */
export class CAClient {
  public readonly orgMsp: string;
  public readonly caHostName: string;
  public readonly asLocalhost: boolean;
  public readonly wallet: Promise<Wallet>;
  public readonly adminId: string;
  public readonly credentialCheck: CredentialCheck;
  private readonly adminSecret: string;
  private readonly caClient: FabricCAServices;
  private readonly provisioningScope: string;

  constructor(
    orgMsp: string,
    adminId: string,
    adminSecret: string,
    connectionProfile: Record<string, unknown>,
    options: CAClientOptions = {}
  ) {
    const credentialCheck = options.credentialCheck ?? "reuse";
    if (credentialCheck !== "reuse" && credentialCheck !== "fresh") {
      throw new Error(`Unsupported credentialCheck "${String(credentialCheck)}"; use "reuse" or "fresh"`);
    }
    this.orgMsp = orgMsp;
    this.credentialCheck = credentialCheck;
    this.caHostName = getCAHostName(connectionProfile, orgMsp);
    const profileScope = walletCacheKey(orgMsp, connectionProfile);
    this.provisioningScope =
      credentialCheck === "fresh"
        ? JSON.stringify([profileScope, credentialDigest(adminId, adminSecret)])
        : profileScope;
    this.caClient = buildCAClient(connectionProfile, this.caHostName);
    this.wallet = getGlobalWallet(this.provisioningScope);
    this.adminId = adminId;
    this.adminSecret = adminSecret;
  }

  /**
   * The admin identity for this CA/wallet scope. Every client in the scope shares one admin
   * enrollment, versioned by the admin's identity generation: once any client invalidates the admin
   * identity, every client in the scope starts a new enrollment instead of reusing the old one.
   */
  public get enrolledAdmin(): Promise<Identity> {
    const key = onboardingKey(this.provisioningScope, this.adminId);
    const generation = identityGenerations.get(key) ?? 0;
    const current = adminEnrollments.get(key);
    if (current !== undefined && current.generation === generation) {
      return current.promise;
    }

    const pending: Promise<Identity> = this.wallet
      .then((wallet) =>
        enrollUser(this.caClient, wallet, this.orgMsp, this.adminId, this.adminSecret, this.provisioningScope)
      )
      .then((identity) => {
        if (identity === undefined) {
          throw new Error(`Failed to enroll admin user (${this.adminId})`);
        }
        return identity;
      })
      .catch((error: unknown) => {
        if (adminEnrollments.get(key)?.promise === pending) {
          adminEnrollments.delete(key);
        }
        throw error;
      });

    adminEnrollments.set(key, { generation, promise: pending });
    return pending;
  }

  /**
   * Resolves once the admin identity is enrolled and still present in the shared wallet. A finished
   * admin enrollment is checked against the wallet before reporting ready, so a client does not
   * report ready after another client in the same scope removed the admin identity.
   */
  public async isReady(): Promise<boolean> {
    const key = onboardingKey(this.provisioningScope, this.adminId);
    for (let attempt = 0; attempt < 2; attempt++) {
      const pending = this.enrolledAdmin;
      await pending;
      const wallet = await this.wallet;
      if ((await wallet.get(this.adminId)) !== undefined) {
        return true;
      }
      // The admin identity left the wallet after this enrollment finished: drop that readiness so
      // the next attempt enrolls again.
      if (adminEnrollments.get(key)?.promise === pending) {
        adminEnrollments.delete(key);
      }
    }
    throw new Error(`The admin identity (${this.adminId}) is not available in the wallet`);
  }

  /**
   * Returns the identity for `userId` in this CA/wallet scope, registering and enrolling it
   * first if none exists yet. If an identity for `userId` is already in the wallet and its
   * certificate has not expired, it is returned directly; this call does not re-enroll or
   * re-validate it against the CA. An identity whose certificate has expired (and an expired
   * admin identity) is dropped and refreshed first.
   */
  async getIdentityOrRegisterUser(userId: string): Promise<Identity> {
    const key = onboardingKey(this.provisioningScope, userId);
    const current = userProvisioning.get(key);
    if (current) {
      return current;
    }

    const generation = identityGenerations.get(key) ?? 0;
    const pending = this.provisionUser(userId)
      .then((identity) => this.rejectIfInvalidatedSince(key, generation, userId, identity))
      .finally(() => {
        if (userProvisioning.get(key) === pending) {
          userProvisioning.delete(key);
        }
      });
    userProvisioning.set(key, pending);
    return pending;
  }

  // An identity provisioned while invalidateIdentity ran is obsolete: drop what that
  // provisioning stored instead of handing it out or leaving it in the wallet.
  private async rejectIfInvalidatedSince(
    key: string,
    generation: number,
    userId: string,
    identity: Identity
  ): Promise<Identity> {
    if ((identityGenerations.get(key) ?? 0) === generation) {
      return identity;
    }
    const wallet = await this.wallet;
    const stored = await wallet.get(userId);
    if (stored !== undefined && sameCertificate(stored, identity)) {
      await wallet.remove(userId);
    }
    throw new IdentityInvalidatedError(userId);
  }

  /**
   * Removes the cached identity for `userId` in this CA/wallet scope and remembers its current
   * credentials so a later call to `getIdentityOrRegisterUser` refreshes `userId` with the CA
   * instead of registering an id the CA already knows. The refresh re-enrolls with the remembered
   * certificate and key while they are still usable, and otherwise has the admin reset the id's
   * secret through the CA and enrolls once with that secret. For the admin id, enrollment uses the
   * configured admin secret, so no credentials are remembered. Identities for other user ids and
   * other CA/wallet scopes are unaffected.
   */
  public async invalidateIdentity(userId: string): Promise<void> {
    const key = onboardingKey(this.provisioningScope, userId);
    identityGenerations.set(key, (identityGenerations.get(key) ?? 0) + 1);
    // Later callers start a fresh provisioning instead of joining one that began before this.
    userProvisioning.delete(key);
    await this.removeIdentity(userId);
  }

  private async removeIdentity(userId: string): Promise<void> {
    const wallet = await this.wallet;
    const existing = await wallet.get(userId);
    await wallet.remove(userId);
    if (userId === this.adminId) {
      // Drop the scope-wide admin readiness, so no client in this scope reports ready on it.
      adminEnrollments.delete(onboardingKey(this.provisioningScope, userId));
      return;
    }
    if (existing !== undefined) {
      // Keep the removed credentials so the next provisioning re-enrolls the existing id rather
      // than registering it a second time, which a CA rejecting duplicate ids would reject.
      refreshCredentials.set(onboardingKey(this.provisioningScope, userId), existing);
    }
  }

  /**
   * Removes this CA's wallet from the process-global cache, along with any registration secrets
   * still held for pending registrations in it and any credentials remembered for a pending
   * refresh, so a connection profile that has been superseded by a new CA configuration does not
   * keep its identities and private keys reachable for the rest of the process lifetime. Only call
   * this once no other code still
   * needs identities from this CA/wallet scope: a `Wallet` already obtained through `wallet`
   * keeps working for whoever is holding it, but a new `CAClient` built from the same
   * connection profile starts a fresh, empty wallet instead of reusing this one.
   */
  public retireWallet(): void {
    globalWallets.delete(this.provisioningScope);
    for (const key of [...registrationSecrets.keys()]) {
      if (scopeOfOnboardingKey(key) === this.provisioningScope) {
        registrationSecrets.delete(key);
      }
    }
    for (const key of [...refreshCredentials.keys()]) {
      if (scopeOfOnboardingKey(key) === this.provisioningScope) {
        refreshCredentials.delete(key);
      }
    }
    for (const key of [...adminEnrollments.keys()]) {
      if (scopeOfOnboardingKey(key) === this.provisioningScope) {
        adminEnrollments.delete(key);
      }
    }
  }

  private async provisionUser(userId: string): Promise<Identity> {
    await this.invalidateIfExpired(this.adminId);
    await this.isReady();

    const wallet = await this.wallet;
    await this.invalidateIfExpired(userId);
    const identity = await wallet.get(userId);
    if (identity !== undefined) {
      return identity;
    }

    const key = onboardingKey(this.provisioningScope, userId);
    const refreshing = refreshCredentials.get(key);
    if (refreshing !== undefined) {
      // The id was invalidated for a refresh, so re-enroll the existing id instead of registering
      // it again. Only drop the remembered credentials once the refresh succeeds, so a failed
      // attempt retries the refresh rather than falling through to registration.
      const refreshed = await this.refreshUser(wallet, userId, refreshing);
      if (refreshCredentials.get(key) === refreshing) {
        refreshCredentials.delete(key);
      }
      return refreshed;
    }

    let userSecret = registrationSecrets.get(key);
    if (userSecret === undefined) {
      const registered = await this.registerWithRetainedSecret(wallet, userId, key);
      if (typeof registered !== "string") {
        return registered;
      }
      userSecret = registered;
    }

    try {
      return await this.enrollRegistered(wallet, userId, key, userSecret);
    } catch (error) {
      if (error instanceof IdentityInvalidatedError) {
        throw error;
      }
      // Enrollment with the retained secret failed. That secret may belong to a registration whose
      // response was lost and that never took effect, or to one the CA has since changed. Ask the CA
      // which it is instead of retrying the same secret forever.
      const state = await this.lookupIdentity(wallet, userId);
      if (state === "client") {
        // The id exists as a client this admin may manage: give it a fresh secret and enroll once.
        this.releaseSecret(key, userSecret);
        return this.resetSecretAndEnroll(wallet, userId);
      }
      if (state === "absent") {
        // The registration never took effect: register again with a new secret.
        this.releaseSecret(key, userSecret);
        const registered = await this.registerWithRetainedSecret(wallet, userId, key);
        if (typeof registered !== "string") {
          return registered;
        }
        return this.enrollRegistered(wallet, userId, key, registered);
      }
      // The CA could not be asked, or the id is not one this client registers: keep the secret so a
      // later attempt can reconcile again, and report the enrollment failure.
      throw error;
    }
  }

  // Registers `userId` with a secret chosen and retained before the request. Returns that secret for
  // enrollment, or the enrolled identity when the CA already had the id and it was recovered.
  private async registerWithRetainedSecret(
    wallet: Wallet,
    userId: string,
    key: string
  ): Promise<string | Identity> {
    // Choose the secret here, and retain it before registering, instead of letting the CA
    // generate one and returning it in the response. Holding it before the request means a
    // registration whose response is lost can still be enrolled with a known secret rather
    // than registering the same id twice (which a CA rejecting duplicate ids would reject).
    const userSecret = randomBytes(32).toString("base64");
    registrationSecrets.set(key, userSecret);
    try {
      // The CA uses the registrar's affiliation when this request does not set one.
      await registerUser(this.caClient, this.adminId, wallet, userId, userSecret);
      return userSecret;
    } catch (error) {
      // Drop the retained secret when the registration definitely did not take effect (the CA
      // rejected it or was never reached), so a retry registers again instead of skipping
      // registration and trying to enroll an id the CA never registered. Keep it only when the
      // outcome is unknown (a timeout or a connection dropped after the request was sent),
      // where the id may already be registered with this secret. A later attempt enrolls with it
      // and, if that fails, reconciles with the CA.
      const outcomeUnknown = registrationOutcomeUnknown(error);
      if (!outcomeUnknown) {
        this.releaseSecret(key, userSecret);
      }
      // The local wallet and the retained secrets live only in this process, so after a restart
      // or a retired wallet an id this client registered earlier is rejected as a duplicate.
      // Recover such an id through the CA instead of failing on every attempt.
      if (!outcomeUnknown && (await this.lookupIdentity(wallet, userId)) === "client") {
        return this.resetSecretAndEnroll(wallet, userId);
      }
      throw error;
    }
  }

  private async enrollRegistered(wallet: Wallet, userId: string, key: string, userSecret: string) {
    const enrolled = await enrollUser(
      this.caClient,
      wallet,
      this.orgMsp,
      userId,
      userSecret,
      this.provisioningScope
    );
    // The registration has now been consumed by a successful enrollment, so release the retained
    // secret: secrets are held only while a registration is pending, not for every user for the
    // life of the scope.
    this.releaseSecret(key, userSecret);
    return enrolled;
  }

  private releaseSecret(key: string, userSecret: string): void {
    if (registrationSecrets.get(key) === userSecret) {
      registrationSecrets.delete(key);
    }
  }

  // Drops a cached identity whose certificate is past its notAfter date, so the next provisioning
  // refreshes it with the CA instead of returning credentials the network would reject.
  private async invalidateIfExpired(userId: string): Promise<void> {
    const identity = await (await this.wallet).get(userId);
    if (identity !== undefined && certificateExpired(identity)) {
      await this.removeIdentity(userId);
    }
  }

  private async refreshUser(wallet: Wallet, userId: string, current: Identity): Promise<Identity> {
    try {
      // Re-enroll the existing id with its current certificate and key while they are still usable.
      // This refreshes the credentials against the CA without registering an id it already knows.
      return await reenrollUser(this.caClient, wallet, this.orgMsp, userId, current, this.provisioningScope);
    } catch (error) {
      // A refresh overtaken by another invalidation is obsolete, not a sign of unusable credentials.
      if (error instanceof IdentityInvalidatedError) {
        throw error;
      }
      // The current certificate or key is not usable (expired, missing or rejected), so fall back
      // to resetting the id's secret through the CA and enrolling once with it. The id is still
      // never registered a second time.
      return this.resetSecretAndEnroll(wallet, userId);
    }
  }

  private async adminUserContext(wallet: Wallet) {
    const adminIdentity = await wallet.get(this.adminId);
    if (!adminIdentity) {
      throw new Error("An identity for the admin user does not exist in the wallet");
    }

    const provider = wallet.getProviderRegistry().getProvider(adminIdentity.type);
    return provider.getUserContext(adminIdentity, this.adminId);
  }

  // Asks the CA what it holds for `userId`:
  // - "client": a client identity in the admin's own affiliation, which is what this client's
  //   registration creates. Only such an id is recovered by a secret reset.
  // - "absent": the CA reports that no such identity exists.
  // - "other": an identity this client does not manage.
  // - "unknown": the lookup failed for any other reason.
  private async lookupIdentity(
    wallet: Wallet,
    userId: string
  ): Promise<"client" | "absent" | "other" | "unknown"> {
    let adminUser;
    let identityService: FabricCAServices.IdentityService;
    try {
      adminUser = await this.adminUserContext(wallet);
      identityService = this.caClient.newIdentityService();
    } catch {
      return "unknown";
    }
    let userInfo: { type?: unknown; affiliation?: unknown } | undefined;
    try {
      const user = await identityService.getOne(userId, adminUser);
      if (!user?.success) {
        return identityNotFound(user) ? "absent" : "unknown";
      }
      userInfo = user.result as { type?: unknown; affiliation?: unknown };
    } catch (error) {
      return identityNotFound(error) ? "absent" : "unknown";
    }
    try {
      const admin = await identityService.getOne(this.adminId, adminUser);
      const adminInfo = admin?.success ? (admin.result as { affiliation?: unknown }) : undefined;
      if (typeof adminInfo?.affiliation !== "string") {
        return "unknown";
      }
      return userInfo?.type === "client" && userInfo.affiliation === adminInfo.affiliation
        ? "client"
        : "other";
    } catch {
      return "unknown";
    }
  }

  private async resetSecretAndEnroll(wallet: Wallet, userId: string): Promise<Identity> {
    const adminUser = await this.adminUserContext(wallet);

    // Reset the id's secret to a fresh random value through the CA identity service, then enroll
    // once with it. The secret is passed straight to enrollment and never retained.
    const newSecret = randomBytes(32).toString("base64");
    const request = {
      enrollmentID: userId,
      enrollmentSecret: newSecret
    } as FabricCAServices.IIdentityRequest;
    await this.caClient.newIdentityService().update(userId, request, adminUser);

    return enrollUser(this.caClient, wallet, this.orgMsp, userId, newSecret, this.provisioningScope);
  }
}

const userProvisioning = new Map<string, Promise<Identity>>();
const registrationSecrets = new Map<string, string>();
const refreshCredentials = new Map<string, Identity>();
const identityGenerations = new Map<string, number>();
const adminEnrollments = new Map<string, { generation: number; promise: Promise<Identity> }>();

// Each identity in a CA/wallet scope has a generation that invalidateIdentity advances. Enrollment
// work captures the generation when it starts and does not write its result once it has changed.
function currentGeneration(provisioningScope: string, userId: string): number {
  return identityGenerations.get(onboardingKey(provisioningScope, userId)) ?? 0;
}

class IdentityInvalidatedError extends Error {
  constructor(userId: string) {
    super(`Identity ${userId} was invalidated while it was being provisioned; request it again`);
  }
}

function assertStillCurrent(provisioningScope: string, userId: string, generation: number): void {
  if (currentGeneration(provisioningScope, userId) !== generation) {
    throw new IdentityInvalidatedError(userId);
  }
}

// Writes an enrollment result only while its generation is current, and takes it back out if an
// invalidation landed while the write was in progress.
async function putIfStillCurrent(
  wallet: Wallet,
  provisioningScope: string,
  userId: string,
  generation: number,
  identity: Identity
): Promise<void> {
  assertStillCurrent(provisioningScope, userId, generation);
  await wallet.put(userId, identity);
  if (currentGeneration(provisioningScope, userId) !== generation) {
    const stored = await wallet.get(userId);
    if (stored !== undefined && sameCertificate(stored, identity)) {
      await wallet.remove(userId);
    }
    throw new IdentityInvalidatedError(userId);
  }
}

function sameCertificate(a: Identity, b: Identity): boolean {
  const certificateOf = (identity: Identity) =>
    (identity as { credentials?: { certificate?: string } }).credentials?.certificate;
  return certificateOf(a) !== undefined && certificateOf(a) === certificateOf(b);
}

function onboardingKey(provisioningScope: string, userId: string): string {
  return JSON.stringify([provisioningScope, userId]);
}

function scopeOfOnboardingKey(key: string): string {
  return (JSON.parse(key) as [string, string])[0];
}

// Returns true only for a parsable X.509 certificate whose notAfter date has passed. Anything that
// cannot be parsed is left to the existing handling and is not treated as expired here.
function certificateExpired(identity: Identity): boolean {
  const certificate = (identity as { credentials?: { certificate?: unknown } }).credentials?.certificate;
  if (typeof certificate !== "string") {
    return false;
  }
  let notAfter: number;
  try {
    notAfter = Date.parse(new X509Certificate(certificate).validTo);
  } catch {
    return false;
  }
  return Number.isFinite(notAfter) && notAfter <= Date.now();
}

function getCAHostName(connectionProfile: Record<string, unknown>, orgMsp: string): string {
  const caHostName = connectionProfile?.organizations?.[orgMsp]?.certificateAuthorities?.[0];
  if (caHostName === undefined) {
    const msg = `CA host name not found in connection profile file at .organizations.${orgMsp}.certificateAuthorities[0]`;
    throw new Error(msg);
  }
  return caHostName;
}

function buildCAClient(ccp: Record<string, unknown>, caHostName: string): FabricCAServices {
  const caInfo = ccp.certificateAuthorities?.[caHostName];
  if (caInfo === undefined) {
    const msg = `CA config not found in connection profile file at .certificateAuthorities.${caHostName}`;
    throw new Error(msg);
  }

  const caUrl = caInfo.url;
  if (caUrl === undefined) {
    const msg = `CA url not found in connection profile file at .certificateAuthorities.${caHostName}.url`;
    throw new Error(msg);
  }

  const tlsCACerts = caInfo.tlsCACerts as unknown as { pem?: string; path?: string };
  const caTLSCACerts = readTlsTrustedRoot(tlsCACerts);
  const tlsConfig = buildTlsConfig(caUrl, caHostName, caTLSCACerts, caInfo?.httpOptions?.verify);

  const caName = caInfo.caName;
  if (caName === undefined) {
    const msg = `CA name not found in connection profile file at .certificateAuthorities.${caHostName}.caName`;
    throw new Error(msg);
  }

  return new FabricCAServices(caUrl, tlsConfig, caName);
}

const pendingEnrollments = new Map<string, Promise<Identity>>();

/**
 * Enrolls `userId` with the CA using `userSecret` and stores the resulting identity in
 * `wallet`, unless `wallet` already holds an identity for `userId`. In that case the existing
 * identity is reused and returned without contacting the CA, so `userSecret` is ignored and
 * not checked against the CA for this call. An enrollment that finishes after the identity was
 * invalidated in this scope is rejected and not written to `wallet`.
 */
export async function enrollUser(
  caClient: FabricCAServices,
  wallet: Wallet,
  orgMspId: string,
  userId: string,
  userSecret: string,
  provisioningScope: string
): Promise<Identity> {
  // Check to see if we've already enrolled the admin user.
  const identity = await wallet.get(userId);

  if (identity !== undefined) {
    return identity;
  }

  // Key the in-flight guard by CA/wallet scope, user id and identity generation, and share
  // the actual enrollment promise, so concurrent callers in the same scope await the
  // same outcome instead of coordinating unrelated CAs through a process-wide user id, and a
  // caller arriving after an invalidation never joins an enrollment that began before it.
  const generation = currentGeneration(provisioningScope, userId);
  const key = JSON.stringify([provisioningScope, userId, generation]);
  const inFlight = pendingEnrollments.get(key);
  if (inFlight) {
    return inFlight;
  }

  const pending = (async (): Promise<Identity> => {
    // Enroll the user, and import the new identity into the wallet.
    const enrollment = await caClient.enroll({
      enrollmentID: userId,
      enrollmentSecret: userSecret
    });

    const x509Identity = {
      credentials: {
        certificate: enrollment.certificate,
        privateKey: enrollment.key.toBytes()
      },
      mspId: orgMspId,
      type: "X.509"
    };
    await putIfStillCurrent(wallet, provisioningScope, userId, generation, x509Identity);

    return x509Identity;
  })().finally(() => {
    // Always clear the pending entry, even on error, to prevent infinite retry loops
    if (pendingEnrollments.get(key) === pending) {
      pendingEnrollments.delete(key);
    }
  });

  pendingEnrollments.set(key, pending);
  return pending;
}

/**
 * Re-enrolls `userId` with the CA using the current certificate and key in `current`, and stores
 * the refreshed identity in `wallet`. Re-enrollment authenticates with the existing credentials, so
 * it refreshes an id the CA already knows without registering it again.
 */
async function reenrollUser(
  caClient: FabricCAServices,
  wallet: Wallet,
  orgMspId: string,
  userId: string,
  current: Identity,
  provisioningScope: string
): Promise<Identity> {
  const generation = currentGeneration(provisioningScope, userId);
  const provider = wallet.getProviderRegistry().getProvider(current.type);
  const currentUser = await provider.getUserContext(current, userId);

  const enrollment = await caClient.reenroll(currentUser, []);

  const x509Identity = {
    credentials: {
      certificate: enrollment.certificate,
      privateKey: enrollment.key.toBytes()
    },
    mspId: orgMspId,
    type: "X.509"
  };
  await putIfStillCurrent(wallet, provisioningScope, userId, generation, x509Identity);

  return x509Identity;
}

async function registerUser(
  caClient: FabricCAServices,
  adminId: string,
  wallet: Wallet,
  userId: string,
  enrollmentSecret: string
): Promise<void> {
  const adminIdentity = await wallet.get(adminId);

  if (!adminIdentity) {
    throw new Error("An identity for the admin user does not exist in the wallet");
  }

  // build a user object for authenticating with the CA
  const provider = wallet.getProviderRegistry().getProvider(adminIdentity.type);
  const adminUser = await provider.getUserContext(adminIdentity, adminId);

  // Affiliation is omitted. The CA assigns the registrar's affiliation.
  const request = {
    enrollmentID: userId,
    enrollmentSecret,
    role: "client",
    maxEnrollments: 0
  } as FabricCAServices.IRegisterRequest;

  await caClient.register(request, adminUser);
}

// True only when the CA answered that the identity does not exist: Fabric CA reports a missing
// identity with error code 63 and a "no rows" or "not found" message. Any other failure (a
// database error under the same code, a network error, an authorization error) is not taken as
// proof of absence.
function identityNotFound(response: unknown): boolean {
  const errors = (response as { errors?: unknown })?.errors;
  if (!Array.isArray(errors)) {
    return false;
  }
  return errors.some((entry) => {
    const { code, message } = (entry ?? {}) as { code?: unknown; message?: unknown };
    return code === 63 && typeof message === "string" && /no rows|not found|does not exist/i.test(message);
  });
}

// A registration failure leaves the outcome unknown only when the request may have reached the
// CA but no usable response came back: a timeout, or a connection dropped mid-exchange. Any other
// failure (the CA was never reached, or it returned an error) is treated as a definite
// non-registration, so the retained secret is dropped and a retry registers again.
function registrationOutcomeUnknown(error: unknown): boolean {
  const code =
    typeof (error as { code?: unknown })?.code === "string" ? (error as { code: string }).code : "";
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return /ETIMEDOUT|ESOCKETTIMEDOUT|ECONNRESET|EPIPE|timed?\s?out|timeout|socket hang up/i.test(
    `${code} ${message}`
  );
}

const globalWallets = new Map<string, Promise<Wallet>>();

function walletCacheKey(orgMsp: string, connectionProfile: Record<string, unknown>): string {
  const caHostName = getCAHostName(connectionProfile, orgMsp);
  const authorities = connectionProfile.certificateAuthorities as Record<string, unknown> | undefined;
  const authority = authorities?.[caHostName] ?? null;
  return JSON.stringify(canonicalize([orgMsp, caHostName, authority, trustRootFileDigest(authority)]));
}

// A trust root loaded from a file is identified by its contents, not its path, so replacing the
// CA and its root at the same path starts a new wallet scope instead of reusing old identities.
function trustRootFileDigest(authority: unknown): string | null {
  const path = (authority as { tlsCACerts?: { path?: unknown } } | null)?.tlsCACerts?.path;
  if (typeof path !== "string") {
    return null;
  }
  try {
    return createHash("sha256").update(fs.readFileSync(path)).digest("hex");
  } catch {
    // An unreadable root fails when the CA client is built; keep the scope key computable.
    return null;
  }
}

// Sorts object keys recursively so equivalent CA configurations produce the same cache
// scope regardless of property insertion order.
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }

  if (value !== null && typeof value === "object") {
    const sortedKeys = Object.keys(value as Record<string, unknown>).sort();
    return sortedKeys.reduce<Record<string, unknown>>((acc, key) => {
      acc[key] = canonicalize((value as Record<string, unknown>)[key]);
      return acc;
    }, {});
  }

  return value;
}

// A per-process key, so the scope of a "fresh" client identifies its credentials without carrying
// them in a form that can be reversed or compared across processes.
const credentialDigestKey = randomBytes(32);

function credentialDigest(adminId: string, adminSecret: string): string {
  return createHmac("sha256", credentialDigestKey)
    .update(JSON.stringify([adminId, adminSecret]))
    .digest("hex");
}

function getGlobalWallet(key: string): Promise<Wallet> {
  const existing = globalWallets.get(key);
  if (existing) {
    return existing;
  }

  const wallet = Wallets.newInMemoryWallet();
  globalWallets.set(key, wallet);
  return wallet;
}

function buildTlsConfig(
  caUrl: string,
  caHostName: string,
  caTLSCACerts: string | undefined,
  verify: boolean | undefined
): FabricCAServices.TLSOptions | undefined {
  if (caTLSCACerts !== undefined) {
    return { trustedRoots: [caTLSCACerts], verify } as FabricCAServices.TLSOptions;
  }

  // The pinned CA client treats a missing TLS config as "do not verify the
  // server certificate". Keep that only when the profile explicitly opts out.
  if (verify === false) {
    return { verify: false } as FabricCAServices.TLSOptions;
  }

  // An https CA with no trusted root cannot be verified through the CA client,
  // so reject the profile instead of silently connecting without verification.
  if (isHttpsUrl(caUrl)) {
    const msg =
      `CA profile at .certificateAuthorities.${caHostName} uses https and requires certificate ` +
      `verification but supplies no trusted root. Provide .tlsCACerts.pem or .tlsCACerts.path, ` +
      `or set .httpOptions.verify to false to opt out of verification.`;
    throw new Error(msg);
  }

  return undefined;
}

function isHttpsUrl(caUrl: string): boolean {
  return /^https:/i.test(caUrl.trim());
}

function readTlsTrustedRoot(tlsCACerts: { pem?: string; path?: string } | undefined): string | undefined {
  if (typeof tlsCACerts?.pem === "string") {
    return tlsCACerts.pem;
  }

  if (typeof tlsCACerts?.path === "string") {
    return fs.readFileSync(tlsCACerts.path, "utf8");
  }

  return undefined;
}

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
import { ChainError, ChainObject, ErrorCode } from "@gala-chain/api";

import { getCaIdentityAlias } from "../contracts/getCaIdentityAlias";
import { GalaChainContext, GalaChainStub } from "../types";
import { getObjectByKey, putChainObject } from "../utils/state";
import { CallerUniqueTransaction, UniqueTransaction } from "./UniqueTransaction";
import { UniqueTransactionConflictError } from "./UniqueTransactionError";

export class UniqueTransactionService {
  private static UT_INDEX_KEY = UniqueTransaction.INDEX_KEY;

  // Scope under which global (caller-independent) records are kept. It is not a
  // valid user alias, so it can never equal a caller-scoped replay scope, which
  // keeps global records out of the single-part namespace that caller-scoped
  // checks read as a compatibility fallback.
  private static GLOBAL_SCOPE = "global";

  // The Ethereum address is derived from the signing key, so it changes on
  // key rotation. Use it as the primary scope since it cannot be forged, but
  // also write under the application alias (which is stable across rotation)
  // so a key consumed before rotation is still found afterwards.
  private static replayCaller(ctx: GalaChainContext): string {
    try {
      return `eth|${ctx.callingUserAddress}`;
    } catch {
      // No address is known for this caller; fall back to the application alias.
    }
    try {
      return ctx.callingUser;
    } catch {
      // No application alias either. Use the canonical Fabric identity, which
      // stays stable for an authorized certificate regardless of its subject
      // layout, instead of converting the certificate subject into an alias. The
      // cert| tag is not an alias prefix, so this scope can never equal an
      // application alias, even under an MSP named like one (e.g. "client").
      return `cert|${ctx.clientIdentity.getMSPID()}|${ctx.clientIdentity.getID()}`;
    }
  }

  // The application alias, when it differs from the stable replay scope, so a
  // key consumed under the alias scope still conflicts.
  private static replayAlias(ctx: GalaChainContext): string | undefined {
    try {
      return ctx.callingUser;
    } catch {
      return undefined;
    }
  }

  // Records written by a certificate caller before this version were scoped by
  // the parsed CA-identity alias instead of the canonical Fabric identity. Read
  // that old scope too, but only on the same certificate fallback path, so a key
  // consumed before the upgrade cannot be replayed after it. Skipped when an
  // address or application alias is known (their scope did not change), and when
  // the certificate subject does not parse, since no record could have been
  // written under a scope the parser rejects.
  private static replayLegacyCaIdentityScope(ctx: GalaChainContext): string | undefined {
    try {
      ctx.callingUserAddress;
      return undefined;
    } catch {
      // No address: the scope was not the address before this version.
    }
    try {
      ctx.callingUser;
      return undefined;
    } catch {
      // Certificate caller: the scope changed from the parsed alias.
    }
    try {
      return getCaIdentityAlias(ctx);
    } catch {
      return undefined;
    }
  }

  // Build the lookup key through the shared key builder so each component is
  // held to the same delimiter rules as a write. A part containing a NUL
  // separator is rejected here instead of being passed to the Fabric shim,
  // which would let a single part collide with another caller's two-part record.
  private static getUniqueTransactionKey(parts: string[]): string {
    return ChainObject.getCompositeKeyFromParts(UniqueTransactionService.UT_INDEX_KEY, parts);
  }

  private static async putUniqueTransaction(
    ctx: GalaChainContext,
    uniqueKey: string,
    caller: string | undefined,
    rollbackWithEffect: boolean
  ): Promise<void> {
    const dto = caller === undefined ? new UniqueTransaction() : new CallerUniqueTransaction();
    dto.uniqueKey = uniqueKey;
    dto.created = ctx.txUnixTime;
    dto.transactionId = ctx.stub.getTxID();
    if (dto instanceof CallerUniqueTransaction && caller !== undefined) {
      dto.caller = caller;
    }
    if (rollbackWithEffect) {
      dto.rollbackWithEffect = true;
    }
    await putChainObject(ctx, dto);
  }

  private static async ensureUniqueKey(
    ctx: GalaChainContext,
    uniqueKey: string,
    parts: string[]
  ): Promise<void> {
    const key = UniqueTransactionService.getUniqueTransactionKey(parts);
    const lookupClass = parts.length === 1 ? UniqueTransaction : CallerUniqueTransaction;
    await getObjectByKey(ctx, lookupClass, key)
      .then((ut) => {
        throw new UniqueTransactionConflictError(uniqueKey, ut.transactionId);
      })
      .catch((e) => ChainError.recover(e, ErrorCode.NOT_FOUND));
  }

  public static async ensureUniqueTransaction(
    ctx: GalaChainContext,
    uniqueKey: string,
    options?: { global?: boolean; rollbackWithEffect?: boolean }
  ): Promise<void> {
    const global = options?.global === true;
    const rollbackWithEffect = options?.rollbackWithEffect === true;
    if (global) {
      // Keep global records in their own scope so a committed global key is not
      // read as a single-part compatibility record and does not reject an
      // unrelated caller-scoped use of the same key.
      await UniqueTransactionService.ensureUniqueKey(ctx, uniqueKey, [
        UniqueTransactionService.GLOBAL_SCOPE,
        uniqueKey
      ]);
      // A global key consumed before this scope still lives under the old single-part record.
      await UniqueTransactionService.ensureUniqueKey(ctx, uniqueKey, [uniqueKey]);
      await UniqueTransactionService.putUniqueTransaction(
        ctx,
        uniqueKey,
        UniqueTransactionService.GLOBAL_SCOPE,
        rollbackWithEffect
      );
      return;
    }
    const caller = UniqueTransactionService.replayCaller(ctx);
    await UniqueTransactionService.ensureUniqueKey(ctx, uniqueKey, [caller, uniqueKey]);
    // The same signer under a different scope, such as an alias recorded
    // before its address became the scope, must still conflict.
    const alias = UniqueTransactionService.replayAlias(ctx);
    if (alias !== undefined && alias !== caller) {
      await UniqueTransactionService.ensureUniqueKey(ctx, uniqueKey, [alias, uniqueKey]);
    }
    // A certificate caller's scope changed from the parsed CA-identity alias to
    // the canonical Fabric identity in this version; records written before used
    // the old scope, so reject a key already consumed there.
    const legacyScope = UniqueTransactionService.replayLegacyCaIdentityScope(ctx);
    if (legacyScope !== undefined && legacyScope !== caller && legacyScope !== alias) {
      await UniqueTransactionService.ensureUniqueKey(ctx, uniqueKey, [legacyScope, uniqueKey]);
    }
    // A key consumed before caller scope still lives under the old single-part record.
    await UniqueTransactionService.ensureUniqueKey(ctx, uniqueKey, [uniqueKey]);
    await UniqueTransactionService.putUniqueTransaction(ctx, uniqueKey, caller, rollbackWithEffect);
    // Write under the alias too so a key consumed before rotation is found
    // when the signing address changes. The alias stays stable across rotation
    // while the address does not.
    if (alias !== undefined && alias !== caller) {
      await UniqueTransactionService.putUniqueTransaction(ctx, uniqueKey, alias, rollbackWithEffect);
    }
  }

  /**
   * Reject a key that was already consumed under the single-part record used
   * before caller or role scoping existed, without reserving it again. Lets a
   * caller adopt a scoped key while still honouring pre-scoping reservations.
   */
  public static async ensureUniqueKeyNotConsumed(ctx: GalaChainContext, uniqueKey: string): Promise<void> {
    await UniqueTransactionService.ensureUniqueKey(ctx, uniqueKey, [uniqueKey]);
  }

  public static isUniqueTransactionKey(key: string): boolean {
    return key.startsWith(`\u0000${UniqueTransactionService.UT_INDEX_KEY}\u0000`);
  }

  /**
   * A record flagged rollbackWithEffect only counts once its business effect
   * commits, so it must not be carried across a failed attempt on its own.
   */
  private static rollsBackWithEffect(value: Uint8Array): boolean {
    try {
      const parsed = JSON.parse(Buffer.from(value).toString("utf8")) as { rollbackWithEffect?: boolean };
      return parsed?.rollbackWithEffect === true;
    } catch {
      return false;
    }
  }

  public static pickUniqueTransactionWrites(writes: Record<string, Uint8Array>): Record<string, Uint8Array> {
    return Object.fromEntries(
      Object.entries(writes).filter(
        ([key, value]) =>
          UniqueTransactionService.isUniqueTransactionKey(key) &&
          !UniqueTransactionService.rollsBackWithEffect(value)
      )
    );
  }

  /**
   * List the uniqueKey values recorded by the writes that are kept across a
   * rollback, so a caller can tell which replay reservations are retained.
   * Returns a sorted, de-duplicated list for deterministic reconciliation.
   */
  public static retainedUniqueKeys(writes: Record<string, Uint8Array>): string[] {
    const picked = UniqueTransactionService.pickUniqueTransactionWrites(writes);
    const keys = new Set<string>();
    for (const value of Object.values(picked)) {
      try {
        const parsed = JSON.parse(Buffer.from(value).toString("utf8")) as { uniqueKey?: string };
        if (typeof parsed?.uniqueKey === "string" && parsed.uniqueKey.length > 0) {
          keys.add(parsed.uniqueKey);
        }
      } catch {
        // Skip a record we cannot parse.
      }
    }
    return [...keys].sort();
  }

  /**
   * Copy UNTX writes from a sandbox onto the parent context so a failed inner
   * operation still consumes its uniqueKey. Proofs flagged to roll back with
   * their effect are skipped, so they only persist when the effect merges.
   */
  public static copyUniqueTransactionWrites(from: GalaChainContext, to: GalaChainContext): void {
    const fromStub = from.stub as unknown as GalaChainStub;
    const toStub = to.stub as unknown as GalaChainStub;
    const uniqueKeyWrites = UniqueTransactionService.pickUniqueTransactionWrites(fromStub.getWrites());
    if (Object.keys(uniqueKeyWrites).length === 0) {
      return;
    }
    toStub.setWrites({ ...toStub.getWrites(), ...uniqueKeyWrites });
  }
}

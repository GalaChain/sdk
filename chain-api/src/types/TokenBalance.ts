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
import { BigNumber } from "bignumber.js";
import { Exclude, Type } from "class-transformer";
import {
  IsDefined,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsPositive,
  IsString,
  Min,
  ValidateNested,
  ValidationArguments,
  registerDecorator,
  validate
} from "class-validator";
import { JSONSchema } from "class-validator-jsonschema";

import { ChainKey, ValidationFailedError } from "../utils";
import {
  BigNumberArrayProperty,
  BigNumberIsNotNegative,
  BigNumberProperty,
  IsUserAlias
} from "../validators";
import { ChainObject, ObjectValidationFailedError } from "./ChainObject";
import { TokenBalanceLimit, TokenQuantityLimitExceededError } from "./TokenBalanceLimit";
import {
  TokenBalanceSpendTarget,
  TokenBalanceTargetNotAllowedError,
  TokenBalanceTargets
} from "./TokenBalanceTargets";
import { TokenClassKey, TokenClassKeyProperties } from "./TokenClass";
import { TokenInstance, TokenInstanceKey } from "./TokenInstance";
import { UserAlias } from "./UserAlias";

export class TokenNotInBalanceError extends ValidationFailedError {
  constructor(owner: string, tokenClass: TokenClassKeyProperties, instanceId: BigNumber) {
    const tokenInstanceKey = TokenInstanceKey.nftKey(tokenClass, instanceId).toStringKey();
    super(`Token instance ${tokenInstanceKey} not found in balance of ${owner}`, { owner, tokenInstanceKey });
  }
}

export class TokenLockedError extends ValidationFailedError {
  constructor(
    owner: string,
    tokenClass: TokenClassKeyProperties,
    instanceId: BigNumber,
    name: string | undefined
  ) {
    const tokenInstanceKey = TokenInstanceKey.nftKey(tokenClass, instanceId).toStringKey();
    const lockNameInfo = name === undefined ? "" : `, lock name: ${name}`;
    const message = `Token instance ${tokenInstanceKey} is locked${lockNameInfo}.`;
    super(message, { owner, tokenInstanceKey, name });
  }
}

export class TokenNotLockedError extends ValidationFailedError {
  constructor(owner: string, tokenClass: TokenClassKeyProperties, instanceId: BigNumber) {
    const tokenInstanceKey = TokenInstanceKey.nftKey(tokenClass, instanceId).toStringKey();
    super(`Token instance ${tokenInstanceKey} is not locked`, { owner, tokenInstanceKey });
  }
}

export class TokenQuantityNotUnlockedError extends ValidationFailedError {
  constructor(
    owner: string,
    tokenClass: TokenClassKeyProperties,
    quantity: BigNumber,
    name: string | undefined
  ) {
    const tokenClassKey = TokenClassKey.toStringKey(tokenClass);
    super(
      `Failed to unlock quantity ${quantity} of Fungible token ${tokenClassKey} for TokenHold.name = ${name}.`,
      { owner, tokenClassKey }
    );
  }
}

export class TooManyLockedHoldsError extends ValidationFailedError {
  constructor(owner: string, tokenClass: TokenClassKeyProperties, max: number) {
    const tokenClassKey = TokenClassKey.toStringKey(tokenClass);
    super(`Balance of ${owner} for ${tokenClassKey} already has the maximum of ${max} active locked holds`, {
      owner,
      tokenClassKey,
      max
    });
  }
}

export class TokenBalance extends ChainObject {
  @Exclude()
  public static readonly INDEX_KEY = "GCTB";

  // Independent of any quantity limit: caps how many active holds a single balance can
  // accumulate, regardless of their quantity. Checked only when a new hold is added, so it
  // does not reject balances whose already-stored holds exceed it.
  public static readonly MAX_LOCKED_HOLDS = 1000;

  @ChainKey({ position: 0 })
  @IsUserAlias()
  public readonly owner: UserAlias;

  @ChainKey({ position: 1 })
  @IsNotEmpty()
  public readonly collection: string;

  @ChainKey({ position: 2 })
  @IsNotEmpty()
  public readonly category: string;

  @ChainKey({ position: 3 })
  @IsNotEmpty()
  public readonly type: string;

  @ChainKey({ position: 4 })
  @IsDefined()
  public readonly additionalKey: string;

  constructor(params?: {
    owner: UserAlias;
    collection: string;
    category: string;
    type: string;
    additionalKey: string;
  }) {
    super();
    if (params) {
      this.owner = params.owner;
      this.collection = params.collection;
      this.category = params.category;
      this.type = params.type;
      this.additionalKey = params.additionalKey;
      this.quantity = new BigNumber(0);
      this.instanceIds = [];
      this.lockedHolds = [];
    }
  }

  /**
   * Token instance IDs for NFTs. It is also used to determine if the balance is
   * for fungible or non-fungible tokens. If the array is undefined, then the
   * balance is for fungible tokens.
   */
  @IsOptional()
  @BigNumberArrayProperty()
  private instanceIds?: Array<BigNumber>;

  @IsOptional()
  @ValidateNested({ each: true })
  @Type(() => TokenHold)
  private lockedHolds?: Array<TokenHold>;

  /**
   * @deprecated Legacy field from the removed use/release feature. Balances
   * written before its removal may still carry it in world state, so it must
   * stay declared to pass strict whitelist validation. Not used by any logic.
   */
  @JSONSchema({
    description: "Deprecated. Legacy holds from the removed use/release feature; retained for old state."
  })
  @IsOptional()
  @ValidateNested({ each: true })
  @Type(() => TokenHold)
  private inUseHolds?: Array<TokenHold>;

  @BigNumberIsNotNegative()
  @BigNumberProperty()
  private quantity: BigNumber;

  @JSONSchema({
    description:
      "Optional owner quantity limit and hourly spend buckets (current hour plus the preceding 23). " +
      "When quantity is set, it takes precedence over TokenClass.quantityLimit."
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => TokenBalanceLimit)
  public limit?: TokenBalanceLimit;

  @JSONSchema({
    description:
      "Optional destination restrictions for fungible subtract. When restricted to a non-empty allow " +
      "list, burn is not an allowed target, so a fee charged against this balance can only be paid if " +
      "its split sends the whole quantity to allow-listed recipients; a split with a positive burn " +
      "share is rejected."
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => TokenBalanceTargets)
  public targets?: TokenBalanceTargets;

  @JSONSchema({
    description:
      "Unix epoch timestamp in milliseconds (ms) for vestingPeriodStart. " +
      "For vesting locks, this is the beginning of the vesting period."
  })
  @Min(0)
  @IsInt()
  @IsOptional()
  public vestingPeriodStart?: number | undefined;

  //
  // NFT
  //

  public getNftInstanceCount(): number {
    return this.getNftInstanceIds().length;
  }

  public getUnexpiredLockedHolds(currentTime: number): TokenHold[] {
    // A hold on an NFT instance this balance no longer contains is left over from before
    // the instance moved; it locks nothing here, so it is dropped with the expired holds.
    return (this.lockedHolds ?? []).filter(
      (h) =>
        !h.isExpired(currentTime) &&
        (h.instanceId.isEqualTo(TokenInstance.FUNGIBLE_TOKEN_INSTANCE) || this.containsInstance(h.instanceId))
    );
  }

  public getUnexpiredLockedHoldsSortedByAscendingExpiration(currentTime: number): TokenHold[] {
    const unexpiredHolds = this.getUnexpiredLockedHolds(currentTime);

    return unexpiredHolds.sort(TokenHold.sortByAscendingExpiration);
  }

  public addInstance(instanceId: BigNumber): void {
    this.ensureInstanceIsNft(instanceId);

    if (this.containsInstance(instanceId)) {
      throw new ValidationFailedError(`Token instance ${instanceId} already exists in balance`, {
        balanceKey: TokenClassKey.toStringKey(this),
        instanceId: instanceId.toString()
      });
    }

    if (this.instanceIds === undefined) {
      this.instanceIds = [];
    }

    // Any hold still stored for this instance predates it leaving the balance, so it is
    // obsolete and must not lock the returning instance or block a lock under the same name.
    this.lockedHolds = this.lockedHolds?.filter((h) => !h.instanceId.isEqualTo(instanceId));

    // add instance ID to array
    this.instanceIds.push(instanceId);
    this.instanceIds.sort((left, right) => left.comparedTo(right) ?? 0);

    // update quantity
    this.quantity = new BigNumber(this.instanceIds.length);
  }

  public removeInstance(instanceId: BigNumber, currentTime: number, target: TokenBalanceSpendTarget) {
    this.ensureInstanceIsNft(instanceId);
    this.ensureInstanceIsInBalance(instanceId);
    this.ensureInstanceIsNotLocked(instanceId, currentTime);
    this.ensureTargetAllowed(target, currentTime);

    // remove instance ID from array
    this.instanceIds = (this.instanceIds ?? []).filter((id) => !id.eq(instanceId));

    // update quantity
    this.quantity = new BigNumber(this.instanceIds.length);

    // an instance no longer in this balance keeps no holds of its own
    this.clearHolds(instanceId, currentTime);
  }

  public lockInstance(hold: TokenHold, currentTime: number): void {
    this.ensureInstanceIsNft(hold.instanceId);
    this.ensureInstanceIsInBalance(hold.instanceId);
    this.ensureInstanceIsNotLockedWithTheSameName(hold.instanceId, hold.name, currentTime);

    const unexpiredLockedHolds = this.getUnexpiredLockedHolds(currentTime);
    this.ensureLockedHoldsWithinLimit(unexpiredLockedHolds.length);
    this.lockedHolds = [...unexpiredLockedHolds, hold];
  }

  public unlockInstance(instanceId: BigNumber, name: string | undefined, currentTime: number): void {
    this.ensureInstanceIsNft(instanceId);

    const unexpiredLockedHolds = this.getUnexpiredLockedHolds(currentTime);
    const updated = unexpiredLockedHolds.filter((h) => !h.matches(instanceId, name));

    if (unexpiredLockedHolds.length === updated.length) {
      throw new TokenNotLockedError(this.owner, this, instanceId);
    }

    this.lockedHolds = updated;
  }

  /**
   * Determine whether the given NFT hold may be released by the provided user,
   * following the same rules as ordinary NFT unlocking: when a lock authority
   * is set, only that authority may release it; otherwise the hold creator or
   * the balance owner may release it.
   */
  public isNftHoldReleasableBy(hold: TokenHold, user: UserAlias): boolean {
    if (hold.lockAuthority !== undefined) {
      return hold.lockAuthority === user;
    }

    return hold.createdBy === user || this.owner === user;
  }

  public clearHolds(instanceId: BigNumber, currentTime: number): void {
    this.ensureInstanceIsNft(instanceId);

    this.lockedHolds = this.getUnexpiredLockedHolds(currentTime).filter(
      (h) => !h.instanceId.isEqualTo(instanceId)
    );
  }

  // Matches vesting holds regardless of whether their vesting start has been reached, so the
  // authorized releaser (see isNftHoldReleasableBy) can cancel an NFT vesting hold early.
  public findLockedHold(
    instanceId: BigNumber,
    name: string | undefined,
    currentTime: number
  ): TokenHold | undefined {
    this.ensureInstanceIsNft(instanceId);
    return this.getUnexpiredLockedHolds(currentTime).find((h) => h.matches(instanceId, name));
  }

  public containsAnyNftInstanceId(): boolean {
    return this.getNftInstanceIds().length > 0;
  }

  public isInstanceSpendable(instanceId: BigNumber, currentTime: number): boolean {
    return this.containsInstance(instanceId) && !this.isInstanceLocked(instanceId, currentTime);
  }

  public getNftInstanceIds(): BigNumber[] {
    return this.instanceIds?.filter((id) => !TokenInstance.isFungible(id)) ?? [];
  }

  /**
   * Instance identifiers whose allowances are relevant for this balance: every held NFT
   * instance, or the fungible instance (0) when this balance holds a positive fungible
   * quantity. Empty when there is nothing held to grant an allowance against.
   */
  public getAllowanceCheckInstanceIds(): BigNumber[] {
    if (this.containsAnyNftInstanceId()) {
      return this.getNftInstanceIds();
    }

    return this.getQuantityTotal().isGreaterThan(0) ? [TokenInstance.FUNGIBLE_TOKEN_INSTANCE] : [];
  }

  public cleanupExpiredHolds(currentTime: number): TokenBalance {
    this.lockedHolds = this.getUnexpiredLockedHolds(currentTime);
    return this;
  }

  private containsInstance(instanceId: BigNumber): boolean {
    return this.instanceIds?.some((id) => id.isEqualTo(instanceId)) ?? false;
  }

  private isInstanceLocked(instanceId: BigNumber, currentTime: number): boolean {
    return this.findHoldLockingInstance(instanceId, currentTime) !== undefined;
  }

  // A vesting hold on an NFT stops locking it once the vesting start is reached.
  private findHoldLockingInstance(instanceId: BigNumber, currentTime: number): TokenHold | undefined {
    return this.getUnexpiredLockedHolds(currentTime).find(
      (h) => h.instanceId.isEqualTo(instanceId) && !h.isVestingStarted(currentTime)
    );
  }

  private ensureInstanceIsNft(instanceId: BigNumber): void {
    if (instanceId.isNegative() || instanceId.isZero() || !instanceId.isInteger()) {
      const message = `Instance ID must be positive integer, but got ${instanceId.toFixed()}`;
      throw new ValidationFailedError(message, { instanceId: instanceId.toFixed() });
    }
  }

  private ensureInstanceIsInBalance(instanceId: BigNumber): void {
    if (!this.containsInstance(instanceId)) {
      throw new TokenNotInBalanceError(this.owner, this, instanceId);
    }
  }

  private ensureInstanceIsNotLockedWithTheSameName(
    instanceId: BigNumber,
    name: string | undefined,
    currentTime: number
  ): void {
    const hold = this.findLockedHold(instanceId, name, currentTime);
    if (hold !== undefined) {
      throw new TokenLockedError(this.owner, this, instanceId, name);
    }
  }

  private ensureInstanceIsNotLocked(instanceId: BigNumber, currentTime: number): void {
    const hold = this.findHoldLockingInstance(instanceId, currentTime);
    if (hold !== undefined) {
      throw new TokenLockedError(this.owner, this, instanceId, hold?.name);
    }
  }

  //
  // Fungible API
  //

  public getQuantityTotal(): BigNumber {
    this.ensureContainsNoNftInstances();
    return this.quantity;
  }

  public getSpendableQuantityTotal(currentTime: number): BigNumber {
    this.ensureContainsNoNftInstances();
    const lockedQuantity = this.getCurrentLockedQuantity(currentTime);
    return this.quantity.minus(lockedQuantity);
  }

  public getLockedQuantityTotal(currentTime: number): BigNumber {
    this.ensureContainsNoNftInstances();
    const lockedQuantity = this.getCurrentLockedQuantity(currentTime);
    return lockedQuantity;
  }

  public addQuantity(quantity: BigNumber): void {
    this.ensureContainsNoNftInstances();
    this.ensureIsValidQuantityForFungible(quantity);

    this.quantity = this.quantity.plus(quantity);
  }

  public subtractQuantity(
    quantity: BigNumber,
    currentTime: number,
    classQuantityLimit: BigNumber | undefined,
    target: TokenBalanceSpendTarget
  ): void {
    this.ensureContainsNoNftInstances();
    this.ensureIsValidQuantityForFungible(quantity);
    this.ensureQuantityIsSpendable(quantity, currentTime);
    this.ensureTargetAllowed(target, currentTime);
    this.ensureQuantityWithinLimit(quantity, currentTime, classQuantityLimit);
    this.recordLimitSpend(quantity, currentTime, classQuantityLimit);

    this.quantity = this.quantity.minus(quantity);
  }

  /**
   * Restrict subtract destinations to the given non-empty alias list.
   * Takes effect after TokenBalanceTargets.CHANGE_DELAY_MS.
   */
  public restrictTargets(targets: UserAlias[], currentTime: number): void {
    this.ensureTargets().restrict(targets, currentTime);
  }

  /**
   * Clear destination restrictions.
   * Takes effect after TokenBalanceTargets.CHANGE_DELAY_MS.
   */
  public allowAllTargets(currentTime: number): void {
    this.ensureTargets().allowAll(currentTime);
  }

  /**
   * Freeze this balance: no allowed transfer destinations.
   * Takes effect immediately and clears any pending target change.
   */
  public freezeTargets(): void {
    this.ensureTargets().freeze();
  }

  /**
   * Owner-requested maximum subtract quantity for this balance across the current hour
   * and the preceding 23 hourly buckets.
   * Increases take effect after TokenBalanceLimit.INCREASE_DELAY_MS.
   * Decreases (and first-time limits that are not higher than the class limit) take effect immediately.
   */
  public setQuantityLimit(
    newLimit: BigNumber,
    currentTime: number,
    classQuantityLimit: BigNumber | undefined
  ): void {
    this.ensureContainsNoNftInstances();
    this.ensureIsValidQuantityForFungible(newLimit);
    if (this.limit === undefined) {
      this.limit = new TokenBalanceLimit();
    }
    this.limit.setQuantity(newLimit, currentTime, classQuantityLimit);
  }

  /**
   * Effective max subtract quantity across the current hour and the preceding 23 hourly buckets.
   * Owner limit (including a pending increase that is due) takes precedence over the token class
   * limit. Undefined means no limit.
   */
  public getEffectiveQuantityLimit(
    currentTime: number,
    classQuantityLimit: BigNumber | undefined
  ): BigNumber | undefined {
    return TokenBalanceLimit.effective(this.limit, currentTime, classQuantityLimit);
  }

  private ensureQuantityIsSpendable(quantity: BigNumber, currentTime: number): void {
    // in use not supported for fungibles
    const lockedQuantity = this.getCurrentLockedQuantity(currentTime);
    const spendableQuantity = this.quantity.minus(lockedQuantity);

    if (spendableQuantity.isLessThan(quantity)) {
      throw new ValidationFailedError("Insufficient balance", {
        balanceKey: this.getCompositeKey(),
        total: this.quantity.toFixed(),
        lockedQuantity: lockedQuantity.toFixed()
      });
    }
  }

  private ensureQuantityWithinLimit(
    quantity: BigNumber,
    currentTime: number,
    classQuantityLimit: BigNumber | undefined
  ): void {
    const limit = this.getEffectiveQuantityLimit(currentTime, classQuantityLimit);
    if (limit === undefined) {
      return;
    }
    if (this.limit === undefined) {
      this.limit = new TokenBalanceLimit();
    }
    const spent = this.limit.spent(currentTime);
    if (spent.plus(quantity).isGreaterThan(limit)) {
      throw new TokenQuantityLimitExceededError(this.owner, this, quantity, limit, spent);
    }
  }

  private recordLimitSpend(
    quantity: BigNumber,
    currentTime: number,
    classQuantityLimit: BigNumber | undefined
  ): void {
    const limit = this.getEffectiveQuantityLimit(currentTime, classQuantityLimit);
    if (limit === undefined) {
      return;
    }
    if (this.limit === undefined) {
      this.limit = new TokenBalanceLimit();
    }
    this.limit.recordSpend(quantity, currentTime);
  }

  private ensureTargets(): TokenBalanceTargets {
    if (this.targets === undefined) {
      this.targets = new TokenBalanceTargets();
    }
    return this.targets;
  }

  private ensureTargetAllowed(target: TokenBalanceSpendTarget, currentTime: number): void {
    if (this.targets === undefined) {
      return;
    }
    if (!this.targets.allows(target, currentTime)) {
      throw new TokenBalanceTargetNotAllowedError(this.owner, this, target, this.targets.allowed ?? []);
    }
  }

  private ensureLockedHoldsWithinLimit(currentUnexpiredHoldsCount: number): void {
    if (currentUnexpiredHoldsCount >= TokenBalance.MAX_LOCKED_HOLDS) {
      throw new TooManyLockedHoldsError(this.owner, this, TokenBalance.MAX_LOCKED_HOLDS);
    }
  }

  private ensureTokenQuantityHoldIsFungible(hold: TokenHold) {
    if (!hold.instanceId.isEqualTo(TokenInstance.FUNGIBLE_TOKEN_INSTANCE)) {
      const message = `Attempted to perform FT-specific operation on balance containing NFT instances`;
      throw new ValidationFailedError(message, {
        balanceKey: this.getCompositeKey(),
        tokenHold: hold
      });
    }
  }

  public lockQuantity(hold: TokenHold): void {
    this.ensureTokenQuantityHoldIsFungible(hold);
    this.ensureQuantityIsSpendable(hold.quantity, hold.created);

    const unexpiredLockedHolds = this.getUnexpiredLockedHolds(hold.created);
    this.ensureLockedHoldsWithinLimit(unexpiredLockedHolds.length);
    this.lockedHolds = [...unexpiredLockedHolds, hold];
  }

  private isCallingUserAuthorized(
    hold: TokenHold,
    name?: string,
    callingUser?: UserAlias,
    isTokenAuthority?: boolean
  ): boolean {
    return (
      hold.name === name &&
      (isTokenAuthority ||
        (callingUser !== undefined &&
          (callingUser === hold.lockAuthority ||
            (hold.lockAuthority === undefined && callingUser === this.owner) ||
            (hold.lockAuthority === undefined && callingUser === hold.createdBy))))
    );
  }

  public unlockQuantity(
    quantity: BigNumber,
    currentTime: number,
    name?: string,
    callingUser?: UserAlias,
    isTokenAuthority?: boolean
  ): void {
    const unexpiredLockedHolds = this.getUnexpiredLockedHoldsSortedByAscendingExpiration(currentTime);

    const updated: TokenHold[] = [];
    let remainingQuantityToUnlock = quantity;

    for (const hold of unexpiredLockedHolds) {
      // Fungible vesting holds are irrevocable: they are always skipped here, before the
      // name/authority check below, so no caller (including the token authority) can unlock
      // or reduce one early. This differs from NFT vesting holds, which findLockedHold still
      // matches and the authorized releaser can cancel before the vesting start.
      if (hold.isVestingHold()) {
        updated.push(hold);
        continue;
      }

      // if neither the authority nor the name match, just leave this hold alone
      if (!this.isCallingUserAuthorized(hold, name, callingUser, isTokenAuthority)) {
        updated.push(hold);
        continue;
      }

      if (hold.quantity.isLessThanOrEqualTo(remainingQuantityToUnlock)) {
        remainingQuantityToUnlock = remainingQuantityToUnlock.minus(hold.quantity);
        // this hold's full quantity can be unlocked, drop it from updated array
        continue;
      } else {
        const remainingHoldQuantity = hold.quantity.minus(remainingQuantityToUnlock);
        remainingQuantityToUnlock = new BigNumber(0);

        const partialQuantityHold = new TokenHold({
          createdBy: hold.createdBy,
          created: hold.created,
          instanceId: hold.instanceId,
          expires: hold.expires,
          name: hold.name,
          lockAuthority: hold.lockAuthority,
          quantity: remainingHoldQuantity
        });

        updated.push(partialQuantityHold);
      }
    }

    if (remainingQuantityToUnlock.isGreaterThan("0")) {
      throw new TokenQuantityNotUnlockedError(this.owner, this, quantity, name);
    }

    this.lockedHolds = updated;
  }

  private getCurrentLockedQuantity(currentTime: number): BigNumber {
    return this.getUnexpiredLockedHolds(currentTime).reduce((sum, h) => {
      const toAdd = h.isVestingHold() ? h.getLockedVestingQuantity(currentTime) : h.quantity;
      return sum.plus(toAdd);
    }, new BigNumber(0));
  }

  private ensureContainsNoNftInstances(): void {
    if (this.containsAnyNftInstanceId()) {
      const message = `Attempted to perform FT-specific operation on balance containing NFT instances`;
      throw new ValidationFailedError(message, {
        currentInstanceIds: this.instanceIds,
        tokenClassKey: TokenClassKey.toStringKey(this)
      });
    }
  }

  private ensureIsValidQuantityForFungible(quantity: BigNumber): void {
    if (quantity.isNegative()) {
      throw new ValidationFailedError(`FT quantity must be positive`, {
        balanceKey: this.getCompositeKey(),
        quantity: quantity.toString()
      });
    }
  }
}

function RequireVestingExpiryAtOrAfterStart() {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: "requireVestingExpiryAtOrAfterStart",
      target: object.constructor,
      propertyName,
      validator: {
        validate(value: unknown, args: ValidationArguments) {
          if (typeof value !== "number" || value === 0) {
            return true;
          }

          const vestingPeriodStart = (args.object as TokenHold).vestingPeriodStart;

          return vestingPeriodStart === undefined || value >= vestingPeriodStart;
        },
        defaultMessage() {
          return "expires must be at or after vestingPeriodStart for vesting holds, unless expires is 0 (no expiration)";
        }
      }
    });
  };
}

export class TokenHold {
  public static readonly DEFAULT_EXPIRES = 0;

  // Used only to compute the vested share of a vesting hold at precision well beyond the
  // 32 decimals a token class can have, always rounding it down so the subtracted locked
  // remainder never drops below its exact value.
  private static readonly VESTED_SHARE_PRECISION = BigNumber.clone({
    DECIMAL_PLACES: 40,
    ROUNDING_MODE: BigNumber.ROUND_DOWN
  });

  @IsUserAlias()
  public readonly createdBy: UserAlias;

  @IsNotEmpty()
  @BigNumberIsNotNegative()
  @BigNumberProperty()
  public readonly instanceId: BigNumber;

  @BigNumberIsNotNegative()
  @BigNumberProperty()
  public readonly quantity: BigNumber;

  @JSONSchema({
    description:
      "Unix epoch timestamp in milliseconds (ms) when the hold was created (typically the transaction time)."
  })
  @IsPositive()
  @IsInt()
  public readonly created: number;

  @JSONSchema({
    description: "Unix epoch timestamp in milliseconds (ms) when the hold expires. 0 means no expiration."
  })
  @Min(0)
  @IsInt()
  @RequireVestingExpiryAtOrAfterStart()
  public readonly expires: number;

  @IsString()
  @IsNotEmpty()
  @IsOptional()
  public readonly name?: string;

  @JSONSchema({
    description:
      "User who will be able to unlock token. " +
      "If the value is missing, then token owner and lock creator can unlock " +
      "in all cases token authority can unlock token."
  })
  @IsOptional()
  @IsUserAlias()
  lockAuthority?: UserAlias;

  @JSONSchema({
    description:
      "Unix epoch timestamp in milliseconds (ms) for vestingPeriodStart on vesting holds; undefined for non-vesting holds."
  })
  @Min(0)
  @IsInt()
  @IsOptional()
  public readonly vestingPeriodStart?: number | undefined;

  public constructor(params?: {
    createdBy: UserAlias;
    instanceId: BigNumber;
    quantity: BigNumber;
    created: number;
    expires?: number;
    name?: string;
    lockAuthority?: UserAlias;
    vestingPeriodStart?: number | undefined;
  }) {
    if (params) {
      this.createdBy = params.createdBy;
      this.instanceId = params.instanceId;
      this.quantity = params.quantity;
      this.created = params.created;
      this.expires = params.expires ?? TokenHold.DEFAULT_EXPIRES;
      if (params.name !== undefined) {
        this.name = params.name;
      }
      if (params.lockAuthority) {
        this.lockAuthority = params.lockAuthority;
      }
      if (params.vestingPeriodStart !== undefined) {
        this.vestingPeriodStart = params.vestingPeriodStart;
      }
    }
  }

  public static async createValid(params: {
    createdBy: UserAlias;
    instanceId: BigNumber;
    quantity: BigNumber;
    created: number;
    expires: number | undefined;
    name: string | undefined;
    lockAuthority: UserAlias | undefined;
    vestingPeriodStart: number | undefined;
  }): Promise<TokenHold> {
    const hold = new TokenHold({ ...params });

    const errors = await validate(hold);
    if (errors.length > 0) {
      throw new ObjectValidationFailedError(errors);
    }

    return hold;
  }

  public matches(instanceId: BigNumber, name: string | undefined): boolean {
    return this.instanceId.isEqualTo(instanceId) && this.name === name;
  }

  public isExpired(currentTime: number): boolean {
    if (this.expires !== 0) {
      return currentTime > this.expires;
    }
    // A vesting hold without expiry locks nothing once its vesting period starts (see
    // getLockedVestingQuantity), so it is done then and must not keep occupying a hold slot.
    return this.isVestingStarted(currentTime);
  }
  public isVestingHold(): boolean {
    return this.vestingPeriodStart !== undefined;
  }

  public isVestingStarted(currentTime: number): boolean {
    return this.isVestingHold() && currentTime >= this.vestingPeriodStart!;
  }

  public timeSinceStart(currentTime: number): number {
    return this.isVestingHold() ? currentTime - this.vestingPeriodStart! : 0;
  }

  public totalTimeOfVestingPeriod(): number {
    return this.isVestingHold() ? this.expires - this.vestingPeriodStart! : 0;
  }

  // For vesting holds, this returns the quantity that is currently locked by vesting
  public getLockedVestingQuantity(currentTime: number): BigNumber {
    if (!this.isVestingHold()) {
      return new BigNumber(0);
    }

    // if the current time is before the vesting vestingPeriodStart, the full quantity is locked (cliff)
    const timeSinceStart = this.timeSinceStart(currentTime);
    if (timeSinceStart < 0) {
      return this.quantity;
    }

    // if the current time is after the vesting expires, the full quantity is unlocked
    if (currentTime > this.expires) {
      return new BigNumber(0);
    }

    const vestingDuration = this.totalTimeOfVestingPeriod();
    if (vestingDuration === 0) {
      return new BigNumber(0);
    }

    // if the current time is between the vesting vestingPeriodStart and expires, the quantity is partially unlocked
    // Multiply before divide to preserve precision with large time values, and round the vested
    // share down so the locked remainder it's subtracted from never drops below its exact value.
    const vestedQuantity = new BigNumber(
      new TokenHold.VESTED_SHARE_PRECISION(this.quantity.toFixed())
        .times(timeSinceStart)
        .div(vestingDuration)
        .toFixed()
    );
    const lockedQuantity = this.quantity.minus(vestedQuantity);
    return BigNumber.maximum(0, BigNumber.minimum(lockedQuantity, this.quantity));
  }

  // sort holds in order of ascending expiration, 0 = no expiration date
  public static sortByAscendingExpiration(a: TokenHold, b: TokenHold) {
    if (b.expires === 0 && a.expires === 0) {
      return 0;
    } else if (b.expires === 0) {
      return -1;
    } else if (a.expires === 0 || a.expires > b.expires) {
      return 1;
    } else {
      return -1;
    }
  }
}

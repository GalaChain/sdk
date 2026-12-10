import BigNumber from "bignumber.js";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

import { STRICT_VALIDATION_OPTIONS } from "../utils";
import { TokenBalance, TokenHold } from "./TokenBalance";
import { TokenClass, TokenClassKey } from "./TokenClass";
import { TokenInstance } from "./TokenInstance";
import { UserAlias, asValidUserAlias } from "./UserAlias";
import { createValidDTO } from "./dtos";
import { FetchBalancesWithPaginationResponse, TokenBalanceWithMetadata } from "./token";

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

function emptyBalance() {
  return new TokenBalance({
    collection: "test-collection",
    category: "test-category",
    type: "test-type",
    additionalKey: "test-additional-key",
    owner: "client|user1" as UserAlias
  });
}

const to = "client|user2" as UserAlias;

function createHold(
  instance: BigNumber,
  expires: number,
  quantity?: BigNumber,
  name?: string,
  lockAuthority?: string
) {
  return new TokenHold({
    createdBy: "client|user1" as UserAlias,
    instanceId: instance,
    quantity: quantity ?? new BigNumber(1),
    created: 1,
    expires: expires,
    name: name,
    lockAuthority: lockAuthority ? asValidUserAlias(lockAuthority) : undefined
  });
}

describe("fungible", () => {
  it("should add quantity", () => {
    // Given
    const balance = emptyBalance();

    // When
    balance.addQuantity(new BigNumber(1));

    // Then
    expect(balance.getQuantityTotal()).toEqual(new BigNumber(1));
  });

  it("should fail to add quantity if balance contains NFT instances", () => {
    // Given
    const balance = emptyBalance();
    balance.addInstance(new BigNumber(1));

    // When
    const error = () => balance.addQuantity(new BigNumber(1));

    // Then
    expect(error).toThrow("Attempted to perform FT-specific operation on balance containing NFT instances");
  });

  it("should fail to add quantity if quantity is invalid", () => {
    // Given
    const balance = emptyBalance();

    // When
    const error = () => balance.addQuantity(new BigNumber(-1));

    // Then
    expect(error).toThrow("FT quantity must be positive");
  });

  it("should subtract quantity", () => {
    // Given
    const balance = emptyBalance();

    // When
    balance.addQuantity(new BigNumber(1));
    balance.subtractQuantity(new BigNumber(1), Date.now(), undefined, to);

    // Then
    expect(balance.getQuantityTotal()).toEqual(new BigNumber(0));
  });

  it("should fail to subtract quantity if balance is insufficient", () => {
    // Given
    const balance = emptyBalance();

    // When
    const error = () => balance.subtractQuantity(new BigNumber(1), Date.now(), undefined, to);

    // Then
    expect(error).toThrow("Insufficient balance");
  });

  it("should fail to subtract quantity if balance contains NFT instances", () => {
    // Given
    const balance = emptyBalance();
    balance.addInstance(new BigNumber(1));

    // When
    const error = () => balance.subtractQuantity(new BigNumber(1), Date.now(), undefined, to);

    // Then
    expect(error).toThrow("Attempted to perform FT-specific operation on balance containing NFT instances");
  });

  it("should fail to subtract quantity if quantity is invalid", () => {
    // Given
    const balance = emptyBalance();

    // When
    const error = () => balance.subtractQuantity(new BigNumber(-1), Date.now(), undefined, to);

    // Then
    expect(error).toThrow("FT quantity must be positive");
  });

  it("should fail to subtract quantity if quantity is locked by TokenHold", () => {
    // Given
    const balance = emptyBalance();
    const hold = createHold(TokenInstance.FUNGIBLE_TOKEN_INSTANCE, 0, new BigNumber(10));

    balance.addQuantity(new BigNumber(10));
    balance.lockQuantity(hold);

    // When
    const error = () => balance.subtractQuantity(new BigNumber(1), Date.now(), undefined, to);

    // Then
    expect(error).toThrow("Insufficient balance");
  });

  it("should successfully subtract quantity if the total is only partially locked", () => {
    // Given
    const initialTotal = new BigNumber(10);
    const lockedTotal = new BigNumber(5);
    const subtractTotal = new BigNumber(1);

    const balance = emptyBalance();
    const hold = createHold(TokenInstance.FUNGIBLE_TOKEN_INSTANCE, 0, lockedTotal);

    balance.addQuantity(initialTotal);
    balance.lockQuantity(hold);

    // When
    balance.subtractQuantity(subtractTotal, Date.now(), undefined, to);

    // Then
    expect(balance.getQuantityTotal()).toEqual(initialTotal.minus(subtractTotal));
    expect(balance.getLockedQuantityTotal(Date.now())).toEqual(lockedTotal);
    expect(balance.getSpendableQuantityTotal(Date.now())).toEqual(
      initialTotal.minus(lockedTotal).minus(subtractTotal)
    );
  });

  it("should unlock TokenHold quantities from the balance", () => {
    // Given
    const initialTotal = new BigNumber(10);
    const lockedTotal = new BigNumber(10);
    const subtractTotal = new BigNumber(1);

    const balance = emptyBalance();
    const hold = createHold(TokenInstance.FUNGIBLE_TOKEN_INSTANCE, 0, lockedTotal);

    balance.addQuantity(initialTotal);
    balance.lockQuantity(hold);

    // When
    balance.unlockQuantity(lockedTotal, Date.now(), undefined, balance.owner);
    balance.subtractQuantity(subtractTotal, Date.now(), undefined, to);

    // Then
    expect(balance.getQuantityTotal()).toEqual(initialTotal.minus(subtractTotal));
    expect(balance.getLockedQuantityTotal(Date.now())).toEqual(new BigNumber("0"));
    expect(balance.getSpendableQuantityTotal(Date.now())).toEqual(initialTotal.minus(subtractTotal));
  });

  it("should fail to unlock a TokenHold Quantity with mismatched name", () => {
    // Given
    const initialTotal = new BigNumber(10);
    const lockedTotal = new BigNumber(10);

    const balance = emptyBalance();
    const nameForHold = "client|someone-else";
    const nameForUnlockAttempt = undefined;
    const hold = createHold(TokenInstance.FUNGIBLE_TOKEN_INSTANCE, 0, lockedTotal, nameForHold);

    balance.addQuantity(initialTotal);
    balance.lockQuantity(hold);

    const tokenClassKey = TokenClassKey.toStringKey({ ...balance });
    // When
    const error = () => balance.unlockQuantity(lockedTotal, Date.now(), nameForUnlockAttempt);

    // Then
    expect(error).toThrow(
      `Failed to unlock quantity ${lockedTotal} of Fungible token ${tokenClassKey} ` +
        `for TokenHold.name = ${nameForUnlockAttempt}.`
    );
  });

  it("should unlock quantity by using TokenHolds that will expire soonest", () => {
    // Given
    const initialTotal = new BigNumber(10);
    const quantityLockedPerHold = new BigNumber(1);

    const noExpirationTimestamp = 0;
    const expiresIn30MinutesTimestamp = Date.now() + 1000 * 60 * 30;
    const expiresIn30DaysTimestamp = Date.now() + 1000 * 60 * 60 * 24 * 30;

    const balance = emptyBalance();
    const holds = [
      createHold(
        TokenInstance.FUNGIBLE_TOKEN_INSTANCE,
        noExpirationTimestamp,
        quantityLockedPerHold,
        undefined
      ),
      createHold(
        TokenInstance.FUNGIBLE_TOKEN_INSTANCE,
        expiresIn30DaysTimestamp,
        quantityLockedPerHold,
        undefined
      ),
      createHold(
        TokenInstance.FUNGIBLE_TOKEN_INSTANCE,
        expiresIn30MinutesTimestamp,
        quantityLockedPerHold,
        undefined
      )
    ];

    balance.addQuantity(initialTotal);

    holds.forEach((hold) => {
      balance.lockQuantity(hold);
    });

    const lockedTotal = quantityLockedPerHold.times(holds.length);
    // When
    balance.unlockQuantity(quantityLockedPerHold, Date.now(), undefined, balance.owner);
    const unexpiredLockedHolds = balance.getUnexpiredLockedHolds(Date.now());

    // Then
    expect(balance.getLockedQuantityTotal(Date.now())).toEqual(lockedTotal.minus(quantityLockedPerHold));
    expect(unexpiredLockedHolds.length).toBe(2);
    expect(unexpiredLockedHolds[0].expires).toBe(expiresIn30DaysTimestamp);
    expect(unexpiredLockedHolds[1].expires).toBe(noExpirationTimestamp);
  });

  it("should support partial unlocks across multiple TokenHolds", () => {
    // Given
    const initialTotal = new BigNumber(10);
    const quantityLockedPerHold = new BigNumber(5);
    const quantityToUnlock = new BigNumber(7);

    const balance = emptyBalance();
    const holds = [
      createHold(TokenInstance.FUNGIBLE_TOKEN_INSTANCE, 0, quantityLockedPerHold, undefined),
      createHold(TokenInstance.FUNGIBLE_TOKEN_INSTANCE, 0, quantityLockedPerHold, undefined)
    ];

    balance.addQuantity(initialTotal);

    holds.forEach((hold) => {
      balance.lockQuantity(hold);
    });

    const expectedTotalLockedInitially = quantityLockedPerHold.times(holds.length);
    const totalLockedInitially = balance.getLockedQuantityTotal(Date.now());
    const expectedQuantityToRemainLocked = expectedTotalLockedInitially.minus(quantityToUnlock);
    const expectedHoldsRemainingOnBalance = quantityToUnlock.dividedToIntegerBy(quantityLockedPerHold);

    // When
    balance.unlockQuantity(quantityToUnlock, Date.now(), undefined, balance.owner);
    const remainingLockedQuantity = balance.getLockedQuantityTotal(Date.now());
    const unexpiredLockedHolds = balance.getUnexpiredLockedHolds(Date.now());

    // Then
    expect(totalLockedInitially.toNumber()).toEqual(expectedTotalLockedInitially.toNumber());
    expect(remainingLockedQuantity.toNumber()).toEqual(expectedQuantityToRemainLocked.toNumber());
    expect(unexpiredLockedHolds.length).toBe(expectedHoldsRemainingOnBalance.toNumber());
  });

  it("should permit identity defined as a lockAuthority to unlock", () => {
    // Given
    const balance = emptyBalance();
    const testQuantity = new BigNumber(10);
    const lockAuthority = asValidUserAlias("client|admin");
    const hold = createHold(TokenInstance.FUNGIBLE_TOKEN_INSTANCE, 0, testQuantity, undefined, lockAuthority);

    balance.addQuantity(testQuantity);
    balance.lockQuantity(hold);

    // When
    const quantityLockedBeforeUnlock = balance.getLockedQuantityTotal(Date.now());

    balance.unlockQuantity(testQuantity, Date.now(), undefined, lockAuthority);

    const quantityLockedAfterUnlock = balance.getLockedQuantityTotal(Date.now());

    // Then
    expect(quantityLockedBeforeUnlock).toEqual(new BigNumber(10));
    expect(quantityLockedAfterUnlock).toEqual(new BigNumber(0));
    expect(balance.owner).not.toEqual(lockAuthority);
  });

  it("should prevent owner from unlocking if a lockAuthority is defined", () => {
    // Given
    const balance = emptyBalance();
    const hold = createHold(
      TokenInstance.FUNGIBLE_TOKEN_INSTANCE,
      0,
      new BigNumber(10),
      undefined,
      "client|admin"
    );

    balance.addQuantity(new BigNumber(10));
    balance.lockQuantity(hold);

    // When
    const error = () => balance.unlockQuantity(new BigNumber(10), Date.now(), undefined, balance.owner);

    const tokenClassKey = TokenClassKey.toStringKey({ ...balance });

    // Then
    expect(error).toThrow(
      `Failed to unlock quantity 10 of Fungible token ${tokenClassKey} ` + `for TokenHold.name = undefined.`
    );
  });

  it("should require a defined calling user to unlock a hold with no lockAuthority", () => {
    // Given
    const balance = emptyBalance();
    const testQuantity = new BigNumber(10);
    const hold = createHold(TokenInstance.FUNGIBLE_TOKEN_INSTANCE, 0, testQuantity);

    balance.addQuantity(testQuantity);
    balance.lockQuantity(hold);

    // When
    const error = () => balance.unlockQuantity(testQuantity, Date.now(), undefined, undefined);

    const tokenClassKey = TokenClassKey.toStringKey({ ...balance });

    // Then
    expect(error).toThrow(
      `Failed to unlock quantity 10 of Fungible token ${tokenClassKey} ` + `for TokenHold.name = undefined.`
    );
  });

  it("should let a token authority unlock regardless of lockAuthority definition", () => {
    // Given
    const balance = emptyBalance();
    const testQuantity = new BigNumber(10);
    const hold = createHold(
      TokenInstance.FUNGIBLE_TOKEN_INSTANCE,
      0,
      testQuantity,
      undefined,
      "client|admin"
    );

    balance.addQuantity(testQuantity);
    balance.lockQuantity(hold);

    const isTokenAuthority = true;
    // When
    const quantityLockedBeforeUnlock = balance.getLockedQuantityTotal(Date.now());

    balance.unlockQuantity(testQuantity, Date.now(), undefined, undefined, isTokenAuthority);

    const quantityLockedAfterUnlock = balance.getLockedQuantityTotal(Date.now());

    // Then
    expect(quantityLockedBeforeUnlock).toEqual(new BigNumber(10));
    expect(quantityLockedAfterUnlock).toEqual(new BigNumber(0));
  });
});

describe("non-fungible", () => {
  it("should add nft instance", () => {
    // Given
    const balance = emptyBalance();

    // When
    balance.addInstance(new BigNumber(1));
    balance.addInstance(new BigNumber(2));

    // Then
    expect(balance.getNftInstanceCount()).toEqual(2);
  });

  it("should keep nft instance ids in numeric order", () => {
    const balance = emptyBalance();

    balance.addInstance(new BigNumber(10));
    balance.addInstance(new BigNumber(2));

    expect(balance.getNftInstanceIds()).toEqual([new BigNumber(2), new BigNumber(10)]);
  });

  it("should fail to add nft instance if instance already exists", () => {
    // Given
    const balance = emptyBalance();

    // When
    balance.addInstance(new BigNumber(1));

    const error = () => balance.addInstance(new BigNumber(1));

    // Then
    expect(error).toThrow("already exists in balance");
  });

  it("should fail to add nft instance if instance id is invalid", () => {
    // Given
    const balance = emptyBalance();

    // When
    balance.addInstance(new BigNumber(1));

    const errorZero = () => balance.addInstance(new BigNumber(0));
    const errorNegative = () => balance.addInstance(new BigNumber(0));
    const errorDecimal = () => balance.addInstance(new BigNumber(0));

    // Then
    expect(errorZero).toThrow("Instance ID must be positive integer");
    expect(errorNegative).toThrow("Instance ID must be positive integer");
    expect(errorDecimal).toThrow("Instance ID must be positive integer");
  });

  it("should remove nft instance", () => {
    // Given
    const balance = emptyBalance();

    // When
    balance.addInstance(new BigNumber(1));
    balance.removeInstance(new BigNumber(1), Date.now(), to);

    // Then
    expect(balance.getNftInstanceCount()).toEqual(0);
  });

  it("should fail to remove nft instance not in balance", () => {
    // Given
    const balance = emptyBalance();

    // When
    const error = () => balance.removeInstance(new BigNumber(1), Date.now(), to);

    // Then
    expect(error).toThrow("not found in balance");
  });

  it("should fail to remove locked nft instance", () => {
    // Given
    const unexpiredHold = createHold(new BigNumber(1), 0);
    const balance = emptyBalance();

    // When
    balance.addInstance(new BigNumber(1));
    balance.lockInstance(unexpiredHold, Date.now());
    const error = () => balance.removeInstance(new BigNumber(1), Date.now(), to);

    // Then
    expect(error).toThrow("is locked");
  });

  it("should keep an nft locked until its vesting start, then allow spending it", () => {
    // Given
    const vestingStart = 1_000_000;
    const vestingHold = new TokenHold({
      createdBy: "client|user1" as UserAlias,
      instanceId: new BigNumber(1),
      quantity: new BigNumber(1),
      created: 1,
      expires: 0,
      vestingPeriodStart: vestingStart
    });
    const balance = emptyBalance();
    balance.addInstance(new BigNumber(1));
    balance.lockInstance(vestingHold, 1);

    // When
    const beforeStart = () => balance.removeInstance(new BigNumber(1), vestingStart - 1, to);
    const spendableAtStart = balance.isInstanceSpendable(new BigNumber(1), vestingStart);

    // Then
    expect(beforeStart).toThrow("is locked");
    expect(spendableAtStart).toBe(true);
    balance.removeInstance(new BigNumber(1), vestingStart, to);
    expect(balance.getNftInstanceIds()).toEqual([]);
  });

  it("should drop an unexpired vesting hold once its instance is removed from the balance", () => {
    // Given
    const vestingStart = 1_000_000;
    const vestingHold = new TokenHold({
      createdBy: "client|user1" as UserAlias,
      instanceId: new BigNumber(1),
      quantity: new BigNumber(1),
      created: 1,
      expires: vestingStart + 1_000,
      vestingPeriodStart: vestingStart
    });
    const balance = emptyBalance();
    balance.addInstance(new BigNumber(1));
    balance.lockInstance(vestingHold, 1);

    // When
    balance.removeInstance(new BigNumber(1), vestingStart, to);

    // Then
    expect(balance.getUnexpiredLockedHolds(vestingStart)).toEqual([]);
  });

  it("should lock instance", () => {
    // Given
    const unexpiredHold = createHold(new BigNumber(1), 0);
    const balance = emptyBalance();

    // When
    balance.addInstance(new BigNumber(1));
    balance.lockInstance(unexpiredHold, Date.now());

    // Then
    expect(balance).toEqual(
      expect.objectContaining({
        lockedHolds: [unexpiredHold]
      })
    );
  });

  it("should fail to lock instance for non-nft instanceId", () => {
    // Given
    const unexpiredHold = createHold(new BigNumber(0), 0);
    const balance = emptyBalance();

    // When
    balance.addQuantity(new BigNumber(0));
    const error = () => balance.lockInstance(unexpiredHold, Date.now());

    // Then
    expect(error).toThrow("Instance ID must be positive integer");
  });

  it("should fail to lock instance not in balance", () => {
    // Given
    const unexpiredHold = createHold(new BigNumber(1), 0);
    const balance = emptyBalance();

    // When
    const error = () => balance.lockInstance(unexpiredHold, Date.now());

    // Then
    expect(error).toThrow("not found in balance");
  });

  it("should fail to lock already locked instance", () => {
    // Given
    const unexpiredHold = createHold(new BigNumber(1), 0);
    const balance = emptyBalance();

    // When
    balance.addInstance(new BigNumber(1));
    balance.lockInstance(unexpiredHold, Date.now());
    const error = () => balance.lockInstance(unexpiredHold, Date.now());

    // Then
    expect(error).toThrow("is locked");
  });

  it("should unlock locked instance", () => {
    // Given
    const unexpiredHold = createHold(new BigNumber(1), 0);
    const balance = emptyBalance();

    // When
    balance.addInstance(new BigNumber(1));
    balance.lockInstance(unexpiredHold, Date.now());
    balance.unlockInstance(new BigNumber(1), undefined, Date.now());

    // Then
    expect(balance).toEqual(
      expect.objectContaining({
        lockedHolds: []
      })
    );
  });

  it("should fail to unlock already unlocked instance", () => {
    // Given
    const balance = emptyBalance();

    // When
    balance.addInstance(new BigNumber(1));
    const error = () => balance.unlockInstance(new BigNumber(1), undefined, Date.now());

    // Then
    expect(error).toThrow("is not locked");
  });

  it("should fail to unlock instance for non-nft instanceId", () => {
    // Given
    const balance = emptyBalance();

    // When
    const error = () => balance.unlockInstance(new BigNumber(0), undefined, Date.now());

    // Then
    expect(error).toThrow("Instance ID must be positive integer");
  });

  it("should find locked hold", () => {
    // Given
    const unexpiredHold = createHold(new BigNumber(1), 0);
    const balance = emptyBalance();

    // When
    balance.addInstance(new BigNumber(1));
    balance.lockInstance(unexpiredHold, Date.now());

    const foundHold = balance.findLockedHold(new BigNumber(1), undefined, Date.now());

    // Then
    expect(foundHold).toEqual(unexpiredHold);
  });

  it("should detect nft instance ids contained in balance", () => {
    // Given
    const balance = emptyBalance();

    // When
    balance.addInstance(new BigNumber(1));

    const containsNft = balance.containsAnyNftInstanceId();

    // Then
    expect(containsNft).toEqual(true);
  });

  it("should be spendable if instance is in balance and free of holds", () => {
    // Given
    const balance = emptyBalance();

    // When
    balance.addInstance(new BigNumber(1));

    const isSpendable = balance.isInstanceSpendable(new BigNumber(1), Date.now());

    // Then
    expect(isSpendable).toEqual(true);
  });

  it("should not be spendable if instance is not in balance", () => {
    // Given
    const balance = emptyBalance();

    // When
    const notInBalance = balance.isInstanceSpendable(new BigNumber(1), Date.now());

    // Then
    expect(notInBalance).toEqual(false);
  });

  it("should not be spendable if instance is locked", () => {
    // Given
    const unexpiredHold = createHold(new BigNumber(1), 0);
    const balance = emptyBalance();

    // When
    balance.addInstance(new BigNumber(1));
    balance.lockInstance(unexpiredHold, Date.now());

    const notInBalance = balance.isInstanceSpendable(new BigNumber(1), Date.now());

    // Then
    expect(notInBalance).toEqual(false);
  });

  it("should get correct instanceIds array from balance", () => {
    // Given
    const balance = emptyBalance();

    // When
    balance.addInstance(new BigNumber(1));
    balance.addInstance(new BigNumber(2));

    const instanceIds = balance.getNftInstanceIds();

    // Then
    expect(instanceIds).toEqual([new BigNumber(1), new BigNumber(2)]);
  });

  it("should clear holds", () => {
    // Given
    const hold6 = createHold(new BigNumber(6), 20);

    const balance = emptyBalance();
    balance.addInstance(new BigNumber(6));
    balance.lockInstance(hold6, Date.now());

    expect(balance).toEqual(
      expect.objectContaining({
        lockedHolds: [hold6]
      })
    );

    // Then
    balance.clearHolds(new BigNumber(6), 100);

    expect(balance).toEqual(
      expect.objectContaining({
        lockedHolds: []
      })
    );
  });
});

describe("locked holds bound", () => {
  it("should reject locking fungible quantity once the active hold count reaches the max", () => {
    // Given
    const balance = emptyBalance();
    balance.addQuantity(new BigNumber(TokenBalance.MAX_LOCKED_HOLDS));

    for (let i = 0; i < TokenBalance.MAX_LOCKED_HOLDS; i++) {
      balance.lockQuantity(createHold(TokenInstance.FUNGIBLE_TOKEN_INSTANCE, 0, new BigNumber(1)));
    }

    // When
    const error = () =>
      balance.lockQuantity(createHold(TokenInstance.FUNGIBLE_TOKEN_INSTANCE, 0, new BigNumber(0)));

    // Then
    expect(error).toThrow(`already has the maximum of ${TokenBalance.MAX_LOCKED_HOLDS} active locked holds`);
  });

  it("should not count fully released vesting holds without expiry toward the max", () => {
    // Given vesting holds that never expire but whose vesting period has started
    const balance = emptyBalance();
    balance.addQuantity(new BigNumber(10));
    const stored = balance as unknown as { lockedHolds: TokenHold[] };
    stored.lockedHolds = Array.from(
      { length: TokenBalance.MAX_LOCKED_HOLDS },
      () =>
        new TokenHold({
          createdBy: "client|user1" as UserAlias,
          instanceId: TokenInstance.FUNGIBLE_TOKEN_INSTANCE,
          quantity: new BigNumber(1),
          created: 1,
          expires: 0,
          vestingPeriodStart: 1
        })
    );
    const hold = new TokenHold({
      createdBy: "client|user1" as UserAlias,
      instanceId: TokenInstance.FUNGIBLE_TOKEN_INSTANCE,
      quantity: new BigNumber(1),
      created: 100,
      expires: 0
    });

    // When
    balance.lockQuantity(hold);

    // Then
    expect(stored.lockedHolds).toEqual([hold]);
  });

  it("should keep a vesting hold without expiry until its vesting period starts", () => {
    // Given
    const hold = new TokenHold({
      createdBy: "client|user1" as UserAlias,
      instanceId: TokenInstance.FUNGIBLE_TOKEN_INSTANCE,
      quantity: new BigNumber(1),
      created: 1,
      expires: 0,
      vestingPeriodStart: 50
    });

    // When & Then
    expect(hold.isExpired(49)).toBe(false);
    expect(hold.getLockedVestingQuantity(49)).toEqual(new BigNumber(1));
    expect(hold.isExpired(50)).toBe(true);
  });

  it("should let a returning NFT be locked again under the name of a stale hold", () => {
    // Given a never-expiring hold left behind when instance 5 moved out of this balance
    const balance = emptyBalance();
    const stored = balance as unknown as { lockedHolds: TokenHold[] };
    stored.lockedHolds = [createHold(new BigNumber(5), 0, undefined, "listing")];

    // When the instance returns and is locked again under the same name
    balance.addInstance(new BigNumber(5));
    balance.lockInstance(createHold(new BigNumber(5), 0, undefined, "listing"), Date.now());

    // Then only the new hold remains
    expect(stored.lockedHolds).toHaveLength(1);
  });

  it("should not count holds on NFT instances the balance no longer contains toward the max", () => {
    // Given
    const balance = emptyBalance();
    balance.addInstance(new BigNumber(1));
    const stored = balance as unknown as { lockedHolds: TokenHold[] };
    stored.lockedHolds = Array.from({ length: TokenBalance.MAX_LOCKED_HOLDS }, (_, i) =>
      createHold(new BigNumber(1000 + i), 0)
    );

    // When
    balance.lockInstance(createHold(new BigNumber(1), 0), Date.now());

    // Then
    expect(stored.lockedHolds).toHaveLength(1);
  });

  it("should reject locking an NFT instance once the active hold count reaches the max", () => {
    // Given
    const balance = emptyBalance();

    for (let i = 1; i <= TokenBalance.MAX_LOCKED_HOLDS + 1; i++) {
      balance.addInstance(new BigNumber(i));
    }
    for (let i = 1; i <= TokenBalance.MAX_LOCKED_HOLDS; i++) {
      balance.lockInstance(createHold(new BigNumber(i), 0), Date.now());
    }

    // When
    const error = () =>
      balance.lockInstance(createHold(new BigNumber(TokenBalance.MAX_LOCKED_HOLDS + 1), 0), Date.now());

    // Then
    expect(error).toThrow(`already has the maximum of ${TokenBalance.MAX_LOCKED_HOLDS} active locked holds`);
  });
});

describe("vesting hold locked quantity", () => {
  function vestingHold(quantity: BigNumber, vestingPeriodStart: number, expires: number): TokenHold {
    return new TokenHold({
      createdBy: "client|user1" as UserAlias,
      instanceId: new BigNumber(0),
      quantity,
      created: 1,
      expires,
      vestingPeriodStart
    });
  }

  it("should not round the locked quantity below its exact value", () => {
    // Given
    // Elapsed 2 of a 3ms vesting period leaves exactly one third of the quantity locked.
    const hold = vestingHold(new BigNumber(1), 0, 3);

    // When
    const locked = hold.getLockedVestingQuantity(2);

    // Then
    expect(locked.times(3).isGreaterThanOrEqualTo(1)).toBe(true);
  });

  it("should not return a negative locked quantity for small high-precision allocations", () => {
    // Given
    // Elapsed 6 of a 7ms vesting period on a tiny allocation rounds the vested share above
    // the full quantity under naive 20-place division, which would make locked negative.
    const hold = vestingHold(new BigNumber("0.000000000000000000007"), 0, 7);

    // When
    const locked = hold.getLockedVestingQuantity(6);

    // Then
    expect(locked.isNegative()).toBe(false);
    expect(locked.isEqualTo("0.000000000000000000001")).toBe(true);
  });
});

describe("TokenHold vesting endpoint validation", () => {
  function vestingHold(expires: number, vestingPeriodStart: number): TokenHold {
    return new TokenHold({
      createdBy: "client|user1" as UserAlias,
      instanceId: new BigNumber(0),
      quantity: new BigNumber(1),
      created: 1,
      expires,
      vestingPeriodStart
    });
  }

  it("should reject an expires earlier than vestingPeriodStart", async () => {
    // Given
    const hold = vestingHold(999, 1_000);

    // When
    const errors = await validate(hold);

    // Then
    expect(errors).not.toEqual([]);
  });

  it("should allow an expires at or after vestingPeriodStart", async () => {
    // Given
    const hold = vestingHold(1_000, 1_000);

    // When
    const errors = await validate(hold);

    // Then
    expect(errors).toEqual([]);
  });

  it("should allow a zero expires as the never-expiring sentinel on a vesting hold", async () => {
    // Given
    const hold = vestingHold(0, 1_000);

    // When
    const errors = await validate(hold);

    // Then
    expect(errors).toEqual([]);
  });
});

describe("legacy state compatibility", () => {
  it("should pass strict validation for balances with legacy inUseHolds in world state", async () => {
    // Given - balance JSON as written to chain before the use/release feature was removed
    const storedBalance = {
      owner: "client|user1",
      collection: "test-collection",
      category: "test-category",
      type: "test-type",
      additionalKey: "test-additional-key",
      quantity: "1",
      instanceIds: ["1"],
      lockedHolds: [],
      inUseHolds: [
        {
          createdBy: "client|user1",
          instanceId: "1",
          quantity: "1",
          created: 1,
          expires: 0
        }
      ]
    };

    const balance = TokenBalance.deserialize(TokenBalance, storedBalance);

    // When
    const errors = await validate(balance, STRICT_VALIDATION_OPTIONS);

    // Then
    expect(errors).toEqual([]);
  });

  it("should drop unknown legacy fields when deserializing a TokenBalance", () => {
    // Given - stored balance JSON with fields removed from TokenBalance
    const storedBalance = {
      owner: "client|user1",
      collection: "test-collection",
      category: "test-category",
      type: "test-type",
      additionalKey: "test-additional-key",
      quantity: "10",
      quantityLocked: "5",
      quantityInUse: "2"
    };

    // When
    const balance = TokenBalance.deserialize(TokenBalance, storedBalance);

    // Then
    expect(balance).toBeInstanceOf(TokenBalance);
    expect(balance).not.toHaveProperty("quantityLocked");
    expect(balance).not.toHaveProperty("quantityInUse");
    expect(balance.getQuantityTotal()).toEqual(new BigNumber("10"));
  });

  it("should build TokenBalanceWithMetadata from a balance with unknown legacy fields", async () => {
    // Given - stored balance JSON with fields removed before the SDK was open-sourced
    const storedBalance = {
      owner: "client|user1",
      collection: "test-collection",
      category: "test-category",
      type: "test-type",
      additionalKey: "test-additional-key",
      quantity: "10",
      quantityLocked: "5",
      quantityInUse: "2"
    };

    const balance = TokenBalance.deserialize(TokenBalance, storedBalance);
    const token = plainToInstance(TokenClass, {});

    // When
    const dto = await createValidDTO(TokenBalanceWithMetadata, { balance, token }).catch((e) => e);

    // Then
    expect(dto).toBeInstanceOf(TokenBalanceWithMetadata);
  });

  it("should build FetchBalancesWithPaginationResponse from balances with unknown legacy fields", async () => {
    // Given
    const storedBalance = {
      owner: "client|user1",
      collection: "test-collection",
      category: "test-category",
      type: "test-type",
      additionalKey: "test-additional-key",
      quantity: "10",
      quantityLocked: "5",
      quantityInUse: "2"
    };

    const balance = TokenBalance.deserialize(TokenBalance, storedBalance);

    // When
    const dto = await createValidDTO(FetchBalancesWithPaginationResponse, {
      results: [balance],
      nextPageBookmark: ""
    }).catch((e) => e);

    // Then
    expect(dto).toBeInstanceOf(FetchBalancesWithPaginationResponse);
  });
});

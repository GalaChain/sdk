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
  GalaChainResponse,
  TokenHold,
  TokenQuantityNotUnlockedError,
  UnlockTokenDto,
  createValidSubmitDTO
} from "@gala-chain/api";
import { fixture, users, writesMap } from "@gala-chain/test";
import BigNumber from "bignumber.js";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { currency, nft } from "../testdata/index";
import { InvalidDecimalError } from "../token";
import { MissingLockError, NonFungibleUnlockQuantityError, UnlockForbiddenUserError } from "./LockError";
import { unlockToken } from "./unlockToken";

describe("UnlockToken", () => {
  test(`UnlockToken removes a "lock" hold from a user's GalaChainTokenBalance`, async () => {
    // Given
    const nftInstance = nft.tokenInstance1();
    const nftInstanceKey = nft.tokenInstance1Key();
    const nftClass = nft.tokenClass();

    const balanceNoLockedHolds = nft.tokenBalance();
    expect(balanceNoLockedHolds.getNftInstanceIds()).toContainEqual(nftInstance.instance);

    const balanceWithLockedHold = balanceNoLockedHolds.copy();
    balanceWithLockedHold.lockInstance(
      new TokenHold({
        createdBy: users.testUser1.identityKey,
        instanceId: nftInstance.instance,
        quantity: new BigNumber("1"),
        created: 1,
        expires: 0
      }),
      1
    );

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.testUser1)
      .savedState(nftClass, nftInstance, balanceWithLockedHold);

    const dto = await createValidSubmitDTO(UnlockTokenDto, { tokenInstance: nftInstanceKey })
      .withOperation("asset-channel_basic-asset_GalaChainToken:UnlockToken")
      .signed(users.testUser1.privateKey);

    // When
    const response = await contract.UnlockToken(ctx, dto);

    // Then
    expect(response).toEqual(GalaChainResponse.Success(balanceNoLockedHolds));
    expect(getWrites()).toEqual(writesMap(balanceNoLockedHolds));
  });

  test("NFT unlocks for Token Authority", async () => {
    // Given
    const nftInstance = nft.tokenInstance1();
    const nftInstanceKey = nft.tokenInstance1Key();
    const nftClass = nft.tokenClass();

    const balanceNoLockedHolds = nft.tokenBalance();
    expect(balanceNoLockedHolds.getNftInstanceIds()).toContainEqual(nftInstance.instance);

    const balanceWithLockedHold = balanceNoLockedHolds.copy();
    balanceWithLockedHold.lockInstance(
      new TokenHold({
        createdBy: users.testUser1.identityKey,
        instanceId: nftInstance.instance,
        quantity: new BigNumber("1"),
        created: 1,
        expires: 0
      }),
      1
    );

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.admin)
      .savedState(nftClass, nftInstance, balanceWithLockedHold);

    const dto = await createValidSubmitDTO(UnlockTokenDto, { tokenInstance: nftInstanceKey })
      .withOperation("asset-channel_basic-asset_GalaChainToken:UnlockToken")
      .signed(users.admin.privateKey);

    expect(balanceWithLockedHold.getUnexpiredLockedHolds(0)[0].createdBy).toEqual(
      users.testUser1.identityKey
    );
    expect(users.admin.identityKey).not.toEqual(users.testUser1.identityKey);
    expect(nftClass.authorities).toContain(users.admin.identityKey);

    // When
    const response = await contract.UnlockToken(ctx, dto);

    // Then
    expect(response).toEqual(GalaChainResponse.Success(balanceNoLockedHolds));
    expect(getWrites()).toEqual(writesMap(balanceNoLockedHolds));
  });

  test("NFT unlocks for Token Authority with named locked hold", async () => {
    // Given
    const nftInstance = nft.tokenInstance1();
    const nftInstanceKey = nft.tokenInstance1Key();
    const nftClass = nft.tokenClass();
    const lockedHoldName = "some test locked hold name";

    const balanceNoLockedHolds = nft.tokenBalance();
    expect(balanceNoLockedHolds.getNftInstanceIds()).toContainEqual(nftInstance.instance);

    const balanceWithLockedHold = balanceNoLockedHolds.copy();
    balanceWithLockedHold.lockInstance(
      new TokenHold({
        createdBy: users.testUser1.identityKey,
        instanceId: nftInstance.instance,
        quantity: new BigNumber("1"),
        created: 1,
        expires: 0,
        name: lockedHoldName
      }),
      1
    );

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.admin)
      .savedState(nftClass, nftInstance, balanceWithLockedHold);

    const dto = await createValidSubmitDTO(UnlockTokenDto, {
      tokenInstance: nftInstanceKey,
      lockedHoldName: lockedHoldName
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:UnlockToken")
      .signed(users.admin.privateKey);

    // When
    const response = await contract.UnlockToken(ctx, dto);

    // Then
    expect(response).toEqual(GalaChainResponse.Success(balanceNoLockedHolds));
    expect(getWrites()).toEqual(writesMap(balanceNoLockedHolds));
  });

  test("NFT unlock does not use the token authority bypass when the caller opts out", async () => {
    // Given
    const nftInstance = nft.tokenInstance1();
    const balanceWithLockedHold = nft.tokenBalance().copy();
    balanceWithLockedHold.lockInstance(
      new TokenHold({
        createdBy: users.testUser1.identityKey,
        instanceId: nftInstance.instance,
        quantity: new BigNumber("1"),
        created: 1,
        expires: 0,
        name: "foreign hold"
      }),
      1
    );

    const { ctx } = fixture(GalaChainTokenContract)
      .callingUser(users.admin)
      .savedState(nft.tokenClass(), nftInstance, balanceWithLockedHold);

    // When
    const unlock = unlockToken(ctx, {
      tokenInstanceKey: nft.tokenInstance1Key(),
      name: "foreign hold",
      quantity: new BigNumber("1"),
      owner: balanceWithLockedHold.owner,
      useTokenAuthority: false
    });

    // Then
    await expect(unlock).rejects.toBeInstanceOf(UnlockForbiddenUserError);
  });

  test("Fungible unlocks for Token Authority", async () => {
    // Given
    const currencyInstance = currency.tokenInstance();
    const currencyInstanceKey = currency.tokenInstanceKey();
    const currencyClass = currency.tokenClass();
    const balanceNoLockedHolds = currency.tokenBalance();

    const testLockedHoldName = "some test locked hold name";

    const balanceWithLockedHold = balanceNoLockedHolds.copy();
    balanceWithLockedHold.lockQuantity(
      new TokenHold({
        createdBy: users.testUser1.identityKey,
        lockAuthority: users.testUser1.identityKey,
        instanceId: currencyInstance.instance,
        quantity: new BigNumber("1"),
        created: 1,
        expires: 0,
        name: testLockedHoldName
      })
    );

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.admin)
      .savedState(currencyClass, currencyInstance, balanceWithLockedHold);

    const dto = await createValidSubmitDTO(UnlockTokenDto, {
      tokenInstance: currencyInstanceKey,
      quantity: new BigNumber("1"),
      lockedHoldName: testLockedHoldName,
      owner: users.testUser1.identityKey
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:UnlockToken")
      .signed(users.admin.privateKey);

    // When
    const response = await contract.UnlockToken(ctx, dto);

    // Then
    expect(response).toEqual(GalaChainResponse.Success(balanceNoLockedHolds));
    expect(getWrites()).toEqual(writesMap(balanceNoLockedHolds));
  });

  test("rejects a fungible unlock quantity with more decimals than the token class allows", async () => {
    // Given
    const currencyInstance = currency.tokenInstance();
    const currencyInstanceKey = currency.tokenInstanceKey();
    const currencyClass = currency.tokenClass();
    const balanceNoLockedHolds = currency.tokenBalance();

    const testLockedHoldName = "some test locked hold name";

    const balanceWithLockedHold = balanceNoLockedHolds.copy();
    balanceWithLockedHold.lockQuantity(
      new TokenHold({
        createdBy: users.testUser1.identityKey,
        lockAuthority: users.testUser1.identityKey,
        instanceId: currencyInstance.instance,
        quantity: new BigNumber("1"),
        created: 1,
        expires: 0,
        name: testLockedHoldName
      })
    );

    const overPrecisionQuantity = new BigNumber("0.00000000001"); // 11 decimals, class allows 10
    expect(overPrecisionQuantity.decimalPlaces()).toBeGreaterThan(currencyClass.decimals);

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.admin)
      .savedState(currencyClass, currencyInstance, balanceWithLockedHold);

    const dto = await createValidSubmitDTO(UnlockTokenDto, {
      tokenInstance: currencyInstanceKey,
      quantity: overPrecisionQuantity,
      lockedHoldName: testLockedHoldName,
      owner: users.testUser1.identityKey
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:UnlockToken")
      .signed(users.admin.privateKey);

    // When
    const response = await contract.UnlockToken(ctx, dto);

    // Then
    expect(response).toEqual(
      GalaChainResponse.Error(new InvalidDecimalError(overPrecisionQuantity, currencyClass.decimals))
    );
    expect(getWrites()).toEqual({});
  });

  test("prevents users.attacker's attempt to unlock owner's token", async () => {
    /* UnlockToken appears to allow malicious users to unlock any token - no owner check.
            implemented business logic for authorization:
              you are the owner on the balance. you can remove the hold.
              you are the creator of the token hold. you can remove the hold.
              you are a token authority on the TokenClass of the NFT. you can remove the hold.
              you are a bridge authority of a bridge for the TokenClass. You can remove the hold.
              otherwise you can't remove the hold.
        */

    // Given
    const nftInstance = nft.tokenInstance1();
    const nftInstanceKey = nft.tokenInstance1Key();
    const nftClass = nft.tokenClass();

    const ownerBalance = nft.tokenBalance();
    expect(ownerBalance.getNftInstanceIds()).toContainEqual(nftInstance.instance);
    ownerBalance.lockInstance(
      new TokenHold({
        createdBy: users.testUser1.identityKey,
        instanceId: nftInstance.instance,
        quantity: new BigNumber("1"),
        created: 1,
        expires: 0
      }),
      1
    );

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.attacker)
      .savedState(nftClass, nftInstance, ownerBalance);

    const dto = await createValidSubmitDTO(UnlockTokenDto, { tokenInstance: nftInstanceKey })
      .withOperation("asset-channel_basic-asset_GalaChainToken:UnlockToken")
      .signed(users.attacker.privateKey);

    // When
    const response = await contract.UnlockToken(ctx, dto); // handled by @GalaTransaction decorator which is mocked out

    // Then
    expect(response).toEqual(
      GalaChainResponse.Error(
        new UnlockForbiddenUserError(users.attacker.identityKey, nftInstanceKey.toStringKey())
      )
    );
    expect(getWrites()).toEqual({});
  });

  test("rejects an NFT unlock when the requested name does not match a still-active hold", async () => {
    // Given
    const nftInstance = nft.tokenInstance1();
    const nftInstanceKey = nft.tokenInstance1Key();
    const nftClass = nft.tokenClass();
    const lockedHoldName = "some test locked hold name";

    const balanceWithLockedHold = nft.tokenBalance();
    expect(balanceWithLockedHold.getNftInstanceIds()).toContainEqual(nftInstance.instance);
    balanceWithLockedHold.lockInstance(
      new TokenHold({
        createdBy: users.testUser1.identityKey,
        instanceId: nftInstance.instance,
        quantity: new BigNumber("1"),
        created: 1,
        expires: 0,
        name: lockedHoldName
      }),
      1
    );

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.testUser1)
      .savedState(nftClass, nftInstance, balanceWithLockedHold);

    const dto = await createValidSubmitDTO(UnlockTokenDto, {
      tokenInstance: nftInstanceKey,
      lockedHoldName: "a different name"
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:UnlockToken")
      .signed(users.testUser1.privateKey);

    // When
    const response = await contract.UnlockToken(ctx, dto);

    // Then
    expect(response).toEqual(
      GalaChainResponse.Error(new MissingLockError(nftInstance.instance, "a different name"))
    );
    expect(getWrites()).toEqual({});
  });

  test("rejects an NFT default unlock when a named hold still locks the instance", async () => {
    // Given
    const nftInstance = nft.tokenInstance1();
    const nftInstanceKey = nft.tokenInstance1Key();
    const nftClass = nft.tokenClass();
    const lockedHoldName = "some test locked hold name";

    const balanceWithLockedHold = nft.tokenBalance();
    balanceWithLockedHold.lockInstance(
      new TokenHold({
        createdBy: users.testUser1.identityKey,
        instanceId: nftInstance.instance,
        quantity: new BigNumber("1"),
        created: 1,
        expires: 0,
        name: lockedHoldName
      }),
      1
    );

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.testUser1)
      .savedState(nftClass, nftInstance, balanceWithLockedHold);

    const dto = await createValidSubmitDTO(UnlockTokenDto, { tokenInstance: nftInstanceKey })
      .withOperation("asset-channel_basic-asset_GalaChainToken:UnlockToken")
      .signed(users.testUser1.privateKey);

    // When
    const response = await contract.UnlockToken(ctx, dto);

    // Then
    expect(response).toEqual(GalaChainResponse.Error(new MissingLockError(nftInstance.instance, undefined)));
    expect(getWrites()).toEqual({});
  });

  test("rejects an NFT class key with instance 0 from the fungible unlock path", async () => {
    // Given
    const nftClass = nft.tokenClass();
    const nftInstanceZeroKey = nft.tokenInstance1Key((plain) => ({
      ...plain,
      instance: new BigNumber(0)
    }));

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.testUser1)
      .savedState(nftClass);

    const dto = await createValidSubmitDTO(UnlockTokenDto, {
      tokenInstance: nftInstanceZeroKey,
      quantity: new BigNumber("1")
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:UnlockToken")
      .signed(users.testUser1.privateKey);

    // When
    const response = await contract.UnlockToken(ctx, dto);

    // Then
    expect(response).toEqual(
      GalaChainResponse.Error(new NonFungibleUnlockQuantityError(nftInstanceZeroKey.toStringKey()))
    );
    expect(getWrites()).toEqual({});
  });

  test("lets the lock authority cancel an NFT vesting hold before its vesting start", async () => {
    // Given
    const nftInstance = nft.tokenInstance1();
    const nftInstanceKey = nft.tokenInstance1Key();
    const nftClass = nft.tokenClass();
    const vestingPeriodStart = 9_999_999_999_999; // far in the future: vesting has not started

    const balanceNoLockedHolds = nft.tokenBalance();
    const balanceWithLockedHold = balanceNoLockedHolds.copy();
    balanceWithLockedHold.lockInstance(
      new TokenHold({
        createdBy: users.testUser1.identityKey,
        lockAuthority: users.testUser1.identityKey,
        instanceId: nftInstance.instance,
        quantity: new BigNumber("1"),
        created: 1,
        expires: 0,
        vestingPeriodStart
      }),
      1
    );

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.testUser1)
      .savedState(nftClass, nftInstance, balanceWithLockedHold);

    const dto = await createValidSubmitDTO(UnlockTokenDto, { tokenInstance: nftInstanceKey })
      .withOperation("asset-channel_basic-asset_GalaChainToken:UnlockToken")
      .signed(users.testUser1.privateKey);

    // When
    const response = await contract.UnlockToken(ctx, dto);

    // Then: the lock authority cancels the hold even though vestingPeriodStart has not been reached
    expect(response).toEqual(GalaChainResponse.Success(balanceNoLockedHolds));
    expect(getWrites()).toEqual(writesMap(balanceNoLockedHolds));
  });

  test("keeps a fungible vesting hold locked for the token authority before its vesting start", async () => {
    // Given
    const currencyInstance = currency.tokenInstance();
    const currencyInstanceKey = currency.tokenInstanceKey();
    const currencyClass = currency.tokenClass();
    const balanceNoLockedHolds = currency.tokenBalance();
    const vestingPeriodStart = 9_999_999_999_999; // far in the future: vesting has not started
    const testLockedHoldName = "vesting hold";

    const balanceWithLockedHold = balanceNoLockedHolds.copy();
    balanceWithLockedHold.lockQuantity(
      new TokenHold({
        createdBy: users.testUser1.identityKey,
        instanceId: currencyInstance.instance,
        quantity: new BigNumber("1"),
        created: 1,
        expires: 0,
        name: testLockedHoldName,
        vestingPeriodStart
      })
    );

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .registeredUsers(users.admin)
      .savedState(currencyClass, currencyInstance, balanceWithLockedHold);

    const dto = await createValidSubmitDTO(UnlockTokenDto, {
      tokenInstance: currencyInstanceKey,
      quantity: new BigNumber("1"),
      lockedHoldName: testLockedHoldName,
      owner: users.testUser1.identityKey
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:UnlockToken")
      .signed(users.admin.privateKey);

    // When
    const response = await contract.UnlockToken(ctx, dto);

    // Then: vesting holds are always skipped, so even the token authority cannot unlock it early
    expect(response).toEqual(
      GalaChainResponse.Error(
        new TokenQuantityNotUnlockedError(
          balanceWithLockedHold.owner,
          balanceWithLockedHold,
          new BigNumber("1"),
          testLockedHoldName
        )
      )
    );
    expect(getWrites()).toEqual({});
  });
});

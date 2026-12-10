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
  ChainKey,
  ChainObject,
  FeeAuthorization,
  FeeAuthorizationDto,
  FeeAuthorizationResDto,
  FeePendingBalance,
  FeeProperties,
  FeePropertiesDto,
  FeeVerificationDto,
  GalaChainResponse,
  GalaChainResponseType,
  TokenBalance,
  TokenClass,
  TokenInstance,
  UP_INDEX_KEY,
  UserProfile,
  UserRole,
  asValidUserAlias,
  asValidUserRef,
  createValidChainObject,
  createValidDTO,
  createValidSubmitDTO
} from "@gala-chain/api";
import { fixture, randomUser, users } from "@gala-chain/test";
import BigNumber from "bignumber.js";
import { IsNotEmpty, IsString } from "class-validator";

import { RotatedKeyRecord } from "../services/RotatedKeyRecord";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { currency } from "../testdata/index";
import { txUnixTimeToDateIndexKeys } from "../utils";

// todo: temporarily defining this here, because .savedState() fails with:
// `getCompositeKey failed because of no INDEX_KEY on {"publicKey":"<value>"}
// PublicKey does not define INDEX_KEY on the class in @galachain/common-api,
// nor ChainKeys, so our fixture / mocks are not setup yet to mock these as savedState.
// see mockDirectState added to fixture... needs a way to intuit the key still.
class TestPublicKey extends ChainObject {
  public static INDEX_KEY = "GCPK";

  @ChainKey({ position: 0 })
  public userId: string;

  @IsString()
  @IsNotEmpty()
  public publicKey: string;
}

describe("creditFeeBalance", () => {
  it("should record fee authorizations to a FeePendingBalance", async () => {
    // Given
    const currencyInstance: TokenInstance = currency.tokenInstance();
    const currencyClass: TokenClass = currency.tokenClass();
    const userBalance: TokenBalance = currency.tokenBalance();
    const authorizedFeeQuantity = new BigNumber("100");

    const feeAuthority = randomUser("client|fee-authority", [UserRole.CURATOR]);

    const authDto = await createValidSubmitDTO(FeeAuthorizationDto, {
      authority: feeAuthority.identityKey,
      quantity: authorizedFeeQuantity,
      signerPublicKey: feeAuthority.publicKey
    });
    authDto.sign(feeAuthority.privateKey, true);

    const savedPublicKey = new TestPublicKey();
    savedPublicKey.publicKey = feeAuthority.publicKey;
    savedPublicKey.userId = feeAuthority.identityKey;

    const priorTimeStamp = 1693003573844;

    const { year, month, day } = txUnixTimeToDateIndexKeys(priorTimeStamp);
    const txId = "testTxId";

    const feeAuth = await createValidChainObject(FeeAuthorization, {
      authority: feeAuthority.identityKey,
      year,
      month,
      day,
      quantity: authorizedFeeQuantity,
      txId: txId
    });

    const { ctx, contract } = fixture(GalaChainTokenContract)
      .caClientIdentity("client|admin", "CuratorOrg")
      .registeredUsers(users.testUser1, feeAuthority)
      .savedState(currencyInstance, currencyClass, userBalance, feeAuth, savedPublicKey);

    const feeAuthorizationKey = FeeAuthorization.getStringKeyFromParts([
      users.testUser1.identityKey,
      year,
      month,
      day,
      txId
    ]);

    const verificationDto = await createValidSubmitDTO(FeeVerificationDto, {
      authorization: authDto.serialize(),
      authority: feeAuthority.identityKey,
      created: priorTimeStamp,
      txId: txId,
      quantity: authorizedFeeQuantity,
      feeAuthorizationKey: feeAuthorizationKey
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:CreditFeeBalance")
      .signed(feeAuthority.privateKey);

    // When
    const response = await contract.CreditFeeBalance(ctx, verificationDto);

    // Then
    const resDto = await createValidDTO(FeeAuthorizationResDto, {
      authority: feeAuthority.identityKey,
      authorization: authDto.serialize(),
      created: ctx.txUnixTime,
      txId: ctx.stub.getTxID(),
      quantity: authorizedFeeQuantity,
      feeAuthorizationKey: feeAuthorizationKey
    });

    expect(response).toEqual(GalaChainResponse.Success(resDto));

    const replayDto = await createValidSubmitDTO(FeeVerificationDto, {
      authorization: authDto.serialize(),
      authority: feeAuthority.identityKey,
      created: priorTimeStamp,
      txId: txId,
      quantity: authorizedFeeQuantity,
      feeAuthorizationKey: feeAuthorizationKey,
      uniqueKey: "replayed-fee-authorization"
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:CreditFeeBalance")
      .signed(feeAuthority.privateKey);

    const replay = await contract.CreditFeeBalance(ctx, replayDto);

    const replayResponse = replay as { Status: GalaChainResponseType; Message?: string };
    expect(replayResponse.Status).toEqual(GalaChainResponseType.Error);
    expect(replayResponse.Message).toContain(authDto.uniqueKey);
  });

  it("credits the pending balance under the resolved authority alias", async () => {
    // Given
    const authorizedFeeQuantity = new BigNumber("100");
    const feeAuthority = randomUser("client|fee-authority", [UserRole.CURATOR]);

    const authDto = await createValidSubmitDTO(FeeAuthorizationDto, {
      authority: asValidUserRef(`eth|${feeAuthority.ethAddress}`),
      quantity: authorizedFeeQuantity,
      signerPublicKey: feeAuthority.publicKey
    });
    authDto.sign(feeAuthority.privateKey, true);

    const savedPublicKey = new TestPublicKey();
    savedPublicKey.publicKey = feeAuthority.publicKey;
    savedPublicKey.userId = feeAuthority.identityKey;

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .caClientIdentity("client|admin", "CuratorOrg")
      .registeredUsers(feeAuthority)
      .savedState(savedPublicKey);

    const verificationDto = await createValidSubmitDTO(FeeVerificationDto, {
      authorization: authDto.serialize(),
      authority: asValidUserRef(`eth|${feeAuthority.ethAddress}`),
      created: 1,
      txId: "tx-1",
      quantity: authorizedFeeQuantity,
      feeAuthorizationKey: "outer-key-1"
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:CreditFeeBalance")
      .signed(feeAuthority.privateKey);

    // When
    const response = await contract.CreditFeeBalance(ctx, verificationDto);

    // Then
    const resDto = await createValidDTO(FeeAuthorizationResDto, {
      authority: feeAuthority.identityKey,
      authorization: authDto.serialize(),
      created: ctx.txUnixTime,
      txId: ctx.stub.getTxID(),
      quantity: authorizedFeeQuantity,
      feeAuthorizationKey: "outer-key-1"
    });
    expect(response).toEqual(GalaChainResponse.Success(resDto));

    const pendingKey = ChainObject.getCompositeKeyFromParts(FeePendingBalance.INDEX_KEY, [
      feeAuthority.identityKey
    ]);
    expect(getWrites()).toHaveProperty(pendingKey);
  });

  it("rejects the same signed authorization under a new key", async () => {
    const authorizedFeeQuantity = new BigNumber("100");
    const feeAuthority = randomUser("client|fee-authority", [UserRole.CURATOR]);
    const authDto = await createValidSubmitDTO(FeeAuthorizationDto, {
      authority: feeAuthority.identityKey,
      quantity: authorizedFeeQuantity,
      signerPublicKey: feeAuthority.publicKey
    });
    authDto.sign(feeAuthority.privateKey, true);

    const savedPublicKey = new TestPublicKey();
    savedPublicKey.publicKey = feeAuthority.publicKey;
    savedPublicKey.userId = feeAuthority.identityKey;

    const { ctx, contract } = fixture(GalaChainTokenContract)
      .caClientIdentity("client|admin", "CuratorOrg")
      .registeredUsers(feeAuthority)
      .savedState(savedPublicKey);

    const first = await createValidSubmitDTO(FeeVerificationDto, {
      authorization: authDto.serialize(),
      authority: feeAuthority.identityKey,
      created: 1,
      txId: "tx-1",
      quantity: authorizedFeeQuantity,
      feeAuthorizationKey: "outer-key-1"
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:CreditFeeBalance")
      .signed(feeAuthority.privateKey);
    const second = await createValidSubmitDTO(FeeVerificationDto, {
      authorization: authDto.serialize(),
      authority: feeAuthority.identityKey,
      created: 1,
      txId: "tx-1",
      quantity: authorizedFeeQuantity,
      feeAuthorizationKey: "outer-key-2",
      uniqueKey: "verification-2"
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:CreditFeeBalance")
      .signed(feeAuthority.privateKey);

    const firstResponse = (await contract.CreditFeeBalance(ctx, first)) as {
      Status: GalaChainResponseType;
    };
    expect(firstResponse.Status).toEqual(GalaChainResponseType.Success);
    const replay = (await contract.CreditFeeBalance(ctx, second)) as {
      Status: GalaChainResponseType;
      Message?: string;
    };
    expect(replay.Status).toEqual(GalaChainResponseType.Error);
    expect(replay.Message).toContain(authDto.uniqueKey);
  });

  it("credits independent authorizations that share a caller-local key", async () => {
    // Given two separate authorities that each sign an authorization with the same key
    const authorizedFeeQuantity = new BigNumber("100");
    const alice = randomUser("client|alice-authority", [UserRole.CURATOR]);
    const bob = randomUser("client|bob-authority", [UserRole.CURATOR]);

    const buildAuth = async (user: typeof alice) => {
      const authDto = await createValidSubmitDTO(FeeAuthorizationDto, {
        authority: user.identityKey,
        quantity: authorizedFeeQuantity,
        signerPublicKey: user.publicKey,
        uniqueKey: "shared-authorization-key"
      });
      authDto.sign(user.privateKey, true);
      return authDto;
    };

    const buildPublicKey = (user: typeof alice) => {
      const pk = new TestPublicKey();
      pk.publicKey = user.publicKey;
      pk.userId = user.identityKey;
      return pk;
    };

    const aliceAuth = await buildAuth(alice);
    const bobAuth = await buildAuth(bob);

    const { ctx, contract } = fixture(GalaChainTokenContract)
      .caClientIdentity("client|admin", "CuratorOrg")
      .registeredUsers(alice, bob)
      .savedState(buildPublicKey(alice), buildPublicKey(bob));

    const buildVerification = async (
      user: typeof alice,
      auth: FeeAuthorizationDto,
      feeKey: string,
      outerKey: string
    ) =>
      createValidSubmitDTO(FeeVerificationDto, {
        authorization: auth.serialize(),
        authority: user.identityKey,
        created: 1,
        txId: "tx-1",
        quantity: authorizedFeeQuantity,
        feeAuthorizationKey: feeKey,
        uniqueKey: outerKey
      })
        .withOperation("asset-channel_basic-asset_GalaChainToken:CreditFeeBalance")
        .signed(user.privateKey);

    // When both authorities credit their fee under the same signed key
    const aliceResponse = (await contract.CreditFeeBalance(
      ctx,
      await buildVerification(alice, aliceAuth, "alice-reference", "credit-alice")
    )) as { Status: GalaChainResponseType };
    const bobResponse = (await contract.CreditFeeBalance(
      ctx,
      await buildVerification(bob, bobAuth, "bob-reference", "credit-bob")
    )) as { Status: GalaChainResponseType };

    // Then both succeed because the reservation is scoped to each authority
    expect(aliceResponse.Status).toEqual(GalaChainResponseType.Success);
    expect(bobResponse.Status).toEqual(GalaChainResponseType.Success);
  });

  it("credits an authorization bound to the executing channel", async () => {
    // Given an authorization allocated to the channel where the credit runs
    const authorizedFeeQuantity = new BigNumber("100");
    const feeAuthority = randomUser("client|fee-authority", [UserRole.CURATOR]);

    const authDto = await createValidSubmitDTO(FeeAuthorizationDto, {
      authority: feeAuthority.identityKey,
      quantity: authorizedFeeQuantity,
      destinationChannel: "asset-channel",
      signerPublicKey: feeAuthority.publicKey
    });
    authDto.sign(feeAuthority.privateKey, true);

    const savedPublicKey = new TestPublicKey();
    savedPublicKey.publicKey = feeAuthority.publicKey;
    savedPublicKey.userId = feeAuthority.identityKey;

    const { ctx, contract } = fixture(GalaChainTokenContract)
      .caClientIdentity("client|admin", "CuratorOrg")
      .registeredUsers(feeAuthority)
      .savedState(savedPublicKey);

    const verificationDto = await createValidSubmitDTO(FeeVerificationDto, {
      authorization: authDto.serialize(),
      authority: feeAuthority.identityKey,
      created: 1,
      txId: "tx-1",
      quantity: authorizedFeeQuantity,
      feeAuthorizationKey: "outer-key-1"
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:CreditFeeBalance")
      .signed(feeAuthority.privateKey);

    // When
    const response = (await contract.CreditFeeBalance(ctx, verificationDto)) as {
      Status: GalaChainResponseType;
    };

    // Then
    expect(response.Status).toEqual(GalaChainResponseType.Success);
  });

  it("rejects crediting an authorization bound to a different channel", async () => {
    // Given an authorization allocated to a channel other than the one executing the credit
    const authorizedFeeQuantity = new BigNumber("100");
    const feeAuthority = randomUser("client|fee-authority", [UserRole.CURATOR]);

    const authDto = await createValidSubmitDTO(FeeAuthorizationDto, {
      authority: feeAuthority.identityKey,
      quantity: authorizedFeeQuantity,
      destinationChannel: "other-channel",
      signerPublicKey: feeAuthority.publicKey
    });
    authDto.sign(feeAuthority.privateKey, true);

    const savedPublicKey = new TestPublicKey();
    savedPublicKey.publicKey = feeAuthority.publicKey;
    savedPublicKey.userId = feeAuthority.identityKey;

    const { ctx, contract } = fixture(GalaChainTokenContract)
      .caClientIdentity("client|admin", "CuratorOrg")
      .registeredUsers(feeAuthority)
      .savedState(savedPublicKey);

    const verificationDto = await createValidSubmitDTO(FeeVerificationDto, {
      authorization: authDto.serialize(),
      authority: feeAuthority.identityKey,
      created: 1,
      txId: "tx-1",
      quantity: authorizedFeeQuantity,
      feeAuthorizationKey: "outer-key-1"
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:CreditFeeBalance")
      .signed(feeAuthority.privateKey);

    // When
    const response = (await contract.CreditFeeBalance(ctx, verificationDto)) as {
      Status: GalaChainResponseType;
      Message?: string;
    };

    // Then
    expect(response.Status).toEqual(GalaChainResponseType.Error);
    expect(response.Message).toContain("other-channel");
  });

  it("propagates a pending balance read failure instead of crediting a fresh zero balance", async () => {
    // Given an unparseable value stored under the authority's pending balance key
    const authorizedFeeQuantity = new BigNumber("100");
    const feeAuthority = randomUser("client|fee-authority", [UserRole.CURATOR]);

    const authDto = await createValidSubmitDTO(FeeAuthorizationDto, {
      authority: feeAuthority.identityKey,
      quantity: authorizedFeeQuantity,
      signerPublicKey: feeAuthority.publicKey
    });
    authDto.sign(feeAuthority.privateKey, true);

    const savedPublicKey = new TestPublicKey();
    savedPublicKey.publicKey = feeAuthority.publicKey;
    savedPublicKey.userId = feeAuthority.identityKey;

    const pendingBalanceKey = ChainObject.getCompositeKeyFromParts(FeePendingBalance.INDEX_KEY, [
      feeAuthority.identityKey
    ]);

    const { ctx, contract, getWrites } = fixture(GalaChainTokenContract)
      .caClientIdentity("client|admin", "CuratorOrg")
      .registeredUsers(feeAuthority)
      .savedState(savedPublicKey)
      .savedKVState({ key: pendingBalanceKey, value: "not-a-valid-chain-object" });

    const verificationDto = await createValidSubmitDTO(FeeVerificationDto, {
      authorization: authDto.serialize(),
      authority: feeAuthority.identityKey,
      created: 1,
      txId: "tx-1",
      quantity: authorizedFeeQuantity,
      feeAuthorizationKey: "outer-key-1"
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:CreditFeeBalance")
      .signed(feeAuthority.privateKey);

    // When
    const response = (await contract.CreditFeeBalance(ctx, verificationDto)) as {
      Status: GalaChainResponseType;
    };

    // Then
    expect(response.Status).toEqual(GalaChainResponseType.Error);
    expect(getWrites()).not.toHaveProperty(pendingBalanceKey);
  });

  it("should require a unique key when setting fee properties", async () => {
    const properties = {
      collection: "GALA",
      category: "Unit",
      type: "none",
      additionalKey: "none",
      instance: new BigNumber("0")
    };

    await expect(
      createValidDTO(FeePropertiesDto, { ...properties, uniqueKey: undefined as unknown as string })
    ).rejects.toThrow(/uniqueKey/);

    const valid = await createValidDTO(FeePropertiesDto, {
      ...properties,
      uniqueKey: "fee-properties-key"
    });
    expect(valid.uniqueKey).toBe("fee-properties-key");
  });

  it("should reject non-string fee identifier fields", async () => {
    // Given
    const properties = {
      collection: "GALA",
      category: "Unit",
      type: "none",
      additionalKey: "none",
      instance: new BigNumber("0"),
      uniqueKey: "fee-properties-key"
    };

    // When & Then
    await expect(
      createValidDTO(FeePropertiesDto, { ...properties, collection: 123 as unknown as string })
    ).rejects.toThrow(/collection/);
    await expect(
      createValidDTO(FeePropertiesDto, { ...properties, category: 123 as unknown as string })
    ).rejects.toThrow(/category/);
    await expect(
      createValidDTO(FeePropertiesDto, { ...properties, type: 123 as unknown as string })
    ).rejects.toThrow(/type/);
    await expect(
      createValidDTO(FeePropertiesDto, { ...properties, additionalKey: 123 as unknown as string })
    ).rejects.toThrow(/additionalKey/);
  });

  it("credits a burn authorization signed before the authority rotated their key", async () => {
    // Given a fee authority who signed a burn authorization with their OLD key
    const authorizedFeeQuantity = new BigNumber("100");
    const feeAuthority = randomUser("client|fee-authority", [UserRole.CURATOR]);
    const submitter = randomUser("client|submitter", [UserRole.CURATOR]);

    // The inner authorization is signed with the fee authority's key (which will be retired)
    const authDto = await createValidSubmitDTO(FeeAuthorizationDto, {
      authority: feeAuthority.identityKey,
      quantity: authorizedFeeQuantity,
      signerPublicKey: feeAuthority.publicKey
    });
    authDto.sign(feeAuthority.privateKey, true);

    const savedPublicKey = new TestPublicKey();
    savedPublicKey.publicKey = feeAuthority.publicKey;
    savedPublicKey.userId = feeAuthority.identityKey;

    // A rotation record maps the old signing address to the original alias
    const rotatedKeyRecord = new RotatedKeyRecord();
    rotatedKeyRecord.ethAddress = feeAuthority.ethAddress;
    rotatedKeyRecord.previousAlias = feeAuthority.identityKey;

    const { ctx, contract } = fixture(GalaChainTokenContract)
      .caClientIdentity("client|admin", "CuratorOrg")
      .registeredUsers(feeAuthority, submitter)
      .savedState(savedPublicKey, rotatedKeyRecord);

    // Invalidate the old profile to simulate key rotation
    const oldProfileKey = ctx.stub.createCompositeKey(UP_INDEX_KEY, [feeAuthority.ethAddress]);
    const invalidatedProfile = await createValidChainObject(UserProfile, {
      alias: asValidUserAlias("client|invalidated"),
      ethAddress: "0000000000000000000000000000000000000000",
      roles: []
    });
    await ctx.stub.putState(oldProfileKey, Buffer.from(invalidatedProfile.serialize()));

    // The outer DTO is signed by the submitter (whose key is still active),
    // while the inner authorization carries the fee authority's old signature.
    const verificationDto = await createValidSubmitDTO(FeeVerificationDto, {
      authorization: authDto.serialize(),
      authority: feeAuthority.identityKey,
      created: 1,
      txId: "tx-1",
      quantity: authorizedFeeQuantity,
      feeAuthorizationKey: "post-rotation-credit"
    })
      .withOperation("asset-channel_basic-asset_GalaChainToken:CreditFeeBalance")
      .signed(submitter.privateKey);

    // When
    const response = await contract.CreditFeeBalance(ctx, verificationDto);

    // Then the credit succeeds despite the inner signing key being retired
    expect(response).toEqual(
      GalaChainResponse.Success(
        expect.objectContaining({
          authority: feeAuthority.identityKey,
          quantity: authorizedFeeQuantity
        })
      )
    );
  });

  it("should reject non-string identifier fields on the stored FeeProperties model", async () => {
    // Given
    const properties = {
      id: "galachain",
      collection: "GALA",
      category: "Unit",
      type: "none",
      additionalKey: "none",
      instance: new BigNumber("0")
    };

    // When & Then
    await expect(
      createValidChainObject(FeeProperties, { ...properties, collection: 123 as unknown as string })
    ).rejects.toThrow(/collection/);
    await expect(
      createValidChainObject(FeeProperties, { ...properties, category: 123 as unknown as string })
    ).rejects.toThrow(/category/);
    await expect(
      createValidChainObject(FeeProperties, { ...properties, type: 123 as unknown as string })
    ).rejects.toThrow(/type/);
    await expect(
      createValidChainObject(FeeProperties, { ...properties, additionalKey: 123 as unknown as string })
    ).rejects.toThrow(/additionalKey/);
  });
});

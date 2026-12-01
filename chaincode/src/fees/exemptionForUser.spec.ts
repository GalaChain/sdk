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
  ChainObject,
  FeeExemption,
  FeeExemptionDto,
  asValidUserRef,
  createValidChainObject,
  createValidSubmitDTO
} from "@gala-chain/api";
import { fixture, randomUser } from "@gala-chain/test";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { authorizeExemptionForUser } from "./authorizeExemptionForUser";
import { revokeExemptionForUser } from "./revokeExemptionForUser";

describe("authorizeExemptionForUser", () => {
  it("stores the exemption under the resolved alias when the user is given by address", async () => {
    // Given
    const user = randomUser("client|exempt-user");
    const { ctx, getWrites } = fixture(GalaChainTokenContract).registeredUsers(user);

    const dto = await createValidSubmitDTO(FeeExemptionDto, {
      user: asValidUserRef(`eth|${user.ethAddress}`)
    });

    // When
    await authorizeExemptionForUser(ctx, dto);
    await ctx.stub.flushWrites();

    // Then
    const resolvedKey = ChainObject.getCompositeKeyFromParts(FeeExemption.INDEX_KEY, [user.identityKey]);
    expect(getWrites()).toHaveProperty(resolvedKey);
  });
});

describe("revokeExemptionForUser", () => {
  it("revokes the exemption stored under the resolved alias", async () => {
    // Given
    const user = randomUser("client|exempt-user");
    const exemption = await createValidChainObject(FeeExemption, { user: user.identityKey });
    const { ctx } = fixture(GalaChainTokenContract).registeredUsers(user).savedState(exemption);

    const dto = await createValidSubmitDTO(FeeExemptionDto, {
      user: asValidUserRef(`eth|${user.ethAddress}`)
    });

    // When
    const result = await revokeExemptionForUser(ctx, dto);

    // Then
    expect(result.user).toEqual(user.identityKey);
  });
});

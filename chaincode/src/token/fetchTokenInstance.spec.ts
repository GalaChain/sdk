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
import { fixture, users } from "@gala-chain/test";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import { nft } from "../testdata/index";
import { GalaChainContext } from "../types";
import { ObjectNotFoundError } from "../utils/state";
import { fetchTokenInstance } from "./fetchTokenInstance";

it("should report a stale instance with a burn record as not found", async () => {
  // Given
  const instance = nft.tokenInstance1();
  const burn = nft.tokenBurn();

  const { ctx } = fixture(GalaChainTokenContract).registeredUsers(users.testUser1).savedState(instance, burn);

  // When
  const response = await fetchTokenInstance(ctx as GalaChainContext, nft.tokenInstance1Key()).catch((e) => e);

  // Then
  expect(response).toBeInstanceOf(ObjectNotFoundError);
});

it("should return a held instance that has no burn record", async () => {
  // Given
  const instance = nft.tokenInstance1();

  const { ctx } = fixture(GalaChainTokenContract).registeredUsers(users.testUser1).savedState(instance);

  // When
  const response = await fetchTokenInstance(ctx as GalaChainContext, nft.tokenInstance1Key());

  // Then
  expect(response).toEqual(instance);
});

it("should report a freshly burned instance as not found", async () => {
  // Given
  // A new burn deletes the instance record, leaving only the burn behind.
  const burn = nft.tokenBurn();

  const { ctx } = fixture(GalaChainTokenContract).registeredUsers(users.testUser1).savedState(burn);

  // When
  const response = await fetchTokenInstance(ctx as GalaChainContext, nft.tokenInstance1Key()).catch((e) => e);

  // Then
  expect(response).toBeInstanceOf(ObjectNotFoundError);
});

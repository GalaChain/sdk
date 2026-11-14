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
import { ConflictError, ForbiddenError, NotFoundError, ValidationFailedError } from "@gala-chain/api";

export class NftCollectionAuthorizationNotFoundError extends NotFoundError {
  constructor(collection: string) {
    super(`NFT collection authorization for collection "${collection}" does not exist`, {
      collection
    });
  }
}

export class CannotRevokeLastCollectionUserError extends ForbiddenError {
  constructor(collection: string) {
    super(`Cannot remove the last authorized user of collection "${collection}"`, { collection });
  }
}

export class UserNotAuthorizedForCollectionError extends ForbiddenError {
  constructor(user: string, collection: string) {
    super(`User ${user} is not authorized to create NFT collections for collection "${collection}"`, {
      user,
      collection
    });
  }
}

export class TooManyCollectionUsersError extends ValidationFailedError {
  constructor(collection: string, limit: number) {
    super(
      `Cannot add another authorized user to collection "${collection}": the limit of ${limit} ` +
        `authorized users has been reached. Revoke an existing user before adding a new one.`,
      { collection, limit }
    );
  }
}

export class CollectionNameAlreadyClaimedError extends ConflictError {
  constructor(requestedCollection: string, claimedCollection: string) {
    super(
      `Collection name "${requestedCollection}" is unavailable: it differs only by letter case from ` +
        `the already-claimed collection "${claimedCollection}"`,
      {
        requestedCollection,
        claimedCollection
      }
    );
  }
}

export class CollectionNameMismatchError extends ForbiddenError {
  constructor(requestedCollection: string, authorizedCollection: string) {
    super(
      `Collection name mismatch: requested "${requestedCollection}" but authorization is for "${authorizedCollection}"`,
      {
        requestedCollection,
        authorizedCollection
      }
    );
  }
}

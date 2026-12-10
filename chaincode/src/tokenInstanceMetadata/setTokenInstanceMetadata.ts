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
  TokenInstanceKey,
  TokenInstanceMetadata,
  TokenInstanceMetadataAttribute,
  TokenInstanceMetadataCustomField,
  createValidChainObject
} from "@gala-chain/api";
import { plainToInstance } from "class-transformer";

import { isUserAuthorizedForCollection } from "../nftCollections/authorization";
import { fetchTokenInstance } from "../token/fetchTokenInstance";
import { GalaChainContext } from "../types";
import { getObjectByKey, objectExists, putChainObject } from "../utils/state";
import { TokenInstanceNotFoundError, UserNotAuthorizedForProjectError } from "./TokenInstanceMetadataError";
import { buildTokenInstanceMetadataCompositeKey, ensureNftInstance } from "./tokenInstanceMetadataHelpers";

// class-transformer copies undeclared properties onto the instance, and nothing in the SDK
// strips them -- no whitelist or excludeExtraneousValues is configured -- so anything extra a
// caller sends on an attribute or custom field survives validation. createValidChainObject then
// assigns by reference rather than rebuilding, and it would reach world state unbounded, since
// undeclared fields are subject to none of the MaxLength caps declared on these types.
// Rebuild both from their declared fields only, so nothing else is persisted.
function toStoredAttribute(
  attribute: TokenInstanceMetadataAttribute,
  valueSignedAsString: boolean
): TokenInstanceMetadataAttribute {
  return plainToInstance(TokenInstanceMetadataAttribute, {
    traitType: attribute.traitType,
    value: valueSignedAsString ? String(attribute.value) : attribute.value,
    displayType: attribute.displayType
  });
}

type SignedTypeField = { name?: unknown; type?: unknown };

// EIP-712 signs a number declared as "string" by its text, so 9 and "9" carry the same
// signature. When the signed types declare attribute values as strings, store the signed
// text, so the stored value type does not depend on which form the submitter sent.
function attributeValueSignedAsString(types: Record<string, unknown> | undefined): boolean {
  if (types === undefined) {
    return false;
  }
  const fieldsOf = (typeName: string): SignedTypeField[] => {
    const fields = types[typeName];
    return Array.isArray(fields) ? (fields as SignedTypeField[]) : [];
  };
  return Object.keys(types).some((typeName) =>
    fieldsOf(typeName).some((field) => {
      if (field.name !== "attributes" || typeof field.type !== "string") {
        return false;
      }
      const attributeType = field.type.replace(/\[\]$/, "");
      return fieldsOf(attributeType).some((f) => f.name === "value" && f.type === "string");
    })
  );
}

function toStoredCustomField(
  customField: TokenInstanceMetadataCustomField
): TokenInstanceMetadataCustomField {
  return plainToInstance(TokenInstanceMetadataCustomField, {
    key: customField.key,
    value: customField.value
  });
}

export interface SetTokenInstanceMetadataParams {
  tokenInstance: TokenInstanceKey;
  project: string;
  name?: string;
  description?: string;
  image?: string;
  externalUrl?: string;
  animationUrl?: string;
  backgroundColor?: string;
  youtubeUrl?: string;
  attributes?: TokenInstanceMetadataAttribute[];
  customFields?: TokenInstanceMetadataCustomField[];
  // EIP-712 types the request was signed with, if any
  types?: Record<string, unknown>;
}

export async function setTokenInstanceMetadata(
  ctx: GalaChainContext,
  params: SetTokenInstanceMetadataParams
): Promise<TokenInstanceMetadata> {
  const { tokenInstance, project } = params;

  await ensureNftInstance(ctx, tokenInstance);

  await fetchTokenInstance(ctx, tokenInstance).catch(() => {
    throw new TokenInstanceNotFoundError(tokenInstance.toStringKey());
  });

  // project names are claimed in the NFT collection name registry: the same authorization
  // that guards creating token classes under a collection name guards writing metadata
  // under it as a project name, so a brand identity has a single owner across both features
  const authorized = await isUserAuthorizedForCollection(ctx, project, ctx.callingUser);

  if (!authorized) {
    throw new UserNotAuthorizedForProjectError(ctx.callingUser, project);
  }

  const metadataKey = buildTokenInstanceMetadataCompositeKey(tokenInstance, project);

  // deliberately not a .catch() on the read: only a missing document may resolve to undefined,
  // since undefined resets createdBy/created below and would otherwise discard provenance
  const metadataExists = await objectExists(ctx, metadataKey);
  const existing = metadataExists ? await getObjectByKey(ctx, TokenInstanceMetadata, metadataKey) : undefined;

  const valueSignedAsString = attributeValueSignedAsString(params.types);

  const metadata = await createValidChainObject(TokenInstanceMetadata, {
    collection: tokenInstance.collection,
    category: tokenInstance.category,
    type: tokenInstance.type,
    additionalKey: tokenInstance.additionalKey,
    instance: tokenInstance.instance,
    project,
    name: params.name,
    description: params.description,
    image: params.image,
    externalUrl: params.externalUrl,
    animationUrl: params.animationUrl,
    backgroundColor: params.backgroundColor,
    youtubeUrl: params.youtubeUrl,
    attributes: params.attributes?.map((attribute) => toStoredAttribute(attribute, valueSignedAsString)),
    customFields: params.customFields?.map(toStoredCustomField),
    createdBy: existing?.createdBy ?? ctx.callingUser,
    created: existing?.created ?? ctx.txUnixTime,
    lastModifiedBy: ctx.callingUser,
    lastModified: ctx.txUnixTime
  });

  await putChainObject(ctx, metadata);

  return metadata;
}

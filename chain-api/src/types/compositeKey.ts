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
import { classToPlain as instanceToPlain } from "class-transformer";

import { ChainKeyMetadata, ValidationFailedError, getOwnChainKeys } from "../utils";
import { ChainObject, NestedCompositeKeyPart } from "./ChainObject";

/**
 * Builds the composite key of `instance` under `indexKey` from its chain key fields in
 * position order, leaving out each field named in `omitUnsetKeys` whose value is unset
 * (undefined, null or an empty string).
 *
 * Only a trailing suffix of the key fields may be omitted: once a field is left out,
 * every later key field must be left out too. A set field (optional or required) after
 * an omitted one throws a ValidationFailedError. Omitted fields carry no position
 * marker in the key, so this rule keeps two records that leave out different fields
 * from getting the same key.
 */
export function compositeKeyOmittingUnset(
  instance: ChainObject,
  indexKey: string,
  omitUnsetKeys: string[]
): string {
  const fields: ChainKeyMetadata[] = getOwnChainKeys(Object.getPrototypeOf(instance)).sort(
    (a: ChainKeyMetadata, b: ChainKeyMetadata) => a.position - b.position
  );
  const plain = instanceToPlain(instance);

  const isUnset = (name: string): boolean => {
    const live = instance[name];
    const value = live !== undefined ? live : plain[name];
    return value === undefined || value === null || `${value}` === "";
  };

  let sawOmittedField = false;
  for (const field of fields) {
    const name = field.key.toString();
    const omitted = omitUnsetKeys.includes(name) && isUnset(name);
    if (sawOmittedField && !omitted) {
      throw new ValidationFailedError(
        `compositeKeyOmittingUnset: key field '${name}' is set after an earlier omitted key field. ` +
          `Omitted optional key fields must be a trailing suffix of the key.`
      );
    }
    sawOmittedField = sawOmittedField || omitted;
  }

  const keyParts = fields
    .filter((field) => {
      const name = field.key.toString();
      if (!omitUnsetKeys.includes(name)) {
        return true;
      }
      return !isUnset(name);
    })
    .map((field) => {
      const key = field.key.toString();
      const live = instance[key];
      let value: unknown;
      if (typeof live?.toStringKey === "function") {
        value = live.toStringKey();
      } else if (omitUnsetKeys.includes(key) && live !== undefined && live !== null && `${live}` !== "") {
        value = `${live}`;
      } else {
        value = plain[key];
      }
      return field.nestedCompositeKey ? NestedCompositeKeyPart.from(String(value)) : value;
    });

  return ChainObject.getCompositeKeyFromParts(indexKey, keyParts);
}

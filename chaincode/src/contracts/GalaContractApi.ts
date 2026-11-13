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
import { MethodAPI, NotFoundError, RuntimeError } from "@gala-chain/api";

// singleton object containing the API
const api: Record<string, MethodAPI[]> = {};

// Walk the prototype chain starting from the given object and return the API
// methods registered for the nearest class that has an entry. This keeps the
// resolved API aligned with the effective class even when an intermediate or
// concrete class inherits all its decorated methods without declaring its own.
// eslint-disable-next-line @typescript-eslint/ban-types
function resolveInheritedApi(start: Object | null): MethodAPI[] {
  let proto = start;
  while (proto !== null) {
    const className = proto.constructor?.name;
    if (className !== undefined && api[className]) {
      return api[className];
    }
    proto = Object.getPrototypeOf(proto);
  }
  return [];
}

// eslint-disable-next-line @typescript-eslint/ban-types
export function updateApi(target: Object, methodApi: MethodAPI): void {
  const className = target.constructor?.name;

  if (className === undefined) {
    throw new RuntimeError(`target.constructor?.name is undefined on ${target}`);
  }

  if (!api[className]) {
    api[className] = [...resolveInheritedApi(Object.getPrototypeOf(target))]; // copy all inherited methods
  }
  api[className].push(methodApi);
  api[className].sort((a, b) => a.methodName.localeCompare(b.methodName));
}

// eslint-disable-next-line @typescript-eslint/ban-types
export function getApiMethods(target: Object): MethodAPI[] {
  return resolveInheritedApi(target);
}

export function getApiMethod(
  // eslint-disable-next-line @typescript-eslint/ban-types
  target: Object,
  methodName: string,
  additionalFilter: (method: MethodAPI) => boolean = () => true
): MethodAPI {
  const apiMethods = getApiMethods(target).filter(additionalFilter);
  const method = apiMethods.find(
    (m) => (m.apiMethodName && m.apiMethodName === methodName) || m.methodName === methodName
  );

  if (method) {
    return method;
  }

  // Report the canonical methodName for each entry. That is the name bound to the
  // signed operation and dispatched directly, so an advertised apiMethodName alias
  // listed here would not be usable to sign or invoke the method.
  const availableMethods = apiMethods.map((m) => m.methodName).sort();
  throw new NotFoundError(
    `Method ${methodName} is not available. Available methods: ${availableMethods.join(", ")}`
  );
}

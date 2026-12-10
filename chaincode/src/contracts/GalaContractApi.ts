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

// Marker set by the transaction decorator on the wrapped method it installs.
// Dispatch uses it to confirm that the implementation resolved for an API entry
// still runs through the decorator wrapper, rather than an undecorated override
// that a subclass placed on the prototype under the same name.
export const DECORATED_TRANSACTION_METHOD = Symbol("galaChainDecoratedTransactionMethod");

// singleton registry of the API, keyed by constructor identity. Keying by the
// constructor itself rather than its name keeps two classes that happen to share
// a class name (for example when loaded from different modules) in separate
// entries, so lookup never mixes one class's methods into another's.
// eslint-disable-next-line @typescript-eslint/ban-types
const api = new WeakMap<Function, MethodAPI[]>();

// The names under which an entry can be dispatched: its canonical method name
// and, when advertised, its alias. A name claimed by two different methods makes
// dispatch depend on array order, so registration rejects such a collision.
function dispatchNames(methodApi: MethodAPI): string[] {
  return methodApi.apiMethodName === undefined || methodApi.apiMethodName === methodApi.methodName
    ? [methodApi.methodName]
    : [methodApi.methodName, methodApi.apiMethodName];
}

// Walk the prototype chain starting from the given object and return the API
// methods registered for the nearest class that has an entry. This keeps the
// resolved API aligned with the effective class even when an intermediate or
// concrete class inherits all its decorated methods without declaring its own.
// eslint-disable-next-line @typescript-eslint/ban-types
function resolveInheritedApi(start: Object | null): MethodAPI[] {
  let proto = start;
  while (proto !== null) {
    const ctor = proto.constructor;
    const methods = ctor !== undefined ? api.get(ctor) : undefined;
    if (methods !== undefined) {
      return methods;
    }
    proto = Object.getPrototypeOf(proto);
  }
  return [];
}

// eslint-disable-next-line @typescript-eslint/ban-types
export function updateApi(target: Object, methodApi: MethodAPI): void {
  const ctor = target.constructor;

  if (ctor === undefined || ctor === null) {
    throw new RuntimeError(`target.constructor is undefined on ${target}`);
  }

  if (!api.has(ctor)) {
    api.set(ctor, [...resolveInheritedApi(Object.getPrototypeOf(target))]); // copy all inherited methods
  }

  const methods = api.get(ctor) as MethodAPI[];

  const className = ctor.name;

  // A subclass that overrides and re-decorates an inherited method registers it
  // again under the same canonical name. Replace the inherited copy rather than
  // keep both, so the effective implementation is the one that is dispatched.
  const overriddenIndex = methods.findIndex((m) => m.methodName === methodApi.methodName);
  if (overriddenIndex >= 0) {
    methods.splice(overriddenIndex, 1);
  }

  // Reject a canonical name or alias already claimed by a different method.
  // Allowing it would let dispatch resolve the ambiguity by array order and
  // silently run one method where another was requested.
  const claimed = dispatchNames(methodApi);
  for (const existing of methods) {
    const conflict = dispatchNames(existing).find((name) => claimed.includes(name));
    if (conflict !== undefined) {
      throw new RuntimeError(
        `Method name ${conflict} is already registered for ${className} ` +
          `(by ${existing.methodName}) and cannot be reused by ${methodApi.methodName}.`
      );
    }
  }

  methods.push(methodApi);
  methods.sort((a, b) => a.methodName.localeCompare(b.methodName));
}

// eslint-disable-next-line @typescript-eslint/ban-types
export function getApiMethods(target: Object): MethodAPI[] {
  return resolveInheritedApi(target);
}

// The entry may have been copied from a parent class. If the effective
// implementation bound on target under the entry's name is a plain function that
// never went through the decorator, dispatching to it would skip the wrapper's
// validation and related checks, so such an entry is not dispatchable.
// eslint-disable-next-line @typescript-eslint/ban-types
function hasDecoratedImplementation(target: Object, method: MethodAPI): boolean {
  const impl = (target as Record<string, unknown>)[method.methodName];
  return (
    typeof impl !== "function" ||
    (impl as unknown as Record<symbol, unknown>)[DECORATED_TRANSACTION_METHOD] === true
  );
}

// Direct Fabric dispatch uses the transaction metadata inherited from the class that declared
// a Gala transaction, so it can reach an undecorated subclass override that skips the wrapper.
// Reject such a call. A name that is not a registered Gala transaction (a deliberately
// independent Fabric transaction) is left to Fabric.
// eslint-disable-next-line @typescript-eslint/ban-types
export function assertDirectDispatchIsDecorated(target: Object, methodName: string): void {
  const method = getApiMethods(target).find((m) => m.methodName === methodName);
  if (method !== undefined && !hasDecoratedImplementation(target, method)) {
    throw new NotFoundError(
      `Method ${methodName} is overridden without the transaction decorator and cannot be dispatched.`
    );
  }
}

// Returns the API entries that can be dispatched on target: those whose effective
// implementation still runs through the transaction decorator. Used to list the
// contract API, so an undecorated override is not advertised.
// eslint-disable-next-line @typescript-eslint/ban-types
export function getDispatchableApiMethods(target: Object): MethodAPI[] {
  return getApiMethods(target).filter((m) => hasDecoratedImplementation(target, m));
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
    // Reject an undecorated override so only the registered decorated method can be dispatched.
    if (!hasDecoratedImplementation(target, method)) {
      throw new NotFoundError(
        `Method ${method.methodName} is overridden without the transaction decorator and cannot be dispatched.`
      );
    }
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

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
  ValidationArguments,
  ValidationOptions,
  ValidatorConstraint,
  ValidatorConstraintInterface,
  registerDecorator
} from "class-validator";

import { UserAlias } from "../types";
import { signatures } from "../utils";

export enum UserAliasValidationResult {
  VALID_USER_ALIAS,
  VALID_SYSTEM_USER,
  INVALID_ETH_USER_ALIAS,
  INVALID_FORMAT
}

export function meansValidUserAlias(result: UserAliasValidationResult) {
  return (
    result === UserAliasValidationResult.VALID_USER_ALIAS ||
    result === UserAliasValidationResult.VALID_SYSTEM_USER
  );
}

// A client| or service| user id must not contain NUL or the reserved U+10FFFF sentinel;
// the composite-key builder (rejectEmbeddedNul) rejects both. $ is allowed: the composite-key
// builder accepts it, so stored aliases may already contain it and must keep validating.
// Checked via includes() rather than a regex to avoid a control-char literal (eslint no-control-regex).
function containsInvalidUserIdCharacters(value: string): boolean {
  return value.includes("\0") || value.includes("\u{10FFFF}");
}

export function isValidSystemUser(value: string): boolean {
  return (
    value === "EthereumBridge" ||
    value === "TonBridge" ||
    value === "SolanaBridge" ||
    /^GalaChainBridge-\d+$/.test(value)
  );
}

export function validateUserAlias(value: unknown): UserAliasValidationResult {
  if (typeof value !== "string" || value.length === 0) {
    return UserAliasValidationResult.INVALID_FORMAT;
  }

  // Only the first two '|'-separated components are ever meaningful, so look for at most
  // two separators instead of splitting the whole string into every component.
  const firstSeparator = value.indexOf("|");

  if (firstSeparator === -1) {
    return isValidSystemUser(value)
      ? UserAliasValidationResult.VALID_SYSTEM_USER
      : UserAliasValidationResult.INVALID_FORMAT;
  }

  if (value.indexOf("|", firstSeparator + 1) !== -1) {
    return UserAliasValidationResult.INVALID_FORMAT;
  }

  const prefix = value.slice(0, firstSeparator);
  const suffix = value.slice(firstSeparator + 1);

  if (
    (prefix === "client" || prefix === "service") &&
    suffix.length > 0 &&
    !containsInvalidUserIdCharacters(suffix)
  ) {
    return UserAliasValidationResult.VALID_USER_ALIAS;
  }

  if (prefix === "eth") {
    if (signatures.isChecksumedEthAddress(suffix) && !suffix.startsWith("0x")) {
      return UserAliasValidationResult.VALID_USER_ALIAS;
    } else {
      return UserAliasValidationResult.INVALID_ETH_USER_ALIAS;
    }
  }

  return UserAliasValidationResult.INVALID_FORMAT;
}

export function isValidUserAlias(value: unknown): value is UserAlias {
  const result = validateUserAlias(value);
  return meansValidUserAlias(result);
}

function requiresClientAliasOnly(args: ValidationArguments): boolean {
  return args.constraints?.[0] as boolean;
}

const customMessages = {
  [UserAliasValidationResult.INVALID_ETH_USER_ALIAS]:
    "User alias starting with 'eth|' must end with valid checksumed eth address without 0x prefix."
};

const clientAliasOnlyMessage = "Only string following the format of 'client|<user-id>' is allowed";

const genericMessage =
  "Expected string following the format of 'client|<user-id>', or 'eth|<checksumed-eth-addr>', " +
  "or valid system-level username.";

// Keeps rejected values out of routine diagnostics: bounds the excerpt length so an
// oversized value can't inflate the error message, and escapes control characters so
// they can't be used to spoof the rendered diagnostic.
const MAX_REJECTED_VALUE_EXCERPT_LENGTH = 64;
const MAX_REJECTED_VALUES_LISTED = 5;

// Escapes char-by-char (rather than a control-char regex) to avoid an eslint no-control-regex literal.
function escapeControlCharacters(value: string): string {
  let escaped = "";
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    const isControlCharacter = code < 32 || code === 127;
    escaped += isControlCharacter ? "\\x" + code.toString(16).padStart(2, "0") : value[i];
  }
  return escaped;
}

function excerptRejectedValue(value: unknown): string {
  const stringified = typeof value === "string" ? value : String(value);
  const excerpt =
    stringified.length > MAX_REJECTED_VALUE_EXCERPT_LENGTH
      ? stringified.slice(0, MAX_REJECTED_VALUE_EXCERPT_LENGTH) + "..."
      : stringified;
  return escapeControlCharacters(excerpt);
}

@ValidatorConstraint({ async: false })
class IsUserAliasConstraint implements ValidatorConstraintInterface {
  // Set by validate() right before class-validator calls defaultMessage() for the same value,
  // so the failure message can reuse the already-computed result instead of parsing it again.
  private lastValidatedValue: unknown;
  private lastValidationResult: UserAliasValidationResult | undefined;

  validate(value: unknown, args: ValidationArguments): boolean {
    if (Array.isArray(value)) {
      return false;
    }
    const result = validateUserAlias(value);
    this.lastValidatedValue = value;
    this.lastValidationResult = result;

    if (requiresClientAliasOnly(args)) {
      return meansValidUserAlias(result) && (value as string)?.startsWith("client|");
    } else {
      return meansValidUserAlias(result);
    }
  }

  defaultMessage(args: ValidationArguments): string {
    const value = args.value;
    const defaultMessage = requiresClientAliasOnly(args) ? clientAliasOnlyMessage : genericMessage;

    if (Array.isArray(value)) {
      const invalidValues = value.filter((val) => !meansValidUserAlias(validateUserAlias(val)));
      const shown = invalidValues.slice(0, MAX_REJECTED_VALUES_LISTED).map(excerptRejectedValue);
      const omitted = invalidValues.length - shown.length;
      const shownText = omitted > 0 ? `${shown.join(", ")}, and ${omitted} more` : shown.join(", ");
      return `${args.property} property with values ${shownText} are not valid GalaChain user aliases. ${defaultMessage}`;
    }
    const cachedResult = value === this.lastValidatedValue ? this.lastValidationResult : undefined;
    const result = cachedResult ?? validateUserAlias(value);
    const details = customMessages[result] ?? defaultMessage;
    return (
      `${args.property} property with value ${excerptRejectedValue(value)} is not a valid ` +
      `GalaChain user alias. ${details}`
    );
  }
}

interface IsUserAliasOptions extends ValidationOptions {
  clientAliasOnly?: boolean;
}

/**
 * @description
 *
 * Used to register a decorator for class validation.
 * Validates against IsUserAliasConstraint.
 * See also IsUserAliasConstraint, validateUserAlias.
 * As of 2024-10, The following alias types
 * are supported: legacy client| and service| prefixed aliases,
 * eth| prefixed addresses, and internally reserved identities.
 *
 * @param options
 *
 */
export function IsUserAlias(options?: IsUserAliasOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: "isUserAlias",
      target: object.constructor,
      propertyName,
      options,
      constraints: options?.clientAliasOnly ? [true] : [],
      validator: IsUserAliasConstraint
    });
  };
}

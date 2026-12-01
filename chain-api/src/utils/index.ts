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
import deserialize from "./deserialize";
import { Primitive, generateResponseSchema, generateSchema } from "./generate-schema";
import { getValidationErrorMessages, joinValidationErrorMessages } from "./getValidationErrorMessages";
import serialize from "./serialize";
import signatures from "./signatures";

export * from "./chain-decorators";
export * from "./dtoOperation";
export * from "./error";
export * from "../ethers/type-utils";
export * from "./randomUniqueKey";
export * from "./signingDomain";

export { stripUnknownProperties } from "./stripUnknownProperties";
export {
  deserialize,
  serialize,
  generateSchema,
  generateResponseSchema,
  getValidationErrorMessages,
  joinValidationErrorMessages,
  Primitive,
  signatures
};
export { STRICT_VALIDATION_OPTIONS, PERMISSIVE_VALIDATION_OPTIONS } from "./validationOptions";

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
import { IsNotEmpty, IsString } from "class-validator";

import { signatures } from "../utils";
import { ChainObject } from "./ChainObject";

export class PublicKey extends ChainObject {
  @IsString()
  @IsNotEmpty()
  public publicKey: string;
}

export const PK_INDEX_KEY = "GCPK";

export function normalizePublicKey(input: string): string {
  if (signatures.mlDsa65.isPublicKey(input)) {
    return signatures.mlDsa65.normalizePublicKey(input);
  }
  return signatures.normalizePublicKey(input).toString("base64");
}

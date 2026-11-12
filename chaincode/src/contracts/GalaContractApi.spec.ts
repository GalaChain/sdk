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
import { MethodAPI } from "@gala-chain/api";

import { getApiMethod, getApiMethods, updateApi } from "./GalaContractApi";

const method = (methodName: string): MethodAPI => ({ methodName, isWrite: false });

describe("GalaContractApi inheritance", () => {
  it("resolves inherited methods for a subclass that declares none of its own", () => {
    // Given
    class ApiParent {}
    class ApiChild extends ApiParent {}
    updateApi(ApiParent.prototype, method("DoThing"));

    // When
    const methods = getApiMethods(new ApiChild());

    // Then
    expect(methods.map((m) => m.methodName)).toEqual(["DoThing"]);
    expect(getApiMethod(new ApiChild(), "DoThing").methodName).toEqual("DoThing");
  });

  it("copies inherited methods through an intermediate class that declares none of its own", () => {
    // Given
    class ApiGrandParent {}
    class ApiMiddle extends ApiGrandParent {}
    class ApiLeaf extends ApiMiddle {}
    updateApi(ApiGrandParent.prototype, method("GrandMethod"));

    // When
    updateApi(ApiLeaf.prototype, method("LeafMethod"));
    const methods = getApiMethods(new ApiLeaf());

    // Then
    expect(methods.map((m) => m.methodName)).toEqual(["GrandMethod", "LeafMethod"]);
  });
});

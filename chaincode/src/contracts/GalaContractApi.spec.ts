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
import { fixture } from "@gala-chain/test";

import GalaChainTokenContract from "../__test__/GalaChainTokenContract";
import {
  DECORATED_TRANSACTION_METHOD,
  assertDirectDispatchIsDecorated,
  getApiMethod,
  getApiMethods,
  getDispatchableApiMethods,
  updateApi
} from "./GalaContractApi";

const method = (methodName: string): MethodAPI => ({ methodName, isWrite: false });

// Mimics the marker the transaction decorator sets on the method it installs.
const decorated = (fn: (...args: unknown[]) => unknown): ((...args: unknown[]) => unknown) => {
  Object.defineProperty(fn, DECORATED_TRANSACTION_METHOD, { value: true, enumerable: false });
  return fn;
};

describe("GalaContractApi method resolution", () => {
  it("resolves a method by its canonical name or its advertised alias", () => {
    // Given
    class AliasHost {}
    updateApi(AliasHost.prototype, { methodName: "DoThing", apiMethodName: "Alias", isWrite: false });

    // When
    const byCanonical = getApiMethod(new AliasHost(), "DoThing");
    const byAlias = getApiMethod(new AliasHost(), "Alias");

    // Then
    expect(byCanonical.methodName).toEqual("DoThing");
    expect(byAlias.methodName).toEqual("DoThing");
  });

  it("lists canonical method names, not advertised aliases, when a method is unknown", () => {
    // Given
    class HintHost {}
    updateApi(HintHost.prototype, { methodName: "DoThing", apiMethodName: "Alias", isWrite: false });

    // When & Then
    expect(() => getApiMethod(new HintHost(), "Missing")).toThrow("Available methods: DoThing");
  });
});

describe("GalaContractApi name collisions", () => {
  it("rejects two methods that advertise the same alias", () => {
    // Given
    class SharedAliasHost {}
    updateApi(SharedAliasHost.prototype, { methodName: "APut", apiMethodName: "SharedPut", isWrite: false });

    // When & Then
    expect(() =>
      updateApi(SharedAliasHost.prototype, { methodName: "ZPut", apiMethodName: "SharedPut", isWrite: false })
    ).toThrow("Method name SharedPut is already registered");
  });

  it("rejects an alias that shadows another method's canonical name", () => {
    // Given
    class ShadowHost {}
    updateApi(ShadowHost.prototype, method("DoThing"));

    // When & Then
    expect(() =>
      updateApi(ShadowHost.prototype, { methodName: "Other", apiMethodName: "DoThing", isWrite: false })
    ).toThrow("Method name DoThing is already registered");
  });

  it("rejects a canonical name shadowed by an existing alias", () => {
    // Given
    class ReverseShadowHost {}
    updateApi(ReverseShadowHost.prototype, { methodName: "Other", apiMethodName: "DoThing", isWrite: false });

    // When & Then
    expect(() => updateApi(ReverseShadowHost.prototype, method("DoThing"))).toThrow(
      "Method name DoThing is already registered"
    );
  });

  it("allows a subclass to re-register an overridden method under the same name", () => {
    // Given
    class RedecorateParent {}
    class RedecorateChild extends RedecorateParent {}
    updateApi(RedecorateParent.prototype, { methodName: "DoThing", apiMethodName: "Alias", isWrite: true });

    // When
    updateApi(RedecorateChild.prototype, { methodName: "DoThing", apiMethodName: "Alias", isWrite: false });
    const methods = getApiMethods(new RedecorateChild());

    // Then
    expect(methods.map((m) => m.methodName)).toEqual(["DoThing"]);
    expect(methods[0].isWrite).toEqual(false);
  });
});

describe("GalaContractApi constructor identity", () => {
  it("keeps two classes that share a name in separate registry entries", () => {
    // Given
    const makeHost = () => {
      // Each call returns a distinct constructor that reports the same class name.
      class SameName {}
      return SameName;
    };
    const FirstHost = makeHost();
    const SecondHost = makeHost();
    updateApi(FirstHost.prototype, method("FirstMethod"));
    updateApi(SecondHost.prototype, method("SecondMethod"));

    // When
    const firstMethods = getApiMethods(new FirstHost());
    const secondMethods = getApiMethods(new SecondHost());

    // Then
    expect(firstMethods.map((m) => m.methodName)).toEqual(["FirstMethod"]);
    expect(secondMethods.map((m) => m.methodName)).toEqual(["SecondMethod"]);
  });
});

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

  it("dispatches an inherited method when the subclass keeps the decorated implementation", () => {
    // Given
    class DecoratedParent {
      DoThing = decorated(() => "ok");
    }
    class DecoratedChild extends DecoratedParent {}
    updateApi(DecoratedParent.prototype, method("DoThing"));

    // When & Then
    expect(getApiMethod(new DecoratedChild(), "DoThing").methodName).toEqual("DoThing");
  });

  it("rejects dispatch when a subclass overrides an inherited method without the decorator", () => {
    // Given
    class OverrideParent {
      DoThing = decorated(() => "decorated");
    }
    class OverrideChild extends OverrideParent {
      // Undecorated override shadows the inherited decorated implementation.
      DoThing = () => "undecorated";
    }
    updateApi(OverrideParent.prototype, method("DoThing"));

    // When & Then
    expect(() => getApiMethod(new OverrideChild(), "DoThing")).toThrow(
      "Method DoThing is overridden without the transaction decorator and cannot be dispatched."
    );
  });

  it("lists only methods whose implementation carries the transaction decorator", () => {
    // Given
    class ListedParent {
      KeptThing = decorated(() => "decorated");
      OverriddenThing = decorated(() => "decorated");
    }
    class ListedChild extends ListedParent {
      // Undecorated override shadows the inherited decorated implementation.
      OverriddenThing = () => "undecorated";
    }
    updateApi(ListedParent.prototype, method("KeptThing"));
    updateApi(ListedParent.prototype, method("OverriddenThing"));

    // When
    const methods = getDispatchableApiMethods(new ListedChild());

    // Then
    expect(methods.map((m) => m.methodName)).toEqual(["KeptThing"]);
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

describe("direct Fabric dispatch", () => {
  it("rejects a registered transaction whose override skips the decorator", () => {
    // Given
    class DispatchParent {
      DoThing = decorated(() => "decorated");
    }
    class DispatchChild extends DispatchParent {
      DoThing = () => "undecorated";
    }
    updateApi(DispatchParent.prototype, method("DoThing"));

    // When & Then
    expect(() => assertDirectDispatchIsDecorated(new DispatchChild(), "DoThing")).toThrow(
      "Method DoThing is overridden without the transaction decorator and cannot be dispatched."
    );
  });

  it("leaves a name that is not a registered transaction to Fabric", () => {
    // Given
    class IndependentHost {
      Independent = () => "plain";
    }

    // When & Then
    expect(() => assertDirectDispatchIsDecorated(new IndependentHost(), "Independent")).not.toThrow();
  });

  it("stops a contract's aroundTransaction for an undecorated override of an inherited transaction", async () => {
    // Given
    class OverridingContract extends GalaChainTokenContract {
      GetContractVersion = async () => "undecorated";
    }
    const contract = new OverridingContract();
    const { ctx } = fixture(GalaChainTokenContract);

    // When
    // Fabric passes the transaction name, typed as a Function
    // eslint-disable-next-line @typescript-eslint/ban-types
    const call = contract.aroundTransaction(ctx, "GetContractVersion" as unknown as Function, []);

    // Then
    await expect(call).rejects.toThrow("overridden without the transaction decorator");
  });
});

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
  assertSeparatorFreeOperationParts,
  configuredDtoOperation,
  hasApproval,
  requireDtoOperation,
  withDtoOperation
} from "./dtoOperation";

describe("configuredDtoOperation", () => {
  it("joins the channel, chaincode, contract, and method", () => {
    expect(
      configuredDtoOperation(
        { channel: "product-channel", chaincode: "basic-product", contract: "PublicKeyContract" },
        "GetMyProfile"
      )
    ).toBe("product-channel_basic-product_PublicKeyContract:GetMyProfile");
  });

  it("returns undefined when any part is missing", () => {
    expect(
      configuredDtoOperation({ channel: "product-channel", chaincode: "basic-product" }, "GetMyProfile")
    ).toBe(undefined);
  });

  it("rejects a target component that contains a separator character", () => {
    // Given
    const withUnderscore = { channel: "ch", chaincode: "basic_product", contract: "PublicKeyContract" };
    const withColon = { channel: "ch", chaincode: "basic-product", contract: "Public:Contract" };

    // When & Then
    expect(() => configuredDtoOperation(withUnderscore, "GetMyProfile")).toThrow(
      'chaincode "basic_product" must not contain "_" or ":"'
    );
    expect(() => configuredDtoOperation(withColon, "GetMyProfile")).toThrow(
      'contract "Public:Contract" must not contain "_" or ":"'
    );
  });
});

describe("assertSeparatorFreeOperationParts", () => {
  it("accepts separator-free components", () => {
    // When & Then
    expect(() =>
      assertSeparatorFreeOperationParts({
        channel: "product-channel",
        chaincode: "basic-product",
        contract: "PublicKeyContract"
      })
    ).not.toThrow();
  });

  it("skips an undefined component", () => {
    // When & Then
    expect(() =>
      assertSeparatorFreeOperationParts({ channel: "product-channel", chaincode: "basic-product" })
    ).not.toThrow();
  });

  it("rejects a component that contains a separator character", () => {
    // When & Then
    expect(() => assertSeparatorFreeOperationParts({ chaincode: "basic_product" })).toThrow(
      'chaincode "basic_product" must not contain "_" or ":"'
    );
    expect(() => assertSeparatorFreeOperationParts({ contract: "Public:Contract" })).toThrow(
      'contract "Public:Contract" must not contain "_" or ":"'
    );
  });
});

describe("withDtoOperation", () => {
  it("sets the operation on an unsigned payload", () => {
    expect(
      withDtoOperation({ quantity: "1" }, "asset-channel_basic-asset_GalaChainToken:TransferToken")
    ).toEqual({
      quantity: "1",
      dtoOperation: "asset-channel_basic-asset_GalaChainToken:TransferToken"
    });
  });

  it("keeps an operation that matches the derived one", () => {
    const op = "asset-channel_basic-asset_GalaChainToken:TransferToken";
    const payload = { dtoOperation: op };
    expect(withDtoOperation(payload, op)).toBe(payload);
  });

  it("rejects a prefilled operation that conflicts with the derived one", () => {
    const payload = {
      dtoOperation: "asset-channel_basic-asset_GalaChainToken:GrantNftCollectionAuthorization"
    };
    expect(() =>
      withDtoOperation(payload, "asset-channel_basic-asset_GalaChainToken:RevokeNftCollectionAuthorization")
    ).toThrow("does not match the requested method's operation");
  });

  it("does not add an operation to a signed payload", () => {
    const payload = { signature: "abc" };
    expect(withDtoOperation(payload, "other")).toBe(payload);
  });

  it("does not add an operation to a multisig payload", () => {
    const payload = { multisig: ["abc"] };
    expect(withDtoOperation(payload, "other")).toBe(payload);
  });

  it("does not add an operation to a payload carrying a public key proof", () => {
    const payload = { publicKeySignature: "abc" };
    expect(withDtoOperation(payload, "other")).toBe(payload);
  });
});

describe("requireDtoOperation", () => {
  it("sets the operation on an unsigned payload", () => {
    // Given / When / Then
    expect(
      requireDtoOperation({ quantity: "1" }, "asset-channel_basic-asset_GalaChainToken:TransferToken")
    ).toEqual({
      quantity: "1",
      dtoOperation: "asset-channel_basic-asset_GalaChainToken:TransferToken"
    });
  });

  it("keeps an operation that is already set when none can be derived", () => {
    // Given
    const payload = { dtoOperation: "kept" };

    // When & Then
    expect(requireDtoOperation(payload, undefined)).toBe(payload);
  });

  it("keeps an operation that matches the derived one", () => {
    // Given
    const op = "asset-channel_basic-asset_GalaChainToken:TransferToken";
    const payload = { dtoOperation: op };

    // When & Then
    expect(requireDtoOperation(payload, op)).toBe(payload);
  });

  it("rejects a prefilled operation that conflicts with the derived one", () => {
    // Given
    const payload = { dtoOperation: "asset-channel_basic-asset_GalaChainToken:Grant" };

    // When & Then
    expect(() => requireDtoOperation(payload, "asset-channel_basic-asset_GalaChainToken:Revoke")).toThrow(
      "does not match the requested method's operation"
    );
  });

  it("returns an approved payload unchanged even when none can be derived", () => {
    // Given
    const payload = { signature: "abc" };

    // When & Then
    expect(requireDtoOperation(payload, undefined)).toBe(payload);
  });

  it("rejects an unsigned payload when no operation can be derived", () => {
    // Given / When & Then
    expect(() => requireDtoOperation({ quantity: "1" }, undefined)).toThrow(
      "Cannot sign without an operation"
    );
  });
});

describe("hasApproval", () => {
  it("detects a signature, a multisig set, and a public key proof", () => {
    // Given / When / Then
    expect(hasApproval({ signature: "abc" })).toBe(true);
    expect(hasApproval({ multisig: ["abc"] })).toBe(true);
    expect(hasApproval({ publicKeySignature: "abc" })).toBe(true);
  });

  it("returns false for unsigned or non-object values", () => {
    // Given / When / Then
    expect(hasApproval({ quantity: "1" })).toBe(false);
    expect(hasApproval({ signature: "", multisig: [] })).toBe(false);
    expect(hasApproval(null)).toBe(false);
    expect(hasApproval(undefined)).toBe(false);
  });
});

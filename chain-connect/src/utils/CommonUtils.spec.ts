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
  LockTokenDto,
  LockTokensDto,
  TokenInstanceKey,
  createValidSubmitDTO,
  signatures
} from "@gala-chain/api";
import BigNumber from "bignumber.js";
import { instanceToPlain, plainToInstance } from "class-transformer";
import { ethers } from "ethers";

import { SigningClient } from "../customClients/SigningClient";
import {
  ethereumToGalaChainAddress,
  galaChainToEthereumAddress,
  generateEIP712Types,
  valueForTypedDataSigning
} from "./CommonUtils";

describe("EIP-712 Signing", () => {
  it("should correctly generate EIP-712 types and values and sign the data for single types", async () => {
    const dto: LockTokenDto = await createValidSubmitDTO(LockTokenDto, {
      quantity: new BigNumber("1"),
      tokenInstance: plainToInstance(TokenInstanceKey, {
        collection: "GALA",
        category: "Unit",
        additionalKey: "none",
        instance: "0",
        type: "none"
      })
    });

    const params = instanceToPlain(dto);

    const types = generateEIP712Types("LockTokenRequest", params);

    const expectedTypes = {
      LockTokenRequest: [
        { name: "quantity", type: "string" },
        { name: "tokenInstance", type: "tokenInstance" },
        { name: "uniqueKey", type: "string" }
      ],
      tokenInstance: [
        { name: "collection", type: "string" },
        { name: "category", type: "string" },
        { name: "additionalKey", type: "string" },
        { name: "instance", type: "string" },
        { name: "type", type: "string" }
      ]
    };

    expect(types).toMatchObject(expectedTypes);

    console.log("EIP-712 Types:", types);

    const subchainRpcUrl = "https://rpc.foo";
    const privateKey = "0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    const provider = new ethers.JsonRpcProvider(subchainRpcUrl);
    const wallet = new ethers.Wallet(privateKey, provider);

    const signature = await wallet.signTypedData({}, types, params);

    console.log("Signature:", signature);

    // Assert that the signature is a valid string
    expect(typeof signature).toBe("string");
    expect(signature).toMatch(/^0x[a-fA-F0-9]{130}$/); // Simple regex to match the format of a signature
  });
  it("should correctly generate EIP-712 types and values and sign the data for arrays", async () => {
    const dto: LockTokensDto = await createValidSubmitDTO(LockTokensDto, {
      tokenInstances: [
        {
          quantity: new BigNumber("1"),
          tokenInstanceKey: plainToInstance(TokenInstanceKey, {
            collection: "GALA",
            category: "Unit",
            additionalKey: "none",
            instance: "0",
            type: "none"
          })
        }
      ]
    });

    const params = instanceToPlain(dto);

    const types = generateEIP712Types("LockTokensRequest", params);

    const expectedTypes = {
      LockTokensRequest: [
        { name: "tokenInstances", type: "tokenInstances[]" },
        { name: "uniqueKey", type: "string" }
      ],
      tokenInstances: [
        { name: "quantity", type: "string" },
        { name: "tokenInstanceKey", type: "tokenInstanceKey" }
      ],
      tokenInstanceKey: [
        { name: "collection", type: "string" },
        { name: "category", type: "string" },
        { name: "additionalKey", type: "string" },
        { name: "instance", type: "string" },
        { name: "type", type: "string" }
      ]
    };

    expect(types).toMatchObject(expectedTypes);

    console.log("EIP-712 Types:", types);

    const subchainRpcUrl = "https://rpc.foo";
    const privateKey = "0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    const provider = new ethers.JsonRpcProvider(subchainRpcUrl);
    const wallet = new ethers.Wallet(privateKey, provider);

    const signature = await wallet.signTypedData({}, types, params);

    console.log("Signature:", signature);

    // Assert that the signature is a valid string
    expect(typeof signature).toBe("string");
    expect(signature).toMatch(/^0x[a-fA-F0-9]{130}$/); // Simple regex to match the format of a signature
  });
  it("should correctly generate EIP-712 types and values and sign the data for arrays with multiple values", async () => {
    const dto: LockTokensDto = await createValidSubmitDTO(LockTokensDto, {
      tokenInstances: [
        {
          quantity: new BigNumber("1"),
          tokenInstanceKey: plainToInstance(TokenInstanceKey, {
            collection: "GALA",
            category: "Unit",
            additionalKey: "none",
            instance: "0",
            type: "none"
          })
        },
        {
          quantity: new BigNumber("1"),
          tokenInstanceKey: plainToInstance(TokenInstanceKey, {
            collection: "GALA",
            category: "Unit",
            additionalKey: "none",
            instance: "1",
            type: "none"
          })
        }
      ]
    });

    const params = instanceToPlain(dto);

    const types = generateEIP712Types("LockTokensRequest", params);

    const expectedTypes = {
      LockTokensRequest: [
        { name: "tokenInstances", type: "tokenInstances[]" },
        { name: "uniqueKey", type: "string" }
      ],
      tokenInstances: [
        { name: "quantity", type: "string" },
        { name: "tokenInstanceKey", type: "tokenInstanceKey" }
      ],
      tokenInstanceKey: [
        { name: "collection", type: "string" },
        { name: "category", type: "string" },
        { name: "additionalKey", type: "string" },
        { name: "instance", type: "string" },
        { name: "type", type: "string" }
      ]
    };

    expect(types).toMatchObject(expectedTypes);
  });

  it("strips only a leading address prefix", () => {
    const checksum = "0x8ba1f109551bD432803012645Ac136ddd64DBA72";

    expect(galaChainToEthereumAddress(`eth|${checksum.slice(2)}`)).toBe(checksum);
    expect(galaChainToEthereumAddress(checksum)).toBe(checksum);
    expect(galaChainToEthereumAddress("")).toBe("");
    expect(() => galaChainToEthereumAddress(`8b0x${checksum.slice(4)}`)).toThrow();
  });

  it("omits verification metadata from the signed schema", async () => {
    const params = {
      quantity: "1",
      trace: { span: "before-sign" },
      prefix: "already-present",
      signature: "already-present"
    };

    const types = generateEIP712Types("LockTokenRequest", params);

    expect(types.LockTokenRequest).toEqual([{ name: "quantity", type: "string" }]);
    expect(types.trace).toBeUndefined();

    const domain = { name: "GalaChain" };
    const wallet = new ethers.Wallet("0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef");
    const signature = await wallet.signTypedData(domain, types, params);

    expect(signature).toMatch(/^0x[a-fA-F0-9]{130}$/);
    expect(ethers.verifyTypedData(domain, types, { quantity: "1" }, signature)).toBe(wallet.address);
  });

  it("encodes an empty array and numbers that are not uint256", async () => {
    const params = {
      feeCode: "SPLIT",
      burnPercentage: 0.9,
      counts: [1, 0.5],
      deltas: [1, -2],
      transferPercentages: [] as unknown[],
      whole: 2
    };

    const types = generateEIP712Types("FeeSplit", params);

    expect(types.FeeSplit).toEqual([
      { name: "feeCode", type: "string" },
      { name: "burnPercentage", type: "string" },
      { name: "counts", type: "string[]" },
      { name: "deltas", type: "int256[]" },
      { name: "transferPercentages", type: "string[]" },
      { name: "whole", type: "uint256" }
    ]);

    const domain = { name: "GalaChain" };
    const signingValue = valueForTypedDataSigning(types, "FeeSplit", params);
    const wallet = new ethers.Wallet("0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef");
    const signature = await wallet.signTypedData(domain, types, signingValue);

    expect(signature).toMatch(/^0x[a-fA-F0-9]{130}$/);
    expect(signingValue.burnPercentage).toBe("0.9");
    expect(signingValue.counts).toEqual(["1", "0.5"]);
    expect(params.burnPercentage).toBe(0.9);
    expect(ethers.verifyTypedData(domain, types, signingValue, signature)).toBe(wallet.address);
  });

  it("coerces numbers declared as strings inside a fixed-length array of structs", async () => {
    // Given an existing schema with a fixed-length array, as kept when appending a signature
    const types = {
      Split: [{ name: "legs", type: "Leg[2]" }],
      Leg: [
        { name: "share", type: "string" },
        { name: "count", type: "uint256" }
      ]
    };
    const params = {
      legs: [
        { share: 0.25, count: 1 },
        { share: 0.75, count: 2 }
      ]
    };

    // When
    const signingValue = valueForTypedDataSigning(types, "Split", params);
    const wallet = new ethers.Wallet("0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef");
    const signature = await wallet.signTypedData({ name: "GalaChain" }, types, signingValue);

    // Then
    expect(signingValue.legs).toEqual([
      { share: "0.25", count: 1 },
      { share: "0.75", count: 2 }
    ]);
    expect(ethers.verifyTypedData({ name: "GalaChain" }, types, signingValue, signature)).toBe(
      wallet.address
    );
  });

  it("signs a representative DTO with generated types and verifies it", async () => {
    // Given a DTO exercising every supported scalar shape: strings, a boolean, a positive
    // and a negative integer, a fractional number (signed as a string), an integer array
    // and a nested struct.
    const params = {
      name: "representative",
      enabled: true,
      count: 7,
      delta: -3,
      burnPercentage: 0.9,
      amounts: [1, 2, 3],
      tokenInstance: { collection: "GALA", instance: "0" },
      uniqueKey: "representative-1"
    };
    const domain = { name: "GalaChain" };
    const wallet = new ethers.Wallet("0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef");

    // When the DTO is signed with the generated types and verified through the SDK verifier
    const types = generateEIP712Types("Representative", params);
    const signingValue = valueForTypedDataSigning(types, "Representative", params);
    const signature = await wallet.signTypedData(domain, types, signingValue);
    const recovered = signatures.recoverPublicKey(signature, { ...params, types, domain });

    // Then the generated types pass the scalar-coverage checks and recover the signer
    expect(types.Representative).toEqual([
      { name: "name", type: "string" },
      { name: "enabled", type: "bool" },
      { name: "count", type: "uint256" },
      { name: "delta", type: "int256" },
      { name: "burnPercentage", type: "string" },
      { name: "amounts", type: "uint256[]" },
      { name: "tokenInstance", type: "tokenInstance" },
      { name: "uniqueKey", type: "string" }
    ]);
    expect("0x" + signatures.getEthAddress(recovered)).toBe(wallet.address);
  });

  it("rejects a non-finite numeric array element regardless of its position", () => {
    // Given
    const paramsWithFiniteFirst = { values: [0.5, Infinity] };
    const paramsWithFiniteLast = { values: [Infinity, 0.5] };

    // When & Then
    expect(() => generateEIP712Types("Values", paramsWithFiniteFirst)).toThrow(
      "Unsupported type, number, value: Infinity"
    );
    expect(() => generateEIP712Types("Values", paramsWithFiniteLast)).toThrow(
      "Unsupported type, number, value: Infinity"
    );
  });

  it("does not treat inherited property names as existing types", async () => {
    const params = {
      constructor: { label: "kept" },
      toString: "text"
    };

    const types = generateEIP712Types("toString", params);

    expect(types.toString).toEqual([
      { name: "constructor", type: "constructor" },
      { name: "toString", type: "string" }
    ]);
    expect(types.constructor).toEqual([{ name: "label", type: "string" }]);

    const domain = { name: "GalaChain" };
    const wallet = new ethers.Wallet("0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef");
    const signature = await wallet.signTypedData(domain, types, params);
    expect(signature).toMatch(/^0x[a-fA-F0-9]{130}$/);
  });

  it("signs the original numeric value through the signing client", async () => {
    const client = new SigningClient("0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef", {
      channel: "asset-channel",
      chaincode: "basic-asset",
      contract: "GalaChainToken"
    });
    const signed = (await client.sign("FeeSplit", {
      feeCode: "SPLIT",
      burnPercentage: 0.9,
      transferPercentages: [] as unknown[]
    })) as unknown as {
      burnPercentage: number;
      signature: string;
      types: { FeeSplit: Array<{ name: string; type: string }> };
    };

    expect(signed.burnPercentage).toBe(0.9);
    expect(signed.signature).toMatch(/^0x[a-fA-F0-9]{130}$/);
    expect(signed.types.FeeSplit).toEqual(
      expect.arrayContaining([
        { name: "burnPercentage", type: "string" },
        { name: "transferPercentages", type: "string[]" }
      ])
    );
  });

  it("rejects an object array whose elements set different fields", () => {
    // Given
    const params = {
      tokenInstances: [
        { quantity: "1", tokenInstanceKey: { collection: "GALA", instance: "0" } },
        { quantity: "2", owner: "eth|abc", tokenInstanceKey: { collection: "GALA", instance: "1" } }
      ]
    };

    // When & Then
    expect(() => generateEIP712Types("LockTokens", params)).toThrow(
      "Cannot sign LockTokens.tokenInstances as EIP-712 typed data: its objects must all have the same " +
        'fields, and "owner" is set on some but not all of them. Set "owner" on every object, or sign ' +
        "with personal sign."
    );
  });

  it("rejects nested objects in an array that set different fields", () => {
    // Given
    const params = {
      tokenInstances: [
        { quantity: "1", tokenInstanceKey: { collection: "GALA", instance: "0" } },
        { quantity: "2", tokenInstanceKey: { collection: "GALA", instance: "1", type: "none" } }
      ]
    };

    // When & Then
    expect(() => generateEIP712Types("LockTokens", params)).toThrow(
      "Cannot sign LockTokens.tokenInstances.tokenInstanceKey as EIP-712 typed data: its objects must " +
        'all have the same fields, and "type" is set on some but not all of them.'
    );
  });

  it("signs and verifies an object array whose elements set the same optional field", async () => {
    // Given
    const params = {
      tokenInstances: [
        { quantity: "1", owner: "eth|abc", tokenInstanceKey: { collection: "GALA", instance: "0" } },
        { quantity: "2", owner: "eth|def", tokenInstanceKey: { collection: "GALA", instance: "1" } }
      ],
      uniqueKey: "lock-1"
    };
    const wallet = new ethers.Wallet("0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef");
    const domain = { name: "GalaChain" };

    // When
    const types = generateEIP712Types("LockTokens", params);
    const signature = await wallet.signTypedData(domain, types, params);

    // Then
    expect(types.tokenInstances).toEqual([
      { name: "quantity", type: "string" },
      { name: "owner", type: "string" },
      { name: "tokenInstanceKey", type: "tokenInstanceKey" }
    ]);
    const recovered = signatures.recoverPublicKey(signature, { ...params, types, domain });
    expect("0x" + signatures.getEthAddress(recovered)).toBe(wallet.address);
  });

  it("allows a repeated nested name with the same fields and signs it", async () => {
    // Given
    const tokenInstance = (instance: string) => ({ collection: "GALA", category: "Unit", instance });
    const params = {
      offered: [{ quantity: "1", tokenInstance: tokenInstance("0") }],
      wanted: [{ quantity: "2", tokenInstance: tokenInstance("1") }],
      uniqueKey: "swap-1"
    };
    const wallet = new ethers.Wallet("0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef");
    const domain = { name: "GalaChain" };

    // When
    const types = generateEIP712Types("RequestTokenSwap", params);
    const signature = await wallet.signTypedData(domain, types, params);

    // Then
    expect(types.RequestTokenSwap).toEqual([
      { name: "offered", type: "offered[]" },
      { name: "wanted", type: "wanted[]" },
      { name: "uniqueKey", type: "string" }
    ]);
    expect(types.tokenInstance).toEqual([
      { name: "collection", type: "string" },
      { name: "category", type: "string" },
      { name: "instance", type: "string" }
    ]);
    const recovered = signatures.recoverPublicKey(signature, { ...params, types, domain });
    expect("0x" + signatures.getEthAddress(recovered)).toBe(wallet.address);
  });

  it("disambiguates a repeated nested name with different fields", async () => {
    // Given
    const params = {
      offered: { tokenInstance: { collection: "GALA" } },
      wanted: { tokenInstance: { collection: "GALA", instance: "1" } }
    };
    const domain = { name: "GalaChain" };
    const wallet = new ethers.Wallet("0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef");

    // When
    const types = generateEIP712Types("RequestTokenSwap", params);
    const signature = await wallet.signTypedData(domain, types, params);

    // Then
    expect(types.offered).toEqual([{ name: "tokenInstance", type: "tokenInstance" }]);
    expect(types.wanted).toEqual([{ name: "tokenInstance", type: "tokenInstance_RequestTokenSwap_wanted" }]);
    expect(types.tokenInstance).toEqual([{ name: "collection", type: "string" }]);
    expect(types.tokenInstance_RequestTokenSwap_wanted).toEqual([
      { name: "collection", type: "string" },
      { name: "instance", type: "string" }
    ]);
    expect(ethers.verifyTypedData(domain, types, params, signature)).toBe(wallet.address);
  });

  it("replaces only a leading 0x when converting to a GalaChain address", () => {
    // When & Then
    expect(ethereumToGalaChainAddress("0x8ba1f109551bD432803012645Ac136ddd64DBA72")).toBe(
      "eth|8ba1f109551bD432803012645Ac136ddd64DBA72"
    );
    expect(ethereumToGalaChainAddress("8b0x1f109551bD432803012645Ac136ddd64DBA72")).toBe(
      "8b0x1f109551bD432803012645Ac136ddd64DBA72"
    );
    expect(ethereumToGalaChainAddress("")).toBe("");
  });
});

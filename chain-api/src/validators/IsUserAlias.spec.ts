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
import { ChainCallDTO, UserAlias, createValidDTO } from "../types";
import { generateSchema, signatures } from "../utils";
import { IsUserAlias } from "./IsUserAlias";

class TestDto extends ChainCallDTO {
  @IsUserAlias()
  user: UserAlias;
}

class TestClientDto extends ChainCallDTO {
  @IsUserAlias({ clientAliasOnly: true })
  user: UserAlias;
}

class TestArrayDto extends ChainCallDTO {
  @IsUserAlias({ each: true })
  users: UserAlias[];
}

const validEthAddress = "0abB6F637a51eb26665e0DeBc5CE8A84e1fa8AC3";
const lowerCasedEth = validEthAddress.toLowerCase();
const invalidChecksumEth = validEthAddress.replace("a", "A");

test.each<[string, string, string]>([
  ["valid legacy alias", "client|123", "client|123"],
  ["valid legacy service alias", "service|123", "service|123"],
  ["valid legacy alias ($ in id)", "client|12$34", "client|12$34"],
  ["valid service alias ($ in id)", "service|12$34", "service|12$34"],
  ["valid client alias (astral character in id)", "client|12\u{1F600}34", "client|12\u{1F600}34"],
  ["valid eth alias", `eth|${validEthAddress}`, `eth|${validEthAddress}`],
  ["valid bridge (eth)", `EthereumBridge`, `EthereumBridge`],
  ["valid bridge (ton)", `TonBridge`, `TonBridge`],
  ["valid bridge (solana)", `SolanaBridge`, `SolanaBridge`],
  ["valid bridge (GalaChain)", `GalaChainBridge-42`, `GalaChainBridge-42`]
])("%s", async (label, input, expected) => {
  // Given
  const plain = { user: input as UserAlias };

  // When
  const validated = await createValidDTO(TestDto, plain);

  // Then
  expect(validated.user).toBe(expected);
});

test.each<[string, string, string]>([
  ["invalid client alias (multiple |)", "client|123|45", "Expected string following the format"],
  ["invalid client alias (empty id)", "client|", "Expected string following the format"],
  ["invalid client alias (NUL in id)", `client|12\u000034`, "Expected string following the format"],
  ["invalid client alias (U+10FFFF in id)", `client|12\u{10FFFF}34`, "Expected string following the format"],
  [
    "invalid service alias (U+10FFFF in id)",
    `service|12\u{10FFFF}34`,
    "Expected string following the format"
  ],
  [
    "invalid client alias (lone high surrogate in id)",
    `client|12\uD80034`,
    "Expected string following the format"
  ],
  [
    "invalid client alias (lone low surrogate in id)",
    `client|12\uDC0034`,
    "Expected string following the format"
  ],
  [
    "invalid service alias (lone high surrogate in id)",
    `service|12\uD80034`,
    "Expected string following the format"
  ],
  ["invalid eth alias (lower-cased eth)", `eth|${lowerCasedEth}`, "'eth|' must end with valid checksumed"],
  ["invalid eth alias (0x prefix)", `eth|0x${validEthAddress}`, "'eth|' must end with valid checksumed"],
  ["invalid eth alias (invalid eth)", "eth|123", "'eth|' must end with valid checksumed"],
  ["invalid value (pure eth addr)", validEthAddress, "Expected string following the format"],
  ["invalid bridge (external)", "GoldenGateBridge", "Expected string following the format"],
  ["invalid bridge (GalaChain)", "GalaChainBridge-A", "Expected string following the format"]
])("%s", async (label, input, expectedError) => {
  // Given
  const plain = { user: input as UserAlias };

  // When
  const failed = createValidDTO(TestDto, plain);

  // Then
  await expect(failed).rejects.toThrow(expectedError);
});

it("should validate array of user aliases", async () => {
  // Given
  const validPlain = {
    users: ["client|123", `eth|${validEthAddress}`, `EthereumBridge`, `GalaChainBridge-42`] as UserAlias[]
  };

  const invalidPlain = {
    users: ["client|123", `eth|${invalidChecksumEth}`, "EthereumBridge"] as UserAlias[]
  };

  // When
  const valid = await createValidDTO(TestArrayDto, validPlain);
  const invalid = createValidDTO(TestArrayDto, invalidPlain);

  // Then
  expect(valid.users).toEqual(validPlain.users);
  await expect(invalid).rejects.toThrow(`users property with values eth|${invalidChecksumEth} are not valid`);
});

it("should bound an oversized value in the error message", async () => {
  // Given
  const oversizedValue = "a".repeat(200);
  const plain = { user: oversizedValue as UserAlias };

  // When
  const failed = createValidDTO(TestDto, plain);

  // Then
  await expect(failed).rejects.toThrow(`${"a".repeat(64)}...`);
  await expect(failed).rejects.not.toThrow(oversizedValue);
});

it("should escape a control character in the error message", async () => {
  // Given
  const valueWithControlChar = "client|12" + String.fromCharCode(0) + "34";
  const plain = { user: valueWithControlChar as UserAlias };

  // When
  const failed = createValidDTO(TestDto, plain);

  // Then
  await expect(failed).rejects.toThrow("client|12\\x0034");
  await expect(failed).rejects.not.toThrow(valueWithControlChar);
});

it("should cap the number of invalid values listed for an array", async () => {
  // Given
  const invalidPlain = {
    users: ["bad1", "bad2", "bad3", "bad4", "bad5", "bad6", "bad7"] as UserAlias[]
  };

  // When
  const failed = createValidDTO(TestArrayDto, invalidPlain);

  // Then
  await expect(failed).rejects.toThrow("bad1, bad2, bad3, bad4, bad5, and 2 more");
  await expect(failed).rejects.not.toThrow("bad6");
});

it("should check the eth alias format only once when building the error message", async () => {
  // Given
  const checksumSpy = jest.spyOn(signatures, "isChecksumedEthAddress");
  const plain = { user: `eth|${lowerCasedEth}` as UserAlias };

  // When
  const failed = createValidDTO(TestDto, plain);
  await expect(failed).rejects.toThrow("'eth|' must end with valid checksumed");

  // Then
  expect(checksumSpy).toHaveBeenCalledTimes(1);
  checksumSpy.mockRestore();
});

it("should check each eth alias in an array only once when building the error message", async () => {
  // Given
  const checksumSpy = jest.spyOn(signatures, "isChecksumedEthAddress");
  const plain = { users: [`eth|${lowerCasedEth}`, "client|valid"] as UserAlias[] };

  // When
  const failed = createValidDTO(TestArrayDto, plain);
  await expect(failed).rejects.toThrow("are not valid GalaChain user aliases");

  // Then
  expect(checksumSpy).toHaveBeenCalledTimes(1);
  checksumSpy.mockRestore();
});

it("should validate client alias only", async () => {
  // Given
  const validPlain = { user: "client|123" as UserAlias };
  const invalidPlain = { user: "service|123" as UserAlias };

  // When
  const valid = await createValidDTO(TestClientDto, validPlain);
  const invalid = createValidDTO(TestClientDto, invalidPlain);

  // Then
  expect(valid.user).toBe(validPlain.user);
  await expect(invalid).rejects.toThrow(`Only string following the format of 'client|<user-id>' is allowed`);
});

it("should reject an array where a single alias is required", async () => {
  const empty = createValidDTO(TestDto, { user: [] as unknown as UserAlias });
  const nested = createValidDTO(TestDto, { user: [["client|123"]] as unknown as UserAlias });

  await expect(empty).rejects.toThrow(/user/);
  await expect(nested).rejects.toThrow(/user/);
});

it("should support schema generation", () => {
  // When
  const schema1 = generateSchema(TestDto);
  const schema2 = generateSchema(TestArrayDto);

  // Then
  expect(schema1).toEqual(
    expect.objectContaining({
      properties: expect.objectContaining({
        user: {
          type: "string",
          description: expect.stringContaining("Allowed value is string following the format")
        }
      })
    })
  );
  expect(schema2).toEqual(
    expect.objectContaining({
      properties: expect.objectContaining({
        users: {
          type: "array",
          items: {
            type: "string",
            description: expect.stringContaining("Allowed value is string following the format")
          }
        }
      })
    })
  );
});

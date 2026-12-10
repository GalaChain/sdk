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
import { mkdtempSync, writeFileSync } from "fs";
import { writeFile } from "fs/promises";
import os from "os";
import path from "path";

import signatures from "../../signatures";
import DtoSign from "./index";

jest.mock("fs/promises", () => ({
  writeFile: jest.fn()
}));

jest.setTimeout(10000);

const dataTestJson = `{
  "tokenClass": {
    "collection": "CLITest",
    "category": "Currency",
    "type": "TEST",
    "additionalKey": "none"
  }
}`;

const fakePrivateKey = "45f2db331d77c0154c70be06d7d9fe00fa2b5471872f134d73a6e43c6b7e3d29";
const mockParseJsonFromStringOrFile = jest.fn(
  (): Promise<Record<string, unknown>> => Promise.resolve({ dataTestJson })
);

jest.mock("../../utils", () => ({
  ...jest.requireActual("../../utils"),
  parseStringOrFileKey: () => Promise.resolve(fakePrivateKey),
  parseJsonFromStringOrFile: () => mockParseJsonFromStringOrFile()
}));

const keyFile = path.join(mkdtempSync(path.join(os.tmpdir(), "dto-sign-")), "test-key");

describe("DtoSign Command", () => {
  beforeAll(() => {
    writeFileSync(keyFile, fakePrivateKey);
  });

  it("it should check signature field in the response", async () => {
    // Given
    const result: (string | Uint8Array)[] = [];
    jest.spyOn(process.stdout, "write").mockImplementation((v) => {
      result.push(v);
      return true;
    });

    const target = keyFile;

    // When
    await DtoSign.run([target, dataTestJson]);

    // Then
    expect(result.join()).toContain(`tokenClass`);
    expect(result.join()).toContain(`signature`);
  });

  it("it should check DER signature field in the response", async () => {
    // Given
    const result: (string | Uint8Array)[] = [];
    jest.spyOn(process.stdout, "write").mockImplementation((v) => {
      result.push(v);
      return true;
    });

    const target = keyFile;

    // When
    await DtoSign.run([target, dataTestJson, "-d"]);

    // Then
    expect(result.join()).toContain(`tokenClass`);
    expect(result.join()).toContain(`signature`);
    expect(result.join()).toContain(signatures.getPublicKey(fakePrivateKey));
  });

  it("keeps an existing signer address on a DER signature", async () => {
    // Given
    const result: (string | Uint8Array)[] = [];
    jest.spyOn(process.stdout, "write").mockImplementation((v) => {
      result.push(v);
      return true;
    });
    const signerAddress = `eth|${signatures.getEthAddress(signatures.getPublicKey(fakePrivateKey))}`;
    mockParseJsonFromStringOrFile.mockResolvedValueOnce({
      tokenClass: { collection: "CLITest" },
      signerAddress
    });

    // When
    await DtoSign.run([keyFile, dataTestJson, "-d"]);

    // Then
    const output = result.join("");
    expect(output).toContain(signerAddress);
    expect(output).not.toContain("signerPublicKey");
  });

  it("leaves a stable eth| alias to be resolved on chain on a DER signature", async () => {
    // Given - an eth| account keeps its alias after rotating to a different key
    const result: (string | Uint8Array)[] = [];
    jest.spyOn(process.stdout, "write").mockImplementation((v) => {
      result.push(v);
      return true;
    });
    const otherAddress = signatures.getEthAddress(signatures.getPublicKey("11".repeat(32)));
    mockParseJsonFromStringOrFile.mockResolvedValueOnce({
      tokenClass: { collection: "CLITest" },
      signerAddress: `eth|${otherAddress}`
    });

    // When
    await DtoSign.run([keyFile, dataTestJson, "-d"]);

    // Then
    expect(result.join("")).toContain(`eth|${otherAddress}`);
  });

  it("refuses to add a signer public key after a new-key proof on a DER signature", async () => {
    // Given
    mockParseJsonFromStringOrFile.mockResolvedValueOnce({
      publicKey: "new-key",
      publicKeySignature: "proof-made-without-signer-identity"
    });

    // When & Then
    await expect(DtoSign.run([keyFile, dataTestJson, "-d"])).rejects.toThrow(
      /after publicKeySignature was created/
    );
  });

  it("rejects a signer address that does not match the key on a DER signature", async () => {
    // Given
    const otherAddress = signatures.getEthAddress(signatures.getPublicKey("11".repeat(32)));
    mockParseJsonFromStringOrFile.mockResolvedValueOnce({
      tokenClass: { collection: "CLITest" },
      signerAddress: `0x${otherAddress}`
    });

    // When & Then
    await expect(DtoSign.run([keyFile, dataTestJson, "-d"])).rejects.toThrow(
      /signerAddress in the DTO .* does not match the signing key/
    );
  });

  it("accepts a matching compressed signer public key on a DER signature", async () => {
    // Given
    jest.spyOn(process.stdout, "write").mockImplementation(() => true);
    const compressed = signatures.getCompactBase64PublicKey(signatures.getPublicKey(fakePrivateKey));
    mockParseJsonFromStringOrFile.mockResolvedValueOnce({
      tokenClass: { collection: "CLITest" },
      signerPublicKey: compressed
    });

    // When & Then
    await expect(DtoSign.run([keyFile, dataTestJson, "-d"])).resolves.toBeUndefined();
  });

  it("rejects a signer public key that does not match the key on a DER signature", async () => {
    // Given
    mockParseJsonFromStringOrFile.mockResolvedValueOnce({
      tokenClass: { collection: "CLITest" },
      signerPublicKey: signatures.getPublicKey("11".repeat(32))
    });

    // When & Then
    await expect(DtoSign.run([keyFile, dataTestJson, "-d"])).rejects.toThrow(
      /signerPublicKey in the DTO does not match the signing key/
    );
  });

  it("does not attach a signer identity when only the DER signature is requested", async () => {
    const der = jest.spyOn(signatures, "getDERSignature");
    jest.spyOn(process.stdout, "write").mockImplementation(() => true);

    await DtoSign.run([keyFile, dataTestJson, "-d", "-s"]);

    const signed = der.mock.calls[0][0] as { signerPublicKey?: string };
    expect(signed.signerPublicKey).toBeUndefined();
  });

  it("fails when the output file cannot be written", async () => {
    jest.mocked(writeFile).mockRejectedValueOnce(new Error("disk full"));

    await expect(DtoSign.run([keyFile, dataTestJson, "-o", "signed.json"])).rejects.toThrow(
      /Failed to writeFile to signed.json/
    );
  });

  it.each([
    ["64 hex chars", fakePrivateKey],
    ["0x-prefixed hex", `0x${fakePrivateKey}`],
    ["62 hex chars", fakePrivateKey.slice(2)],
    ["base64", Buffer.from(fakePrivateKey, "hex").toString("base64")]
  ])("rejects a raw private key (%s)", async (_, key) => {
    // When & Then
    await expect(DtoSign.run([key, dataTestJson])).rejects.toThrow(/Pass a path to a private key file/);
  });

  it("it should return only the signature", async () => {
    // Given
    const result: (string | Uint8Array)[] = [];
    jest.spyOn(process.stdout, "write").mockImplementation((v) => {
      result.push(v);
      return true;
    });

    const target = keyFile;

    // When
    await DtoSign.run([target, dataTestJson, "-s"]);

    // Then
    expect(result.join()).toContain(
      `4Q1j8HZWfKDL0xqqVB6O0qX965NPQ06RYixjjI6n9j5CaQ3jIW0bsDCD6ultCW4DsZpDjrYBhH5HWanGEg93ixs=`
    );
  });

  describe("with GC_NETWORK", () => {
    const original = process.env.GC_NETWORK;

    afterEach(() => {
      if (original === undefined) {
        delete process.env.GC_NETWORK;
      } else {
        process.env.GC_NETWORK = original;
      }
    });

    it("adds the stage domain name before signing", async () => {
      // Given
      process.env.GC_NETWORK = "STG";
      mockParseJsonFromStringOrFile.mockResolvedValueOnce({ quantity: "1" });
      const result: (string | Uint8Array)[] = [];
      jest.spyOn(process.stdout, "write").mockImplementation((v) => {
        result.push(v);
        return true;
      });

      // When
      await DtoSign.run([keyFile, "{}"]);

      // Then
      const signed = JSON.parse(result.join("").trim()) as { domainName?: string; signature: string };
      expect(signed.domainName).toBe("GalaChainStage");
      const { signature, ...payload } = signed;
      const publicKey = signatures.getPublicKey(fakePrivateKey);
      expect(signatures.isValid(Buffer.from(signature, "base64").toString("hex"), payload, publicKey)).toBe(
        true
      );
    });

    it("refuses to add the domain name to a DTO carrying a new-key proof", async () => {
      // Given
      process.env.GC_NETWORK = "STG";
      mockParseJsonFromStringOrFile.mockResolvedValueOnce({
        publicKey: "new-key",
        publicKeySignature: "proof-made-without-domain"
      });

      // When & Then
      await expect(DtoSign.run([keyFile, "{}"])).rejects.toThrow(
        /carries a new-key proof created without it/
      );
    });

    it("adds the domain name when the typed-data fields are not objects", async () => {
      // Given
      process.env.GC_NETWORK = "STG";
      mockParseJsonFromStringOrFile.mockResolvedValueOnce({ quantity: "1", domain: "x", types: "y" });
      const result: (string | Uint8Array)[] = [];
      jest.spyOn(process.stdout, "write").mockImplementation((v) => {
        result.push(v);
        return true;
      });

      // When
      await DtoSign.run([keyFile, "{}"]);

      // Then
      expect(JSON.parse(result.join("").trim()).domainName).toBe("GalaChainStage");
    });

    it("adds nothing on mainnet", async () => {
      // Given
      process.env.GC_NETWORK = "MNT";
      mockParseJsonFromStringOrFile.mockResolvedValueOnce({ quantity: "1" });
      const result: (string | Uint8Array)[] = [];
      jest.spyOn(process.stdout, "write").mockImplementation((v) => {
        result.push(v);
        return true;
      });

      // When
      await DtoSign.run([keyFile, "{}"]);

      // Then
      expect(JSON.parse(result.join("").trim())).not.toHaveProperty("domainName");
    });

    it("refuses to print only a signature over a payload it had to change", async () => {
      // Given
      process.env.GC_NETWORK = "DEV";
      mockParseJsonFromStringOrFile.mockResolvedValueOnce({ quantity: "1" });

      // When & Then
      await expect(DtoSign.run([keyFile, "{}", "-s"])).rejects.toThrow(
        'GC_NETWORK requires "domainName": "GalaChainDev" in the DTO.'
      );
    });
  });
});

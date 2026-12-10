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
import { Args, Flags } from "@oclif/core";

import { writeFile } from "fs/promises";

import BaseCommand from "../../base-command";
import signatures, { serialize } from "../../signatures";
import { assertPrivateKeyFileArg, parseJsonFromStringOrFile, parseStringOrFileKey } from "../../utils";

/**
 * Domain name to add for GC_NETWORK: GalaChainStage on STG and GalaChainDev on DEV.
 * Mainnet, or no GC_NETWORK, adds nothing.
 */
function signingDomainNameToStamp(): string | undefined {
  const network = process.env.GC_NETWORK?.trim();
  if (network === "STG") {
    return "GalaChainStage";
  }
  if (network === "DEV") {
    return "GalaChainDev";
  }
  return undefined;
}

export default class DtoSign extends BaseCommand<typeof DtoSign> {
  static override aliases = ["dto:sign"];

  static override description =
    "DTO (Data Transfer Object) signing. With GC_NETWORK set to STG or DEV, the signing domain " +
    "name for that network is added to the DTO as domainName before signing.";

  static override examples = [
    `galachain dto:sign -o=output/path ./testkey '{
      "tokenClass": {
        "collection": "CLITest",
        "category": "Currency",
      }
    }'`,
    "galachain dto:sign ./testkey dto.json -o=output/path",
    "galachain dto:sign ./testkey dto.json -d",
    "galachain dto:sign ./testkey dto.json -s -o=output/path -d"
  ];

  static override flags = {
    outputFile: Flags.string({
      char: "o",
      description:
        "(optional) File path to an output directory where the signed DTO JSON file will be written. " +
        "If not provided, signed DTO will be printed to stdout."
    }),
    derSignature: Flags.boolean({
      char: "d",
      default: false,
      description: "(optional) If provided, the signature will be used as DER format."
    }),
    onlySignature: Flags.boolean({
      char: "s",
      default: false,
      description:
        "(optional) If provided, only the signature will be printed to stdout or written to a file."
    })
  };

  static override args = {
    key: Args.string({
      char: "k",
      description: "Path to the private key file.",
      required: true
    }),
    data: Args.string({
      char: "D",
      description:
        "Data representing an unsigned DTO object you wish to sign. Provide a JSON string " +
        "or a path to a valid JSON file.",
      required: true
    })
  };

  async run(): Promise<void> {
    const { flags, args } = await this.parse(DtoSign);

    try {
      assertPrivateKeyFileArg(args.key);
    } catch (e) {
      this.error((e as Error).message, { exit: 1 });
    }

    const privateKey = (await parseStringOrFileKey(args.key)) as string;
    const keyBuffer = signatures.normalizePrivateKey(privateKey);

    const dto = (await parseJsonFromStringOrFile(args.data)) as {
      signature?: string;
      signerPublicKey?: string;
      signerAddress?: string;
      publicKeySignature?: string;
      domainName?: string;
      domain?: unknown;
      types?: unknown;
    };

    // Stage and development deployments accept only signatures that name them in domainName.
    const domainName = signingDomainNameToStamp();
    const isObject = (value: unknown) => value !== null && typeof value === "object" && !Array.isArray(value);
    const isTypedData = isObject(dto.domain) && isObject(dto.types);
    if (domainName !== undefined && dto.domainName === undefined && !isTypedData) {
      if (dto.publicKeySignature !== undefined) {
        this.error(
          `GC_NETWORK requires "domainName": "${domainName}", but the DTO carries a new-key proof ` +
            "created without it. Add domainName before creating the proof, then sign again.",
          { exit: 1 }
        );
      }
      if (flags.onlySignature) {
        this.error(
          `GC_NETWORK requires "domainName": "${domainName}" in the DTO. Add it to the DTO before ` +
            "signing, so the signature covers the payload you send.",
          { exit: 1 }
        );
      }
      dto.domainName = domainName;
    }

    // A DER signature does not allow to recover the public key, so a mismatching
    // signer identity would only be detected on chain.
    if (flags.derSignature) {
      const mismatch = this.getSignerIdentityMismatch(dto, privateKey);
      if (mismatch) {
        this.error(mismatch, { exit: 1 });
      }
    }

    if (
      flags.derSignature &&
      !flags.onlySignature &&
      dto.signerPublicKey === undefined &&
      dto.signerAddress === undefined
    ) {
      // A new-key proof covers the DTO as it was when it was made; adding the signer
      // identity now would leave the proof over a different payload.
      if (dto.publicKeySignature !== undefined) {
        this.error(
          "DER signing would add signerPublicKey after publicKeySignature was created. Add " +
            "signerPublicKey (or signerAddress) to the DTO before creating the new-key proof, then sign again.",
          { exit: 1 }
        );
      }
      dto.signerPublicKey = signatures.getPublicKey(privateKey);
    }

    dto.signature = flags.derSignature
      ? signatures.getDERSignature(dto, keyBuffer)
      : signatures.getSignature(dto, keyBuffer);
    dto.signature = Buffer.from(dto.signature, "hex").toString("base64");

    const output = flags.onlySignature ? dto.signature : serialize(dto);

    if (flags.outputFile) {
      try {
        await writeFile(flags.outputFile, output, "utf-8");
      } catch (e) {
        this.error(`Failed to writeFile to ${flags.outputFile}. ${e}`, { exit: 1 });
      }
    } else {
      this.log(output);
    }
  }

  private getSignerIdentityMismatch(
    dto: { signerPublicKey?: string; signerAddress?: string },
    privateKey: string
  ): string | undefined {
    const publicKey = signatures.getPublicKey(privateKey);

    if (dto.signerPublicKey !== undefined) {
      let provided: string;
      try {
        provided = signatures.getNonCompactHexPublicKey(dto.signerPublicKey);
      } catch (e) {
        return `Invalid signerPublicKey in the DTO: ${(e as Error).message}`;
      }
      if (provided !== publicKey) {
        return "signerPublicKey in the DTO does not match the signing key.";
      }
    }

    if (dto.signerAddress !== undefined) {
      // Only a bare eth address names a key and can be checked locally. Aliases, including
      // eth|<address>, which keeps naming the account after it rotates to a new key, are
      // resolved on chain.
      const ethAddress = /^(0x)?([0-9a-fA-F]{40})$/.exec(dto.signerAddress)?.[2];
      if (
        ethAddress !== undefined &&
        ethAddress.toLowerCase() !== signatures.getEthAddress(publicKey).toLowerCase()
      ) {
        return `signerAddress in the DTO (${dto.signerAddress}) does not match the signing key.`;
      }
    }

    return undefined;
  }
}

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
import { Args, Flags, ux } from "@oclif/core";

import { nanoid } from "nanoid";

import BaseCommand from "../../base-command";
import { ChaincodeInfoDto } from "../../dto";
import {
  deployChaincode,
  getChaincodeDefinition,
  getChaincodeImageInfo,
  getDeploymentResponse,
  getPrivateKey
} from "../../galachain-utils";

const DEFAULT_DEPLOYMENT_DEADLINE_MS = 5 * 60 * 1000;

class TerminalDeploymentError extends Error {}

export default class Deploy extends BaseCommand<typeof Deploy> {
  static override description =
    "Schedules deployment of published chaincode Docker image to GalaChain TNT network.";

  static override examples = [
    "galachain deploy registry.image.name:latest",
    "galachain deploy registry.image.name:latest ./dev-private-key",
    "galachain deploy registry.image.name:latest c0fb1924408d936fb7cd0c86695885df4f66861621b5c8660df3924c4d09dd79"
  ];

  static override flags = {
    mnt: Flags.boolean({
      description: "Get info from MNT network instead of TNT (not supported yet)."
    }),
    "no-prompt": Flags.boolean({
      description: "Do not prompt for confirmation."
    })
  };

  static override args = {
    imageTag: Args.string({
      char: "i",
      description: "Image tag to deploy. It should follow the pattern imageName:version.",
      required: true
    }),
    developerPrivateKey: Args.string({
      char: "k",
      description:
        "Path to the developer's private key file used to sign the request. " +
        "If not provided as an argument, the command will try to read the private key " +
        "from the environment variable DEV_PRIVATE_KEY, or from the default location " +
        "(~/.gc-keys/<chaincode-name>/gc-dev-key), or will ask for it in a prompt.",
      required: false
    })
  };

  async run(): Promise<void> {
    const { args, flags } = await this.parse(Deploy);

    const imageTag = args.imageTag;
    // eslint-disable-next-line
    const imageTagRegex = /^[a-zA-Z0-9\.?][+\/?a-zA-Z0-9_.-]+\:.{0,127}$/;
    if (!imageTagRegex.test(imageTag)) {
      this.error(`The image tag ${imageTag} is not valid. It should follow the pattern imageName:version.`);
    }

    const chaincode = await getChaincodeDefinition();
    const developerPrivateKey = await getPrivateKey(args.developerPrivateKey, chaincode.name);

    try {
      this.log(`Verifying Docker image ${imageTag}...`);
      const imageInspectionStart = Date.now();
      const { contracts, imageDigest } = getChaincodeImageInfo(imageTag, deploymentDeadlineMs());
      const imageInspectionDurationMs = Date.now() - imageInspectionStart;

      if (contracts.length === 0) {
        throw new Error("No contracts found in the Docker image.");
      }

      this.log(`\n  Chaincode:    ${chaincode.name}`);
      this.log(`  Image:        ${imageTag}`);
      this.log(`  Image SHA256: ${imageDigest}`);

      const nameList = contracts.map((c) => `\n   - ${c.contractName}`).join("");
      this.log(`  Contracts: ${nameList}\n`);

      if (!flags["no-prompt"]) {
        const prompt = `Are you sure you want to deploy the chaincode ${chaincode.name} to TNT? (y/n)`;
        if (!(await ux.confirm(prompt))) {
          this.log("Deployment cancelled.");
          return;
        }
      }

      const remainingDeadlineMs = deploymentDeadlineMs() - imageInspectionDurationMs;
      if (remainingDeadlineMs <= 0) {
        throw new Error("Deployment command deadline exceeded before the deployment request was signed.");
      }
      const controller = new AbortController();
      const deadline = setTimeout(() => controller.abort(), remainingDeadlineMs);
      const operationId = nanoid();
      this.log(`Operation ID: ${operationId}`);
      try {
        await deployChaincode({
          privateKey: developerPrivateKey,
          operationId,
          imageTag,
          imageDigest,
          chaincode: chaincode.name,
          contracts,
          signal: controller.signal
        });

        this.log(`Deployment scheduled to TNT. Waiting for deployment to complete...`);

        const pollInterval = process.env.NODE_ENV === "test" ? 100 : 1500;
        const maxAttempts = process.env.NODE_ENV === "test" ? 4 : 100;

        await this.verifyDeploymentStatus(
          developerPrivateKey,
          chaincode.name,
          operationId,
          imageTag,
          imageDigest,
          maxAttempts,
          pollInterval,
          undefined,
          controller.signal
        );
      } catch (error) {
        if (controller.signal.aborted) {
          throw new Error(`Deployment command deadline exceeded. (operation ID: ${operationId})`);
        }
        throw error;
      } finally {
        clearTimeout(deadline);
      }
    } catch (error) {
      this.error(`${error?.message ?? error}`);
    }
  }

  private async verifyDeploymentStatus(
    privateKey: string,
    chaincodeName: string,
    operationId: string,
    imageTag: string,
    imageDigest: string,
    attemptsLeft: number,
    interval: number,
    lastInfo: ChaincodeInfoDto | undefined,
    signal: AbortSignal
  ): Promise<void> {
    if (signal.aborted) {
      throw new Error(`Deployment command deadline exceeded. (operation ID: ${operationId})`);
    }
    if (attemptsLeft <= 0) {
      if (lastInfo) {
        this.log(`\nDeployment verification timeout. Final status:`);
        this.log(`${JSON.stringify(lastInfo, null, 2)}`);
      }
      this.error(
        new TerminalDeploymentError(`Deployment status was not verified. (operation ID: ${operationId})`)
      );
      return;
    }

    try {
      if (attemptsLeft < 10) {
        this.log(`Verifying deployment... (attempts left: ${attemptsLeft})`);
      } else {
        this.log(`Verifying deployment...`);
      }
      const chainCodeInfo = await getDeploymentResponse({
        privateKey,
        chaincodeName,
        operationId,
        signal
      });
      const matchesRequest =
        chainCodeInfo.operationId === operationId &&
        chainCodeInfo.chaincode === chaincodeName &&
        chainCodeInfo.imageName === imageTag &&
        chainCodeInfo.imageDigest === imageDigest;

      if (chainCodeInfo.status === "CC_DEPLOYED" && chainCodeInfo.operationId === operationId) {
        if (!matchesRequest) {
          this.log(`\nDeployment did not report the signed image.`);
          this.log(`${JSON.stringify(chainCodeInfo, null, 2)}`);
          this.error(new TerminalDeploymentError("Deployment did not report the signed image digest."));
          return;
        }

        this.log(`\nDeployment successful!`);
        this.log(`${JSON.stringify(chainCodeInfo, null, 2)}`);
        return;
      }

      if (chainCodeInfo.status === "CC_DEPLOY_FAILED" && chainCodeInfo.operationId === operationId) {
        this.log(`\nDeployment failed!`);
        this.log(`${JSON.stringify(chainCodeInfo, null, 2)}`);
        this.error(new TerminalDeploymentError("Deployment failed with status: CC_DEPLOY_FAILED"));
        return;
      }

      await abortableSleep(interval, signal);
      await this.verifyDeploymentStatus(
        privateKey,
        chaincodeName,
        operationId,
        imageTag,
        imageDigest,
        attemptsLeft - 1,
        interval,
        chainCodeInfo,
        signal
      );
    } catch (error) {
      if (signal.aborted) {
        throw new Error(`Deployment command deadline exceeded. (operation ID: ${operationId})`);
      }
      if (error instanceof TerminalDeploymentError) {
        throw error;
      }

      const errorMessage = error instanceof Error ? error.message : String(error);

      this.warn(`Error verifying deployment: ${errorMessage}`);

      await abortableSleep(interval, signal);
      await this.verifyDeploymentStatus(
        privateKey,
        chaincodeName,
        operationId,
        imageTag,
        imageDigest,
        attemptsLeft - 1,
        interval,
        lastInfo,
        signal
      );
    }
  }
}

function deploymentDeadlineMs(): number {
  const configured = Number(process.env.DEPLOYMENT_DEADLINE_MS);
  return Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_DEPLOYMENT_DEADLINE_MS;
}

// Waits between polls, but stops as soon as the deadline aborts.
export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

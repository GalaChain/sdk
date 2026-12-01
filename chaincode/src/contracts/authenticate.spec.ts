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
import { ChainCallDTO, SubmitCallDTO, asValidUserRef, signatures } from "@gala-chain/api";

import { GalaChainContext, GalaChainStub } from "../types";
import { authenticate } from "./authenticate";

jest.mock("./authenticate", () => {
  const actual = jest.requireActual("./authenticate");
  return {
    ...actual,
    authenticateAsOriginChaincode: jest.fn()
  };
});

describe("authenticate", () => {
  it("should authenticate as origin chaincode", async () => {
    // Given
    const { ctx, chaincodeId } = mockedContext();

    const dto = new SubmitCallDTO();
    dto.signerAddress = asValidUserRef(`service|${chaincodeId}`);
    dto.signature = undefined;

    const expectedUserData = {
      alias: `service|${chaincodeId}`,
      roles: [],
      signedBy: [],
      signatureQuorum: 0,
      allowedSigners: [],
      isMultisig: false
    };

    // When
    const result = await authenticate(ctx, dto, undefined);

    // Then
    expect(result).toEqual(expectedUserData);
  });

  it("should fail when chaincodeId in signed proposal does not match the expected chaincodeId", async () => {
    // Given
    const { ctx, chaincodeId } = mockedContext();

    const dto = new SubmitCallDTO();
    dto.signerAddress = asValidUserRef(`service|untrusted-chaincode`);
    dto.signature = undefined;

    const expectedErrorMessage = `Chaincode authorization failed. Got DTO with signerAddress: ${dto.signerAddress}, but signed proposal has chaincodeId: ${chaincodeId}`;

    // When
    const result = authenticate(ctx, dto, undefined);

    // Then
    await expect(result).rejects.toThrow(expectedErrorMessage);
  });

  it("ignores the environment override when authenticating as origin chaincode", async () => {
    // Given
    const savedOverride = process.env.GC_CHAINCODE_ID;
    process.env.GC_CHAINCODE_ID = "configured-destination";

    try {
      const { ctx } = mockedContext();

      // The signer claims the configured override, not the proposal's chaincode id.
      const dto = new SubmitCallDTO();
      dto.signerAddress = asValidUserRef(`service|configured-destination`);
      dto.signature = undefined;

      const expectedErrorMessage =
        "Chaincode authorization failed. Got DTO with signerAddress: " +
        `${dto.signerAddress}, but signed proposal has chaincodeId: basic-asset`;

      // When
      const result = authenticate(ctx, dto, undefined);

      // Then
      await expect(result).rejects.toThrow(expectedErrorMessage);
    } finally {
      if (savedOverride === undefined) {
        delete process.env.GC_CHAINCODE_ID;
      } else {
        process.env.GC_CHAINCODE_ID = savedOverride;
      }
    }
  });

  it("does not emit MISSING_SIGNER when public-key recovery throws", async () => {
    const { ctx } = mockedContext();
    const { privateKey } = signatures.genKeyPair();
    const dto = new ChainCallDTO();
    dto.uniqueKey = "k";
    Object.assign(dto, {
      domain: { name: "GalaChainDev" },
      types: { Message: [{ name: "uniqueKey", type: "string" }] }
    });
    dto.signature = signatures.getSignature(dto, signatures.normalizePrivateKey(privateKey));
    Object.assign(dto, { extra: "not-in-types" });

    await expect(authenticate(ctx, dto, undefined)).rejects.toThrow(/not declared in the signed type/);
  });
});

function mockedContext() {
  const signedProposal = {
    proposal: {
      // Same shape as the generated ChaincodeProposalPayload set by fabric-shim
      payload: {
        getInput_asU8: () =>
          Buffer.from(
            "CAESEQoAEgtiYXNpYy1hc3NldBoAGtMECh9HYWxhQ2hhaW5Ub2tlbjpDcmVhdGVUb2tlbkNsYXNzCq0EeyJkZWNpbWFscyI6MCwiZGVzY3JpcHRpb24iOiJUaGlzIGlzIGEgdGVzdCBkZXNjcmlwdGlvbiEiLCJpbWFnZSI6Imh0dHBzOi8vYXBwLmdhbGEuZ2FtZXMvX251eHQvaW1nL2dhbGEtbG9nb19ob3Jpem9udGFsX3doaXRlLjhiMDQwOWMucG5nIiwiaXNOb25GdW5naWJsZSI6dHJ1ZSwibWF4Q2FwYWNpdHkiOiIxMCIsIm1heFN1cHBseSI6IjEwIiwibmFtZSI6Ik1lZ2FBeGUiLCJuZXR3b3JrIjoiR0MiLCJzaWduYXR1cmUiOiIwYTRhODRmYWRjNDI0NDdjNjFhNjg3ZTJkNDA1YTZjNDc5ZGY3OTllMmQ4OWNkNzliNTRjMzU5MjVjZDA5ZWI3NGVlN2Q0MGYyNGIwNjg0OWExNDc2NDZjZDM0ZWM1NzY5YmE3ZmY1MjA1Nzk2ZjFhYWJjYTI2MzYyNWRiZGE3YjFiIiwic3ltYm9sIjoiTUEiLCJ0b2tlbkNsYXNzIjp7ImFkZGl0aW9uYWxLZXkiOiJub25lIiwiY2F0ZWdvcnkiOiJXZWFwb24iLCJjb2xsZWN0aW9uIjoiTWlyYW5kdXNnY29sdHNkbWppYyIsInR5cGUiOiJNZWdhQXhlIn0sInVuaXF1ZUtleSI6IkxDd2xXQmVoS3JyQnlPZytCNWtvQk92MFhGNXJRT0tQMDhxYmQ0UGZCOWM9In0YAA==",
            "base64"
          )
      }
    }
  };

  // it's encoded in the signed proposal
  const chaincodeId = "basic-asset";

  const ctx = new GalaChainContext({});

  ctx.stub = {
    getSignedProposal: () => signedProposal,
    getChannelID: () => "test-channel",
    getFunctionAndParameters: () => ({ fcn: "TestMethod", args: [] })
  } as unknown as GalaChainStub;

  return { ctx, chaincodeId };
}

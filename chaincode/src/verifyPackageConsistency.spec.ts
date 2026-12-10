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
import fs from "fs";

import {
  inspectGrpcVersions,
  installedGrpcVersions,
  verifyPackageConsistency
} from "./verifyPackageConsistency";

jest.mock("fs", () => ({
  existsSync: jest.fn(),
  readFileSync: jest.fn()
}));

describe("installedGrpcVersions", () => {
  it("finds nested dependency versions and lockfile package entries", () => {
    const versions = installedGrpcVersions({
      dependencies: {
        "@grpc/grpc-js": { version: "1.8.0" },
        fabric: {
          version: "2.0.0",
          dependencies: {
            "@grpc/grpc-js": { version: "1.9.0" }
          }
        }
      },
      packages: {
        "node_modules/@grpc/grpc-js": { version: "1.8.0" },
        "node_modules/@grpc/grpc-js/node_modules/other": { version: "0.0.1" },
        "node_modules/other/node_modules/@grpc/grpc-js": { version: "1.10.10" }
      }
    });

    expect(versions).toEqual(["1.10.10", "1.8.0", "1.9.0"]);
  });

  it("returns one version when nested copies match", () => {
    expect(
      installedGrpcVersions({
        dependencies: {
          "@grpc/grpc-js": { version: "1.10.10" },
          fabric: { dependencies: { "@grpc/grpc-js": { version: "1.10.10" } } }
        },
        packages: {
          "node_modules/@grpc/grpc-js": { version: "1.10.10" }
        }
      })
    ).toEqual(["1.10.10"]);
  });
});

describe("inspectGrpcVersions", () => {
  it("resolves aliased and linked entries", () => {
    // When
    const inspection = inspectGrpcVersions({
      dependencies: {
        "grpc-alias": { version: "npm:@grpc/grpc-js@1.8.0" }
      },
      packages: {
        "node_modules/@grpc/grpc-js": { version: "1.10.10" },
        "node_modules/grpc-alias": { name: "@grpc/grpc-js", version: "1.8.0" },
        "node_modules/other/node_modules/@grpc/grpc-js": { link: true, resolved: "vendor/grpc-js" },
        "vendor/grpc-js": { version: "1.9.0" }
      }
    });

    // Then
    expect(inspection).toEqual({ versions: ["1.10.10", "1.8.0", "1.9.0"], complete: true });
  });

  it("marks the result incomplete when an entry cannot be resolved", () => {
    // When
    const inspection = inspectGrpcVersions({
      packages: {
        "node_modules/@grpc/grpc-js": { version: "1.10.10" },
        "node_modules/other/node_modules/@grpc/grpc-js": { link: true, resolved: "missing/grpc-js" }
      }
    });

    // Then
    expect(inspection).toEqual({ versions: ["1.10.10"], complete: false });
  });
});

describe("verifyPackageConsistency", () => {
  it("does not report a clean result when some entries could not be resolved", () => {
    // Given
    jest.mocked(fs.existsSync).mockReturnValue(true);
    jest.mocked(fs.readFileSync).mockReturnValue(
      JSON.stringify({
        packages: {
          "node_modules/@grpc/grpc-js": { version: "1.10.10" },
          "node_modules/other/node_modules/@grpc/grpc-js": { link: true, resolved: "missing/grpc-js" }
        }
      })
    );
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    const log = jest.spyOn(console, "log").mockImplementation(() => undefined);

    // When
    verifyPackageConsistency();

    // Then
    expect(log.mock.calls.join("\n")).not.toContain("No conflicting versions of @grpc/grpc-js detected.");
    expect(warn.mock.calls.join("\n")).toContain("inconclusive");

    warn.mockRestore();
    log.mockRestore();
  });

  it("does not report a clean result when the lockfile cannot be read", () => {
    jest.mocked(fs.existsSync).mockReturnValue(true);
    jest.mocked(fs.readFileSync).mockImplementation(() => {
      throw new Error("EACCES");
    });
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    const log = jest.spyOn(console, "log").mockImplementation(() => undefined);

    verifyPackageConsistency();

    expect(warn.mock.calls.join("\n")).toContain("Unable to read package-lock.json");
    expect(log.mock.calls.join("\n")).not.toContain("No conflicting versions of @grpc/grpc-js detected.");

    warn.mockRestore();
    log.mockRestore();
  });

  it("does not report a clean result when the file carries version ranges instead of resolved versions", () => {
    // Given a package.json-style file (dependency ranges as strings) copied in place of the lockfile
    jest.mocked(fs.existsSync).mockReturnValue(true);
    jest.mocked(fs.readFileSync).mockReturnValue(
      JSON.stringify({
        dependencies: { "@grpc/grpc-js": "^1.10.10" }
      })
    );
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    const log = jest.spyOn(console, "log").mockImplementation(() => undefined);

    // When
    verifyPackageConsistency();

    // Then
    expect(log.mock.calls.join("\n")).not.toContain("No conflicting versions of @grpc/grpc-js detected.");
    expect(warn.mock.calls.join("\n")).toContain("inconclusive");

    warn.mockRestore();
    log.mockRestore();
  });

  it("reports a clean result only after a readable lockfile has one version", () => {
    jest.mocked(fs.existsSync).mockReturnValue(true);
    jest.mocked(fs.readFileSync).mockReturnValue(
      JSON.stringify({
        dependencies: { "@grpc/grpc-js": { version: "1.10.10" } }
      })
    );
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    const log = jest.spyOn(console, "log").mockImplementation(() => undefined);

    verifyPackageConsistency();

    expect(log.mock.calls.join("\n")).toContain("No conflicting versions of @grpc/grpc-js detected.");
    expect(warn).not.toHaveBeenCalled();

    warn.mockRestore();
    log.mockRestore();
  });
});

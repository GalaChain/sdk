/*
 * Copyright (c) Gala Games Inc. All rights reserved.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 */
import fs from "fs";
import path from "path";

/**
 * This function might be potentially expensive to run, so it should include
 * only critical checks.
 */
export function verifyPackageConsistency() {
  console.log("Verifying package consistency...");
  checkGrpcVersionConflicts();
}

function checkGrpcVersionConflicts() {
  const packageLockPath = path.resolve(process.cwd(), "package-lock.json");

  if (!fs.existsSync(packageLockPath)) {
    console.warn("No package-lock.json found. Skipping gRPC version check.");
    return;
  }

  let packageLock: unknown;
  try {
    packageLock = JSON.parse(fs.readFileSync(packageLockPath, "utf8"));
  } catch (e) {
    console.warn(`Unable to read package-lock.json. Skipping gRPC version check. ${e}`);
    return;
  }

  if (!isInspectableLockfile(packageLock)) {
    console.warn("Unable to read package-lock.json. Skipping gRPC version check.");
    return;
  }

  const { versions: uniqueVersions, complete } = inspectGrpcVersions(packageLock);

  if (uniqueVersions.length > 1) {
    console.warn(
      `Warning: Conflicting versions of @grpc/grpc-js detected: ${uniqueVersions.join(", ")}.\n` +
        "This may cause issues when starting the chaincode.\n" +
        "Please ensure that all dependencies are using the same version of @grpc/grpc-js.\n" +
        "You can try running `npm dedupe` to resolve the issue or manually update the version in your package.json.\n"
    );
  } else if (uniqueVersions.length === 1 && complete) {
    console.log("No conflicting versions of @grpc/grpc-js detected.");
  } else if (uniqueVersions.length === 1) {
    console.warn(
      "Some @grpc/grpc-js entries in package-lock.json could not be resolved to an installed version,\n" +
        "so the gRPC version check is inconclusive and was skipped.\n"
    );
  } else {
    console.warn(
      "No installed @grpc/grpc-js version found in package-lock.json.\n" +
        "The file may be incomplete or not a resolved lockfile (for example a copy of package.json),\n" +
        "so the gRPC version check is inconclusive and was skipped.\n"
    );
  }
}

const GRPC = "@grpc/grpc-js";
const ALIAS_PREFIX = `npm:${GRPC}@`;
const RESOLVED_VERSION = /^\d+\.\d+\.\d+/;

export interface GrpcVersionInspection {
  versions: string[];
  // false when some @grpc/grpc-js entry could not be resolved to an installed version
  complete: boolean;
}

export function installedGrpcVersions(packageLock: unknown): string[] {
  return inspectGrpcVersions(packageLock).versions;
}

// Collects every installed @grpc/grpc-js version, including entries installed under an alias
// (npm:@grpc/grpc-js@x) and linked entries resolved to their target. An entry that cannot be
// resolved marks the result incomplete, so one observed version is not reported as clean.
export function inspectGrpcVersions(packageLock: unknown): GrpcVersionInspection {
  const result = { versions: new Set<string>(), complete: true };
  if (packageLock && typeof packageLock === "object") {
    const lock = packageLock as { dependencies?: unknown; packages?: unknown };
    collectDependencyVersions(lock.dependencies, result);
    collectPackageVersions(lock.packages, result);
  }
  return { versions: [...result.versions].sort(), complete: result.complete };
}

function collectDependencyVersions(
  dependencies: unknown,
  result: { versions: Set<string>; complete: boolean }
): void {
  if (!dependencies || typeof dependencies !== "object") {
    return;
  }

  for (const [name, value] of Object.entries(dependencies as Record<string, unknown>)) {
    const version = value && typeof value === "object" ? (value as { version?: unknown }).version : undefined;
    if (typeof version === "string" && version.startsWith(ALIAS_PREFIX)) {
      result.versions.add(version.slice(ALIAS_PREFIX.length));
    } else if (name === GRPC) {
      if (typeof version === "string" && RESOLVED_VERSION.test(version)) {
        result.versions.add(version);
      } else {
        result.complete = false;
      }
    }
    if (value && typeof value === "object") {
      collectDependencyVersions((value as { dependencies?: unknown }).dependencies, result);
    }
  }
}

function collectPackageVersions(
  packages: unknown,
  result: { versions: Set<string>; complete: boolean }
): void {
  if (!packages || typeof packages !== "object") {
    return;
  }
  const entries = packages as Record<string, unknown>;

  for (const [name, value] of Object.entries(entries)) {
    if (!value || typeof value !== "object") {
      continue;
    }
    const entry = value as { name?: unknown; version?: unknown; link?: unknown; resolved?: unknown };
    if (!isGrpcPackagePath(name) && entry.name !== GRPC) {
      continue;
    }
    const target =
      entry.link === true && typeof entry.resolved === "string"
        ? (entries[entry.resolved] as { version?: unknown } | undefined)
        : entry;
    const version = target?.version;
    if (typeof version === "string" && RESOLVED_VERSION.test(version)) {
      result.versions.add(version);
    } else {
      result.complete = false;
    }
  }
}

function isGrpcPackagePath(name: string): boolean {
  return name === `node_modules/${GRPC}` || name.endsWith(`/node_modules/${GRPC}`);
}

function isInspectableLockfile(packageLock: unknown): boolean {
  if (!packageLock || typeof packageLock !== "object" || Array.isArray(packageLock)) {
    return false;
  }
  return "dependencies" in packageLock || "packages" in packageLock;
}

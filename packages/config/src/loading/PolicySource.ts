import { dataPath, readBoundedRegularFile } from "@cobun-oven/shared";
import { resolve } from "node:path";
import { lstatSync } from "node:fs";
import {
  loadManagedPolicy,
  ManagedPolicyTrustRootsSchema,
  type ManagedPolicy,
} from "../ManagedPolicy.js";

export interface PolicySourceOptions {
  managedPolicyTrustRoots?: Record<string, string>;
  requireSignedManagedPolicy?: boolean;
}

/** Only the conventional policy path is optional. An explicit trust requirement fails closed. */
export function readHostPolicy(
  home: string,
  env: NodeJS.ProcessEnv,
  options: PolicySourceOptions,
): ManagedPolicy | undefined {
  const configured = env.COBUN_MANAGED_POLICY;
  const path = configured ? resolve(configured) : dataPath(home, "policy.yaml");
  const requireSignature = options.requireSignedManagedPolicy
    ?? parseBooleanEnv(env.COBUN_MANAGED_POLICY_REQUIRE_SIGNATURE);
  try {
    if (!configured && !requireSignature && !lstatSync(path, { throwIfNoEntry: false }))
      return undefined;
    return loadManagedPolicy(path, {
      requireSignature,
      trustRoots: options.managedPolicyTrustRoots ?? loadManagedPolicyTrustRoots(env),
    });
  } catch {
    throw new Error(`Managed policy validation failed at ${path}.`);
  }
}

function loadManagedPolicyTrustRoots(
  env: NodeJS.ProcessEnv,
): Record<string, string> {
  const configuredPath = env.COBUN_MANAGED_POLICY_TRUST_ROOTS_FILE;
  if (!configuredPath) return {};
  const path = resolve(configuredPath);
  const raw = readBoundedRegularFile(path, 256 * 1024, {
    allowSymbolicLink: false,
  });
  if (raw === undefined) {
    throw new Error(`Managed policy trust-root file was not found: ${path}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Managed policy trust-root file must contain JSON.");
  }
  return ManagedPolicyTrustRootsSchema.parse(parsed);
}

function parseBooleanEnv(value: string | undefined): boolean {
  return value === "1" || value?.toLowerCase() === "true";
}

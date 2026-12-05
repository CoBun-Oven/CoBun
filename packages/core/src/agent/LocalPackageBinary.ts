import fs from "fs";
import path from "path";
import { createRequire } from "module";
import { readBoundedRegularFile, resolveSafePath } from "@cobun-oven/shared";
import { z } from "zod";
import type { ProjectCommandRunner } from "./ProjectCommandExecutor.js";

const PackageManifestSchema = z.object({
  name: z.string(),
  bin: z.union([z.string(), z.record(z.string(), z.string())]).optional(),
});

export async function executeLocalPackageBinary(
  cwd: string,
  packageName: string,
  binaryName: string,
  args: string[],
  execute: ProjectCommandRunner,
): Promise<{ stdout: string; stderr: string }> {
  const binaryPath = resolveLocalPackageBinary(cwd, packageName, binaryName);
  const isJavaScript = /\.(?:cjs|mjs|js)$/i.test(binaryPath);
  const executable = isJavaScript ? process.execPath : binaryPath;
  const executableArgs = isJavaScript ? [binaryPath, ...args] : args;
  return execute({
    command: [executable, ...executableArgs]
      .map((value) => JSON.stringify(value))
      .join(" "),
    invocation: { file: executable, args: executableArgs },
  });
}

export function resolveLocalPackageBinary(
  cwd: string,
  packageName: string,
  binaryName: string,
): string {
  const workspaceRequire = createRequire(path.join(cwd, "package.json"));
  const entryPath = workspaceRequire.resolve(packageName);
  let currentDirectory = path.dirname(entryPath);

  while (true) {
    const manifestPath = path.join(currentDirectory, "package.json");
    if (fs.existsSync(manifestPath)) {
      const manifest = PackageManifestSchema.parse(
        JSON.parse(
          readBoundedRegularFile(manifestPath, 1024 * 1024)
            ?? (() => {
              throw new Error(`Package manifest disappeared: ${manifestPath}`);
            })(),
        ),
      );
      if (manifest.name === packageName) {
        const relativeBinary = resolveManifestBinary(manifest.bin, binaryName);
        if (!relativeBinary) {
          throw new Error(
            `Package "${packageName}" does not expose binary "${binaryName}".`,
          );
        }
        const binaryPath = resolveSafePath(currentDirectory, relativeBinary);
        const stats = fs.statSync(binaryPath);
        if (!stats.isFile()) {
          throw new Error(
            `Package "${packageName}" binary "${binaryName}" is not a regular file.`,
          );
        }
        return binaryPath;
      }
    }
    const parent = path.dirname(currentDirectory);
    if (parent === currentDirectory) break;
    currentDirectory = parent;
  }

  throw new Error(
    `Unable to locate local package binary for "${packageName}".`,
  );
}

function resolveManifestBinary(
  bin: unknown,
  binaryName: string,
): string | undefined {
  if (typeof bin === "string") return bin;
  if (typeof bin !== "object" || bin === null || Array.isArray(bin)) {
    return undefined;
  }
  const candidate = (bin as Record<string, unknown>)[binaryName];
  return typeof candidate === "string" ? candidate : undefined;
}

export function isValidPackageName(packageName: string): boolean {
  if (packageName.length === 0 || packageName.length > 214) return false;
  return /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/.test(
    packageName,
  );
}

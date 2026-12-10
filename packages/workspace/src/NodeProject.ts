import { existsSync } from "node:fs";
import { join } from "node:path";
import { readBoundedRegularFile } from "@cobun-oven/shared";
import { z } from "zod";
export type PackageRunner = "pnpm" | "yarn" | "bun" | "npm";
export const MAX_PROJECT_MANIFEST_BYTES = 1024 * 1024;

const PackageManifestSchema = z
  .object({
    packageManager: z.string().max(512).optional(),
    scripts: z.record(z.string(), z.string().max(20_000)).optional(),
    dependencies: z.unknown().optional(),
    devDependencies: z.unknown().optional(),
  });

export interface NodeProject {
  packageManager?: PackageRunner;
  scripts: Record<string, string>;
  dependencies: string[];
}

/** Read Node metadata and resolve the same package runner for every consumer. */
export function readNodeProject(workspace: string, warnings: string[]): NodeProject | undefined {
  const file = join(workspace, "package.json");
  if (!existsSync(file)) return undefined;
  const content = readBoundedRegularFile(file, MAX_PROJECT_MANIFEST_BYTES);
  if (content === undefined) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    warnings.push(
      "package.json is not valid JSON; Node.js verification commands were not inferred.",
    );
    return undefined;
  }
  const parsed = PackageManifestSchema.safeParse(value);
  if (!parsed.success) {
    warnings.push(
      "package.json has invalid packageManager or scripts metadata; Node.js verification commands were not inferred.",
    );
    return undefined;
  }
  const names = (dependencies: unknown) =>
    dependencies && typeof dependencies === "object" && !Array.isArray(dependencies)
      ? Object.keys(dependencies)
      : [];
  return {
    packageManager: detectPackageRunner(workspace, parsed.data.packageManager, warnings),
    scripts: parsed.data.scripts ?? {},
    dependencies: [...names(parsed.data.dependencies), ...names(parsed.data.devDependencies)],
  };
}

function detectPackageRunner(
  workspace: string,
  packageManager: string | undefined,
  warnings: string[],
): PackageRunner | undefined {
  const lockfiles: { runner: PackageRunner; files: string[] }[] = [
    { runner: "pnpm", files: ["pnpm-lock.yaml"] },
    { runner: "yarn", files: ["yarn.lock"] },
    { runner: "bun", files: ["bun.lock", "bun.lockb"] },
    { runner: "npm", files: ["package-lock.json", "npm-shrinkwrap.json"] },
  ];
  const detected = lockfiles
    .filter(({ files }) => files.some((file) => existsSync(join(workspace, file))))
    .map(({ runner }) => runner);
  if (packageManager !== undefined) {
    const declared = /^(pnpm|yarn|bun|npm)@[^\s]+$/.exec(
      packageManager,
    )?.[1] as PackageRunner | undefined;
    if (!declared) {
      warnings.push(
        "package.json packageManager is unsupported or invalid; set a versioned npm, pnpm, yarn, or bun declaration before inferring Node.js verification commands.",
      );
      return undefined;
    }
    if (detected.some((runner) => runner !== declared)) {
      warnings.push(
        `Lockfiles disagree with package.json packageManager; verification candidates use the declared ${declared} runner. Review stale lockfiles.`,
      );
    }
    return declared;
  }
  if (detected.length > 1) {
    warnings.push(
      "Multiple package-manager lockfiles found; declare packageManager in package.json before inferring Node.js verification commands.",
    );
    return undefined;
  }
  return detected[0] ?? "npm";
}

/** Invoke a manifest script with the selected package manager. */
export function packageScriptCommand(runner: PackageRunner, script: string): string {
  if (runner === "pnpm") return `pnpm ${script}`;
  if (runner === "yarn") return `yarn ${script}`;
  if (runner === "bun") return `bun run ${script}`;
  return `npm run ${script}`;
}

/** Check whether a package script is populated and usable as a verification candidate. */
export function hasRunnableScript(project: NodeProject, script: string): boolean {
  const command = project.scripts[script]?.trim();
  return Boolean(command && !(script === "test" && /no test specified/i.test(command)));
}

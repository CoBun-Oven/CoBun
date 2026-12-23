import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const packagesRoot = fileURLToPath(new URL("../../packages/", import.meta.url));

/** Resolve each package's public source entry instead of its generated declarations or bundle. */
export const workspaceAliases = Object.fromEntries(
  readdirSync(packagesRoot, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(
    entry => {
      const directory = join(packagesRoot, entry.name);
      const manifest = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
      return [manifest.name, join(directory, "src/index.ts")];
    },
  ),
);

export const testExcludes = [
  "**/node_modules/**",
  "**/dist/**",
  "**/.git/**",
  "**/.cobun/**",
  "**/.pytest_cache/**",
  "**/.mypy_cache/**",
  "**/.ruff_cache/**",
  "**/__pycache__/**",
  "**/.venv/**",
  "**/venv/**",
  "**/.tox/**",
  "**/.nox/**",
  "**/e2e/**",
  "output/**",
  "**/rag-test-temp/**",
  "**/hunk-test-temp/**",
];

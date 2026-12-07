import { fileURLToPath } from "node:url";

function workspaceSource(relativePath) {
  return fileURLToPath(new URL(relativePath, import.meta.url));
}

/** Resolve workspace packages to source so tests never depend on stale dist output. */
export const workspaceAliases = {
  "@cobun-oven/acp": workspaceSource("../../packages/acp/src/index.ts"),
  "@cobun-oven/chat": workspaceSource("../../packages/chat/src/index.ts"),
  "@cobun-oven/cobun": workspaceSource("../../packages/cli/src/index.ts"),
  "@cobun-oven/config": workspaceSource("../../packages/config/src/index.ts"),
  "@cobun-oven/context-engine": workspaceSource(
    "../../packages/context-engine/src/index.ts",
  ),
  "@cobun-oven/core": workspaceSource("../../packages/core/src/index.ts"),
  "@cobun-oven/daemon": workspaceSource("../../packages/daemon/src/index.ts"),
  "@cobun-oven/mcp": workspaceSource("../../packages/mcp/src/index.ts"),
  "@cobun-oven/model-providers": workspaceSource(
    "../../packages/model-providers/src/index.ts",
  ),
  "@cobun-oven/permissions": workspaceSource(
    "../../packages/permissions/src/index.ts",
  ),
  "@cobun-oven/sandbox": workspaceSource("../../packages/sandbox/src/index.ts"),
  "@cobun-oven/session": workspaceSource("../../packages/session/src/index.ts"),
  "@cobun-oven/shared": workspaceSource("../../packages/shared/src/index.ts"),
  "@cobun-oven/tools": workspaceSource("../../packages/tools/src/index.ts"),
  "@cobun-oven/tui": workspaceSource("../../packages/tui/src/index.ts"),
};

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
  "**/rag-test-temp/**",
  "**/hunk-test-temp/**",
];

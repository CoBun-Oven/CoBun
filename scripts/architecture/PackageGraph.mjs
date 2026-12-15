/**
 * The package graph is deliberately explicit.  A package may depend on a
 * lower layer only when it is listed here; this keeps new features from
 * quietly turning `core` or `cli` into a dependency sink.
 */
export const allowedPackageImports = Object.freeze({
  "@cobun-oven/shared": [],
  "@cobun-oven/workspace": ["@cobun-oven/shared"],
  "@cobun-oven/config": ["@cobun-oven/shared"],
  "@cobun-oven/chat": ["@cobun-oven/model-providers", "@cobun-oven/shared"],
  "@cobun-oven/model-providers": ["@cobun-oven/shared"],
  "@cobun-oven/permissions": ["@cobun-oven/shared", "@cobun-oven/config"],
  "@cobun-oven/sandbox": ["@cobun-oven/shared", "@cobun-oven/config"],
  "@cobun-oven/session": ["@cobun-oven/shared"],
  "@cobun-oven/tools": [
    "@cobun-oven/workspace",
    "@cobun-oven/shared",
    "@cobun-oven/config",
    "@cobun-oven/sandbox",
  ],
  "@cobun-oven/context-engine": [
    "@cobun-oven/shared",
    "@cobun-oven/config",
    "@cobun-oven/workspace",
    "@cobun-oven/model-providers",
  ],
  "@cobun-oven/mcp": [
    "@cobun-oven/shared",
    "@cobun-oven/config",
    "@cobun-oven/tools",
  ],
  "@cobun-oven/core": [
    "@cobun-oven/shared",
    "@cobun-oven/config",
    "@cobun-oven/model-providers",
    "@cobun-oven/tools",
    "@cobun-oven/permissions",
    "@cobun-oven/sandbox",
    "@cobun-oven/context-engine",
    "@cobun-oven/session",
    "@cobun-oven/mcp",
  ],
  "@cobun-oven/acp": ["@cobun-oven/shared", "@cobun-oven/config"],
  "@cobun-oven/daemon": ["@cobun-oven/shared"],
  "@cobun-oven/tui": [],
  "@cobun-oven/cobun": [
    "@cobun-oven/workspace",
    "@cobun-oven/chat",
    "@cobun-oven/tools",
    "@cobun-oven/shared",
    "@cobun-oven/config",
    "@cobun-oven/core",
    "@cobun-oven/tui",
    "@cobun-oven/model-providers",
    "@cobun-oven/context-engine",
    "@cobun-oven/permissions",
    "@cobun-oven/session",
    "@cobun-oven/mcp",
    "@cobun-oven/acp",
    "@cobun-oven/daemon",
    "@cobun-oven/sandbox",
  ],
});

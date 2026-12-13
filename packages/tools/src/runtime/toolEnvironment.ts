import { isDeepStrictEqual } from "node:util";
import { isFullAccessEnabled } from "@cobun-oven/config";
import { buildInheritedChildEnvironment, buildSanitizedChildEnvironment } from "@cobun-oven/shared";
import type { ToolContext } from "../types.js";
import type { ProcessSandboxMode, ProcessSandboxNetwork } from "@cobun-oven/sandbox";

/** Build the child environment promised by the active tool permission scope. */
export function buildToolChildEnvironment(
  ctx: Pick<ToolContext, "config">,
): NodeJS.ProcessEnv {
  return ctx.config && isFullAccessEnabled(ctx.config)
    ? buildInheritedChildEnvironment()
    : buildSanitizedChildEnvironment();
}

export interface ToolProcessSandboxPolicy {
  mode: ProcessSandboxMode;
  network: ProcessSandboxNetwork;
  trustRoots?: Record<string, string>;
}

/** Full Access grants host authority; native isolation remains a separate normal-mode guard. */
export function buildToolProcessSandboxPolicy(
  ctx: Pick<ToolContext, "config">,
): ToolProcessSandboxPolicy {
  if (ctx.config && isFullAccessEnabled(ctx.config)) return { mode: "off", network: "inherit" };
  return {
    mode: ctx.config?.tools.bash.sandbox ?? "auto",
    network: ctx.config?.tools.bash.network ?? "inherit",
    trustRoots: ctx.config?.security.windowsSandboxTrustRoots,
  };
}

/** Bind a queued process to the authority used to build its environment and native wrapper. */
export function guardProcessPolicy(
  ctx: Pick<ToolContext, "config">,
  check?: () => void,
): () => void {
  const current = () => ({
    fullAccess: ctx.config && isFullAccessEnabled(ctx.config),
    sandbox: buildToolProcessSandboxPolicy(ctx),
    timeout: ctx.config?.tools.bash.timeoutMs,
  });
  const approved = structuredClone(current());
  return () => {
    check?.();
    if (!isDeepStrictEqual(approved, current()))
      throw new Error("Process isolation policy changed while waiting to start.");
  };
}

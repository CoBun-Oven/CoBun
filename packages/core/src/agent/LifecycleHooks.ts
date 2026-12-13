import {
  COBUN_LIFECYCLE_HOOK_EVENTS,
  isFullAccessEnabled,
  type LifecycleHookCommand,
  type CoBunConfig,
} from "@cobun-oven/config";
import type { ProcessSandboxMode } from "@cobun-oven/sandbox";
import { redactSecrets } from "@cobun-oven/shared";
import { randomUUID } from "crypto";
import { eventBus } from "../events/EventBus.js";

export type LifecycleHookEvent = (typeof COBUN_LIFECYCLE_HOOK_EVENTS)[number];

export type { LifecycleHookCommand };

export interface LifecycleHookContext {
  sessionId: string;
  attempt?: number;
  toolName?: string;
  filePath?: string;
  agentRole?: string;
  status?: string;
  mode?: string;
  promptLength?: number;
  verificationPassed?: boolean;
}

export interface SelectedLifecycleHook extends LifecycleHookCommand {
  legacy: boolean;
}

export interface LifecycleHookExecutionResult {
  ok: boolean;
  output: string;
  exitCode?: number;
  decision?: "allow" | "block";
  additionalContext?: string;
}

/** Extension hooks retain required isolation; Full Access disables it only for project hooks. */
export function resolveLifecycleHookSandboxMode(
  extension: LifecycleHookCommand["extension"],
  config: CoBunConfig,
): ProcessSandboxMode {
  if (extension) return "required";
  return isFullAccessEnabled(config) ? "off" : config.tools.bash.sandbox;
}

export interface ExecuteLifecycleHooksOptions {
  hooks: CoBunConfig["hooks"];
  event: LifecycleHookEvent;
  context: LifecycleHookContext;
  execute: (
    hook: SelectedLifecycleHook,
    environment: Record<string, string>,
  ) => Promise<LifecycleHookExecutionResult>;
  report: (message: string) => void;
}

const WRITE_TOOLS = new Set([
  "write_file",
  "edit_file",
  "apply_patch",
  "replace_file_content",
  "multi_replace_file_content",
]);

/** Select typed and legacy hooks without exposing raw prompts or tool arguments. */
export function selectLifecycleHooks(
  hooks: CoBunConfig["hooks"],
  event: LifecycleHookEvent,
  context: LifecycleHookContext,
): SelectedLifecycleHook[] {
  const configured = hooks.lifecycle?.[event] ?? [];
  const selected = configured
    .filter((hook) => matchesLifecycleHook(hook.matcher, event, context))
    .map((hook) => ({ ...hook, legacy: false }));

  const isWriteTool = context.toolName
    ? WRITE_TOOLS.has(context.toolName)
    : false;
  if (
    event === "preToolUse"
    && isWriteTool
    && context.filePath
    && hooks.preEdit
  ) {
    selected.unshift({
      command: hooks.preEdit,
      timeoutMs: 30_000,
      onFailure: "block",
      legacy: true,
    });
  }
  if (
    event === "postToolUse"
    && isWriteTool
    && context.filePath
    && hooks.postEdit
  ) {
    selected.unshift({
      command: hooks.postEdit,
      timeoutMs: 30_000,
      onFailure: "block",
      legacy: true,
    });
  }
  return selected;
}

/** Whether running this tool can trigger a configured pre- or post-execution hook. */
export function hasApplicableToolHook(
  hooks: CoBunConfig["hooks"],
  context: LifecycleHookContext,
): boolean {
  return (
    selectLifecycleHooks(hooks, "preToolUse", context).length > 0
    || selectLifecycleHooks(hooks, "postToolUse", {
      ...context,
      status: "success",
    }).length > 0
    || selectLifecycleHooks(hooks, "postToolFailure", {
      ...context,
      status: "failure",
    }).length > 0
  );
}

export function matchesLifecycleHook(
  matcher: string | undefined,
  event: LifecycleHookEvent,
  context: LifecycleHookContext,
): boolean {
  if (!matcher) return true;
  const subject = context.toolName
    || context.agentRole
    || context.filePath
    || context.status
    || event;
  return globMatches(matcher, subject);
}

/** Build a bounded metadata-only environment. Raw prompts and arguments are excluded. */
export function buildLifecycleHookEnvironment(
  event: LifecycleHookEvent,
  context: LifecycleHookContext,
): Record<string, string> {
  const safeContext = Object.fromEntries(
    Object.entries(context).filter(([, value]) => value !== undefined),
  );
  const payload = redactSecrets(JSON.stringify(safeContext)).slice(0, 32_768);
  return {
    COBUN_HOOK_EVENT: event,
    COBUN_HOOK_PAYLOAD: payload,
    COBUN_SESSION_ID: context.sessionId,
    ...(context.toolName ? { COBUN_TOOL_NAME: context.toolName } : {}),
    ...(context.filePath ? { COBUN_FILE: context.filePath } : {}),
    ...(context.agentRole ? { COBUN_AGENT_ROLE: context.agentRole } : {}),
    ...(context.status ? { COBUN_HOOK_STATUS: context.status } : {}),
  };
}

/** Execute selected hooks sequentially so blocking order stays deterministic. */
export async function executeLifecycleHooks(
  options: ExecuteLifecycleHooksOptions,
): Promise<{ ok: boolean; output?: string; additionalContext?: string }> {
  const hooks = selectLifecycleHooks(
    options.hooks,
    options.event,
    options.context,
  );
  const contexts: string[] = [];
  for (const hook of hooks) {
    const hookId = `hook_${randomUUID()}`;
    const startedAt = Date.now();
    eventBus.emitEvent("hook_started", {
      hookId,
      event: options.event,
      legacy: hook.legacy,
    });
    options.report(`● Running ${options.event} hook...`);
    const result = await options.execute(
      hook,
      buildLifecycleHookEnvironment(options.event, options.context),
    );
    if (result.ok) {
      if (result.additionalContext?.trim()) {
        contexts.push(result.additionalContext.trim());
      }
      eventBus.emitEvent("hook_completed", {
        hookId,
        event: options.event,
        success: true,
        durationMs: Date.now() - startedAt,
        action: "continue",
      });
      options.report(`✔ ${options.event} hook passed.`);
      continue;
    }

    const hardBlocked = result.exitCode === 2
      || result.decision === "block"
      || hook.onFailure === "block";
    const action = hardBlocked
      ? "blocked"
      : hook.onFailure === "ignore"
      ? "ignored"
      : "warn";
    eventBus.emitEvent("hook_completed", {
      hookId,
      event: options.event,
      success: false,
      durationMs: Date.now() - startedAt,
      action,
      error: result.output,
    });
    if (hardBlocked) {
      options.report(`✖ ${options.event} hook blocked: ${result.output}`);
      return { ok: false, output: result.output };
    }
    if (hook.onFailure === "warn") {
      options.report(`⚠️ ${options.event} hook warning: ${result.output}`);
    }
  }
  return contexts.length > 0
    ? { ok: true, additionalContext: contexts.join("\n") }
    : { ok: true };
}

/** Merge profile hooks before global hooks without mutating either layer. */
export function mergeLifecycleHooks(
  profile: NonNullable<CoBunConfig["hooks"]["lifecycle"]>,
  global: CoBunConfig["hooks"]["lifecycle"],
): NonNullable<CoBunConfig["hooks"]["lifecycle"]> {
  const merged: NonNullable<CoBunConfig["hooks"]["lifecycle"]> = {};
  for (const event of COBUN_LIFECYCLE_HOOK_EVENTS) {
    const profileHooks = profile[event] ?? [];
    const globalHooks = global?.[event] ?? [];
    if (profileHooks.length > 0 || globalHooks.length > 0) {
      merged[event] = [...profileHooks, ...globalHooks];
    }
  }
  return merged;
}

function globMatches(pattern: string, value: string): boolean {
  let source = "^";
  for (const character of pattern) {
    if (character === "*") source += ".*";
    else if (character === "?") source += ".";
    else source += character.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
  }
  source += "$";
  return new RegExp(source, "iu").test(value);
}

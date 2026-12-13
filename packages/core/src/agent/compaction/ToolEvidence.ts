import type { CoBunMessage, CoBunToolResult, CoBunToolCall } from "@cobun-oven/model-providers";
import { redactSecrets } from "@cobun-oven/shared";
import { editTargetPaths } from "../AgentAudit.js";
interface IndexedToolCall {
  name: string;
  target?: string;
  filePath?: string;
  command?: string;
  paths: string[];
  range: string;
}

interface CompactionArtifacts {
  modifiedFiles: string[];
  inspectedFiles: string[];
  commands: string[];
}

const READ_TOOL_NAMES = new Set([
  "read_file",
  "view_file",
  "read",
  "cat",
  "get_file",
  "open_file",
]);

const WRITE_TOOL_NAMES = new Set([
  "write_file",
  "edit_file",
  "patch_file",
  "apply_patch",
  "replace_file_content",
  "multi_replace_file_content",
  "delete_file",
  "remove_file",
  "create_file",
  "str_replace",
]);

const COMMAND_TOOL_NAMES = new Set([
  "run_tests",
  "run_command",
  "bash",
  "shell",
  "exec",
  "terminal",
  "run_shell",
]);

export function isReadTool(name: string): boolean {
  return READ_TOOL_NAMES.has(name.trim().toLowerCase());
}

function isWriteTool(name: string): boolean {
  return WRITE_TOOL_NAMES.has(name.trim().toLowerCase());
}

function isCommandTool(name: string): boolean {
  return COMMAND_TOOL_NAMES.has(name.trim().toLowerCase());
}

function safeParseToolArgs(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function extractStringArg(
  record: Record<string, unknown>,
  keys: readonly string[],
): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed) return trimmed;
    }
  }
  return undefined;
}

function describeCall(toolCall: CoBunToolCall): IndexedToolCall {
  const args = safeParseToolArgs(toolCall.arguments);
  const filePath = args
    ? extractStringArg(args, [
      "path",
      "filePath",
      "file",
      "file_path",
      "targetFile",
      "TargetFile",
      "filename",
      "AbsolutePath",
    ])
    : undefined;
  const command = args
    ? extractStringArg(args, ["command", "cmd", "CommandLine"])
    : undefined;
  const rawTarget = filePath
    ?? command
    ?? (args ? extractStringArg(args, ["query", "pattern", "url", "Url"]) : undefined);

  return {
    name: toolCall.name,
    command,
    filePath,
    paths: toolCall.name === "apply_patch" && args
      ? editTargetPaths(toolCall.name, args)
      : filePath
      ? [filePath]
      : [],
    range: JSON.stringify([args?.startLine, args?.endLine]),
    target: rawTarget ? redactSecrets(rawTarget).replace(/\s+/g, " ").slice(0, 80) : undefined,
  };
}

/** Recovery records distinguish an unobserved effect from a completed tool call. */
export function toolOutcome(result: CoBunToolResult) {
  switch (result.recovery) {
    case "execution_unknown":
    case "not_started":
      return result.recovery;
    case "returned_success":
      return "ok";
    case "returned_error":
      return "error";
    default:
      return result.isError ? "error" : "ok";
  }
}

/** IDs belong to one assistant batch. Match the concrete result object, never a global ID. */
export function indexToolResults(messages: readonly CoBunMessage[]) {
  const pending = new Map<string, IndexedToolCall | null>();
  const calls = new Map<CoBunToolResult, IndexedToolCall>();
  const reads = new Map<string, Map<string, CoBunToolResult>>();
  const superseded = new Set<CoBunToolResult>();
  for (const message of messages) {
    if (message.role !== "tool") pending.clear();
    for (const block of message.content) {
      if (message.role === "assistant" && block.type === "tool_call") {
        const { id } = block.toolCall;
        pending.set(id, pending.has(id) ? null : describeCall(block.toolCall));
      }
      if (message.role !== "tool" || block.type !== "tool_result") continue;
      const result = block.toolResult;
      const call = pending.get(result.toolCallId);
      pending.delete(result.toolCallId);
      if (!call || call.name !== result.name) continue;
      calls.set(result, call);
      if (toolOutcome(result) !== "ok") continue;
      for (const path of call.paths) {
        const ranges = reads.get(path) ?? new Map<string, CoBunToolResult>();
        if (isWriteTool(call.name)) {
          for (const prior of ranges.values()) superseded.add(prior);
          reads.delete(path);
        } else if (isReadTool(call.name)) {
          const prior = ranges.get(call.range);
          if (prior) superseded.add(prior);
          ranges.set(call.range, result);
          reads.set(path, ranges);
        }
      }
    }
  }
  return { calls, superseded };
}

export function extractCompactionArtifacts(
  messages: readonly CoBunMessage[],
  previousSummary?: string,
): CompactionArtifacts {
  const modifiedSet = new Set<string>();
  const inspectedSet = new Set<string>();
  const commandList: string[] = [];

  if (previousSummary) {
    const match = previousSummary.match(/\[Compacted Artifacts\]\s*([\s\S]*?)(?=\n\[|$)/);
    if (match) {
      for (const line of match[1].split("\n")) {
        const trimmed = line.trim();
        if (trimmed.startsWith("- Modified files:")) {
          for (const item of trimmed.slice("- Modified files:".length).split(",")) {
            const cleaned = item.trim();
            if (cleaned) modifiedSet.add(cleaned);
          }
        } else if (trimmed.startsWith("- Inspected files:")) {
          for (const item of trimmed.slice("- Inspected files:".length).split(",")) {
            const cleaned = item.trim();
            if (cleaned) inspectedSet.add(cleaned);
          }
        } else if (trimmed.startsWith("- Commands:")) {
          for (const item of trimmed.slice("- Commands:".length).split(";")) {
            const cleaned = item.trim();
            if (cleaned && !commandList.includes(cleaned)) commandList.push(cleaned);
          }
        }
      }
    }
  }

  for (const [result, call] of indexToolResults(messages).calls) {
    const outcome = toolOutcome(result);
    if (outcome === "not_started" || outcome === "execution_unknown") continue;
    if (call.command && isCommandTool(call.name)) {
      const command = redactSecrets(call.command).replace(/\s+/g, " ").slice(0, 90);
      const entry = command + " (" + outcome + ")";
      const index = commandList.indexOf(entry);
      if (index >= 0) commandList.splice(index, 1);
      commandList.push(entry);
    } else if (outcome === "ok") {
      for (const path of call.paths) {
        const label = redactSecrets(path).replace(/[\r\n]+/g, " ");
        if (isWriteTool(call.name)) {
          modifiedSet.delete(label);
          modifiedSet.add(label);
          inspectedSet.delete(label);
        } else if (isReadTool(call.name) && !modifiedSet.has(label)) {
          inspectedSet.delete(label);
          inspectedSet.add(label);
        }
      }
    }
  }
  return {
    modifiedFiles: Array.from(modifiedSet).slice(-20),
    inspectedFiles: Array.from(inspectedSet)
      .filter((path) => !modifiedSet.has(path))
      .slice(-15),
    commands: commandList.slice(-8),
  };
}

export function formatCompactionArtifacts(artifacts: CompactionArtifacts): string {
  const lines: string[] = [];
  if (artifacts.modifiedFiles.length > 0) {
    lines.push(`- Modified files: ${artifacts.modifiedFiles.join(", ")}`);
  }
  if (artifacts.inspectedFiles.length > 0) {
    lines.push(`- Inspected files: ${artifacts.inspectedFiles.join(", ")}`);
  }
  if (artifacts.commands.length > 0) {
    lines.push(`- Commands: ${artifacts.commands.join("; ")}`);
  }
  return lines.length > 0 ? `[Compacted Artifacts]\n${lines.join("\n")}` : "";
}

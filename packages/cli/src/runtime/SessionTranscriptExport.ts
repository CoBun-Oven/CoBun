import { join } from "node:path";
import { omitRedactedThinking } from "@cobun-oven/session";
import type { CoBunMessage } from "@cobun-oven/model-providers";
import { redactSecrets, replacePrivateFileAtomically, resolveSafePath } from "@cobun-oven/shared";

export interface TranscriptExportMetadata {
  sessionId: string;
  title?: string;
  provider?: string;
  model?: string;
  exportedAt?: string;
}

function messageTextBlocks(message: CoBunMessage): string {
  return message.content
    .map((block) => {
      if (block.type === "text") return block.text;
      if (block.type === "tool_call") return `\`[tool: ${block.toolCall.name}]\``;
      if (block.type === "tool_result")
        return `> tool_result (${block.toolResult.isError ? "error" : "ok"})`;
      return "";
    })
    .filter(Boolean)
    .join("\n\n");
}

/** Format a redacted, human-readable Markdown transcript of the active conversation. */
export function formatSessionTranscriptMarkdown(
  meta: TranscriptExportMetadata,
  history: readonly CoBunMessage[],
): string {
  const title = (meta.title || "CoBun Session").trim();
  const exportedAt = meta.exportedAt ?? new Date().toISOString();
  const lines = [
    `# ${redactSecrets(title)}`,
    "",
    `- **Session**: \`${meta.sessionId}\``,
    ...(meta.provider || meta.model
      ? [`- **Runtime**: ${[meta.provider, meta.model].filter(Boolean).join(" / ")}`]
      : []),
    `- **Exported**: ${exportedAt}`,
    "",
  ];

  for (const message of history) {
    const body = redactSecrets(messageTextBlocks(message)).trim();
    if (!body) continue;
    lines.push(`## ${message.role === "user" ? "User" : "CoBun"}`, "", body, "");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

/** Export the current session transcript to a redacted Markdown or JSON file inside the workspace. */
export function exportSessionTranscript(
  cwd: string,
  rawArgs: string,
  meta: TranscriptExportMetadata,
  history: readonly CoBunMessage[],
): { path: string; format: "markdown" | "json"; bytes: number } {
  const tokens = rawArgs.trim().split(/\s+/).filter(Boolean);
  let format: "markdown" | "json" = "markdown";
  let targetArg: string | undefined;
  for (const token of tokens) {
    const lower = token.toLowerCase();
    if (lower === "json" || lower === "--json") format = "json";
    else if (lower === "md" || lower === "markdown" || lower === "--markdown") format = "markdown";
    else if (!targetArg) targetArg = token;
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const safeSlug = (meta.title || meta.sessionId || "session")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "session";
  const ext = format === "json" ? "json" : "md";
  const relativeTarget = targetArg || join(".cobun", "exports", `${safeSlug}-${stamp}.${ext}`);
  const absoluteTarget = resolveSafePath(cwd, relativeTarget);

  const payload = format === "json"
    ? redactSecrets(
      `${
        JSON.stringify(
          {
            ...meta,
            exportedAt: meta.exportedAt ?? new Date().toISOString(),
            messages: history.map(message => ({
              ...message,
              content: omitRedactedThinking(message.content),
            })),
          },
          null,
          2,
        )
      }\n`,
    )
    : formatSessionTranscriptMarkdown(meta, history);

  replacePrivateFileAtomically(absoluteTarget, payload);
  return {
    path: absoluteTarget,
    format,
    bytes: Buffer.byteLength(payload, "utf8"),
  };
}

import { redactSecrets, verificationLog } from "@cobun-oven/shared";
import type { ToolResult } from "@cobun-oven/tools";

const NETWORK_RESULT_LIMIT = 10;
const NETWORK_SUMMARY_CHARS = 280;
const NETWORK_RESULT_CHARS = 6_000;
export const TOOL_RESULT_MAX_CHARS = 24_000;
export const TOOL_STATUS_MAX_CHARS = 2_000;
export const TOOL_ERROR_MAX_CHARS = 8_000;

interface SearchResultBlock {
  index: string;
  title: string;
  link: string;
  publishedAt?: string;
  summary: string;
}

/** Bounds model-visible tool output and compacts structured web search data. */
export function buildToolResultContent(
  toolName: string,
  result: ToolResult<unknown>,
): string {
  // An unavailable index is not evidence that no callers exist.
  if (
    result.ok && (toolName === "search_symbols" || toolName === "find_symbol_references")
    && Array.isArray(result.data) && !result.data.length && result.display
  )
    return truncateToolText(redactSecrets(result.display), TOOL_STATUS_MAX_CHARS);
  const content = result.ok
    ? serializeToolResultData(result.data, result.display)
    : serializeToolFailure(result.error, result.display);
  if (!result.ok && toolName === "run_tests") return verificationLog(content, TOOL_ERROR_MAX_CHARS);
  if (toolName === "read_file" && result.ok && typeof result.metadata?.fileWindow === "string") {
    return truncateToolText(
      redactSecrets("[" + result.metadata.fileWindow + "]\n" + content),
      TOOL_RESULT_MAX_CHARS,
    );
  }
  const redacted = (result.ok && result.metadata?.truncated && toolName === "find_symbol_references"
    ? "Partial references. Narrow the search with grep before changing a public interface.\n"
    : "") + redactSecrets(content);

  if (!result.ok || toolName !== "web_search") {
    return truncateToolText(
      redacted,
      result.ok ? TOOL_RESULT_MAX_CHARS : TOOL_ERROR_MAX_CHARS,
    );
  }

  return compactSearchResult(redacted, redactSecrets(result.display || ""));
}

function serializeToolFailure(error?: string, display?: string): string {
  const message = error?.trim() || "Unknown error";
  const output = display?.trim();
  if (!output || output === message) return message;
  return `${message}\n\nCaptured command output:\n${output}`;
}

/** Truncates model-visible status without splitting the context budget. */
export function truncateToolText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const suffix = "\n... [truncated for context budget]";
  return `${text.slice(0, Math.max(0, maxChars - suffix.length)).trimEnd()}${suffix}`;
}

function serializeToolResultData(data: unknown, display?: string): string {
  if (typeof data === "string") return data;
  if (data === undefined) return display?.trim() || "Done";
  try {
    return JSON.stringify(data) ?? String(data);
  } catch {
    return String(data);
  }
}

function compactSearchResult(content: string, display: string): string {
  const normalized = content.replace(/\r\n/g, "\n").trim();
  const header = display
    ? `web_search result: ${display}`
    : "web_search result";
  if (!normalized) return header;
  if (normalized.startsWith("Source: Open-Meteo weather API")) {
    return truncateToolText(`${header}\n${normalized}`, NETWORK_RESULT_CHARS);
  }

  const parsedResults = parseSearchResultBlocks(normalized);
  if (parsedResults.length === 0) {
    return truncateToolText(`${header}\n${normalized}`, NETWORK_RESULT_CHARS);
  }

  const keep = parsedResults.slice(0, NETWORK_RESULT_LIMIT);
  const lines = [
    header,
    `Results kept for reasoning: ${keep.length}/${parsedResults.length}. Use another live lookup only if these results are insufficient or stale.`,
  ];
  for (const result of keep) {
    lines.push(`[${result.index}] ${result.title}`, `Link: ${result.link}`);
    if (result.publishedAt) lines.push(`Published: ${result.publishedAt}`);
    lines.push(`Summary: ${truncateToolText(result.summary, NETWORK_SUMMARY_CHARS)}`);
  }
  return truncateToolText(lines.join("\n"), NETWORK_RESULT_CHARS);
}

function parseSearchResultBlocks(content: string): SearchResultBlock[] {
  const results: SearchResultBlock[] = [];
  const regex =
    /\[(\d+)\]\s+Title:\s*([\s\S]*?)\n\s*Link:\s*([^\n]+)(?:\n[ \t]*Published:[ \t]*([^\n]+))?\n\s*Summary:\s*([\s\S]*?)(?=\n\n\[\d+\]\s+Title:|\s*$)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(content)) !== null) {
    results.push({
      index: match[1],
      title: truncateToolText(match[2], 180),
      link: match[3].trim(),
      publishedAt: match[4]?.trim().slice(0, 80),
      summary: match[5].replace(/\s+/g, " ").trim(),
    });
  }
  return results;
}

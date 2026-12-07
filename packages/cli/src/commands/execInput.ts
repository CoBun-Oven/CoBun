import type { Readable } from "node:stream";
import { MAX_AGENT_MAX_ITERATIONS } from "@cobun-oven/config";
import { z } from "zod";

const maxInputBytes = 1024 * 1024;
const promptSchema = z.string().refine(text => text.trim().length > 0 && !text.includes("\0"));
const turnsSchema = z.string().regex(/^\d+$/).transform(Number).pipe(
  z.number().int().min(1).max(MAX_AGENT_MAX_ITERATIONS),
);
const TOOL_NAME_PATTERN = /^[a-zA-Z0-9_.:-]+$/;

export type ExecOutputFormat = "plain" | "json" | "jsonl";

/** Validate --output-format flag strictly. */
export function parseOutputFormat(value: string | undefined): ExecOutputFormat {
  const normalized = (value ?? "plain").trim().toLowerCase();
  if (normalized === "plain" || normalized === "json" || normalized === "jsonl") {
    return normalized;
  }
  throw new Error('Expected --output-format to be "plain", "json", or "jsonl".');
}

/** Parse comma-separated or repeatable tool allow/deny lists. */
export function parseToolList(values: string[] | string | undefined): string[] | undefined {
  if (values === undefined) return undefined;
  const rawList = Array.isArray(values) ? values : [values];
  const parsed = new Set<string>();
  for (const entry of rawList) {
    for (const item of entry.split(",")) {
      const trimmed = item.trim();
      if (!trimmed) continue;
      if (!TOOL_NAME_PATTERN.test(trimmed)) {
        throw new Error(`Invalid tool name "${trimmed}" in tool filter.`);
      }
      parsed.add(trimmed);
    }
  }
  return parsed.size > 0 ? Array.from(parsed) : undefined;
}

/** Validate an optional per-invocation limit before starting the runtime. */
export function parseExecMaxTurns(value: string): number {
  const result = turnsSchema.safeParse(value);
  if (!result.success)
    throw new Error("Expected --max-turns from 1 to " + MAX_AGENT_MAX_ITERATIONS + ".");
  return result.data;
}

async function readBoundedUtf8Stream(
  input: Readable,
): Promise<{ text: string; size: number }> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of input) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.length;
    if (size > maxInputBytes) throw new Error("The piped task exceeds 1 MiB.");
    chunks.push(bytes);
  }
  try {
    return {
      text: new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size)),
      size,
    };
  } catch {
    throw new Error("The piped task must be UTF-8 text.");
  }
}

/** Resolve a positional task or read a bounded UTF-8 task from a pipe. */
export async function readExecPrompt(
  argument: string | undefined,
  input: Readable & { isTTY?: boolean } = process.stdin,
  allowSavedTask = false,
  combinePipedStdin = false,
): Promise<string | undefined> {
  let prompt = argument;
  if (prompt === undefined || prompt === "-") {
    if (input.isTTY) {
      if (allowSavedTask && argument === undefined) return undefined;
      throw new Error("Pass a task to cobun exec or pipe a UTF-8 prompt into it.");
    }
    const { text, size } = await readBoundedUtf8Stream(input);
    if (size === 0 && allowSavedTask && argument === undefined) return undefined;
    prompt = text;
  } else if (combinePipedStdin && !input.isTTY) {
    const { text, size } = await readBoundedUtf8Stream(input);
    if (size > 0 && text.trim().length > 0) {
      if (text.includes("\0")) {
        throw new Error("Provide a non-empty text task without NUL bytes.");
      }
      prompt = `${prompt}\n\n<stdin>\n${text.trimEnd()}\n</stdin>`;
    }
  }
  if (!promptSchema.safeParse(prompt).success)
    throw new Error("Provide a non-empty text task without NUL bytes.");
  return prompt;
}

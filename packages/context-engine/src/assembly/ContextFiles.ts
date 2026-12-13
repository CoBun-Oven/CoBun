import { contextPathFilter } from "../ContextAccess.js";
import { resolve } from "node:path";
import { redactSecrets } from "@cobun-oven/shared";
import type { CoBunConfig } from "@cobun-oven/config";
import type { ContextPack } from "../types.js";
import type { FileSummarizer } from "../FileSummarizer.js";

export type ContextFile = Pick<
  ContextPack["relevantFiles"][number],
  "path" | "reason" | "readOnly"
>;
const MAX_RELEVANT_FILES = 64;
const FILE_SUMMARY_CONCURRENCY = 8;

/** Preserve user ordering and apply the most restrictive marking across equivalent paths. */
export function selectContextFiles(
  cwd: string,
  files: readonly ContextFile[],
  config: CoBunConfig,
): ContextFile[] {
  if (!files.length) return [];
  const permitted = contextPathFilter(cwd, config);
  const unique = new Map<string, ContextFile>();
  for (const file of files) {
    const absolute = resolve(cwd, file.path);
    const key = process.platform === "win32" ? absolute.toLowerCase() : absolute;
    const existing = unique.get(key);
    if (existing) {
      if (file.readOnly) existing.readOnly = true;
      continue;
    }
    if (unique.size >= MAX_RELEVANT_FILES || !permitted(file.path)) continue;
    unique.set(key, { ...file, reason: redactSecrets(file.reason) });
  }
  return [...unique.values()];
}

/** Limit in-flight reads and stop scheduling as soon as the requesting turn is cancelled. */
export async function collectContextFiles(
  files: readonly ContextFile[],
  reader: Pick<FileSummarizer, "summarize">,
  maxTokens: number,
  signal: AbortSignal,
): Promise<ContextPack["relevantFiles"]> {
  const result: ContextPack["relevantFiles"] = [];
  let next = 0;
  async function worker() {
    while (next < files.length) {
      signal.throwIfAborted();
      const index = next++, file = files[index];
      const summary = await reader.summarize(file.path, 100, { maxTokens, signal });
      signal.throwIfAborted();
      result[index] = { ...file, ...summary };
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(files.length, FILE_SUMMARY_CONCURRENCY) }, worker),
  );
  return result;
}

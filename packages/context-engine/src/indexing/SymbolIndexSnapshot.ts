import { promises as fs } from "node:fs";
import { isAbsolute } from "node:path";
import { MAX_INDEXED_FILES, resolveSafePath } from "@cobun-oven/shared";
import { z } from "zod";
import { assertWritableIndexFile, getCoBunCachePath } from "../cachePaths.js";
import { RepoMapIndexSchema } from "./RepoMapIndex.js";

export const SYMBOL_INDEX_MAX_BYTES = 256 * 1024 * 1024;
// Version 4 reindexes lexical postings with bounded Chinese partial matches.
export const SYMBOL_INDEX_VERSION = 4;

export const SymbolEntrySchema = z.object({
  name: z.string().min(1).max(4096),
  type: z.enum(["class", "interface", "function", "constant", "type"]),
  line: z.number().int().positive(),
});

export const FileIndexSchema = z.object({
  mtime: z.number().finite().nonnegative(),
  ctime: z.number().finite().nonnegative().optional(),
  size: z.number().int().nonnegative().optional(),
  pendingEmbedding: z.literal(true).optional(),
  symbols: z.array(SymbolEntrySchema).max(50_000),
  imports: z.array(z.string().max(4096)).max(20_000).optional(),
  language: z
    .enum([
      "typescript",
      "javascript",
      "python",
      "go",
      "rust",
      "java",
      "csharp",
      "cpp",
      "sql",
      "text",
    ])
    .optional(),
});

export const SymbolIndexSchema = z.object({
  version: z.number().int().positive().prefault(1),
  files: z
    .record(z.string(), FileIndexSchema)
    .refine((files) => Object.keys(files).length <= MAX_INDEXED_FILES, {
      message: "Symbol index contains too many files.",
    }),
  indexedAt: z.string(),
  embeddingSpace: z.string().regex(/^[0-9a-f]{64}$/).nullable().optional(),
  embeddingRetryAt: z.number().int().nonnegative().optional(),
  repoMap: RepoMapIndexSchema.optional(),
});

export type SymbolEntry = z.infer<typeof SymbolEntrySchema>;
export type FileIndex = z.infer<typeof FileIndexSchema>;
export type SymbolIndex = z.infer<typeof SymbolIndexSchema>;

/** Earliest eligible time to fill the remaining vectors in this snapshot. */
export function embeddingReadyAt(index: SymbolIndex): number | undefined {
  if (!index.embeddingSpace || !Object.values(index.files).some(file => file.pendingEmbedding))
    return undefined;
  return index.embeddingRetryAt ?? 0;
}

/** Validate stored metadata and discard paths outside the workspace. */
export function parseSymbolIndex(cwd: string, raw: string): SymbolIndex | null {
  const parsed = SymbolIndexSchema.safeParse(JSON.parse(raw));
  if (!parsed.success) return null;

  const files: Record<string, FileIndex> = Object.create(null);
  for (const [filePath, fileIndex] of Object.entries(parsed.data.files)) {
    if (isAbsolute(filePath)) continue;
    try {
      resolveSafePath(cwd, filePath);
      files[filePath] = fileIndex;
    } catch {
      // Ignore cache entries that no longer resolve inside the workspace.
    }
  }
  return { ...parsed.data, files };
}

/** Persist symbol metadata in a publisher's private generation. */
export async function writeSymbols(cwd: string, index: SymbolIndex): Promise<void> {
  index.indexedAt = new Date().toISOString();
  const snapshot = JSON.stringify(index);
  if (Buffer.byteLength(snapshot) > SYMBOL_INDEX_MAX_BYTES)
    throw new Error("Symbol index exceeds its read limit.");
  const path = getCoBunCachePath(cwd, "symbols.json");
  assertWritableIndexFile(cwd, path);
  await fs.writeFile(path, snapshot, { mode: 0o600 });
}

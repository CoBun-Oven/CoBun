import { setImmediate as yieldToIO } from "node:timers/promises";
import { indexedChunkSource } from "./ChunkFormat.js";
import type { Document } from "./VectorStore.js";

export const MAX_REFERENCE_FILE_BYTES = 2_000_000;

export interface ReferenceFile {
  filePath: string;
  lines: readonly (string | undefined)[];
}

export type ReferenceSource = (
  symbols: readonly string[],
  signal?: AbortSignal,
) => AsyncIterable<ReferenceFile>;

/** Read references from the exact code chunks pinned by a loaded retrieval snapshot. */
export function createIndexedReferenceSource(documents: readonly Document[]): ReferenceSource {
  const byFile = new Map<string, Document[]>();
  for (const document of documents) {
    const file = document.metadata.filePath;
    const chunks = byFile.get(file);
    if (chunks) chunks.push(document);
    else byFile.set(file, [document]);
  }
  for (const chunks of byFile.values())
    chunks.sort((a, b) => a.metadata.startLine - b.metadata.startLine);

  return async function*(symbols, signal) {
    let visited = 0;
    for (const [filePath, chunks] of byFile) {
      signal?.throwIfAborted();
      if (++visited % 64 === 0) await yieldToIO(undefined, { signal });
      if (!chunks.some(chunk => symbols.some(symbol => chunk.text.includes(symbol)))) continue;
      const lines: Array<string | undefined> = [];
      let chars = 0;
      for (const chunk of chunks) {
        const { startLine, endLine } = chunk.metadata;
        const source = indexedChunkSource(chunk);
        if (source === undefined || endLine < startLine || startLine > MAX_REFERENCE_FILE_BYTES + 1)
          continue;
        let lineNumber = startLine;
        for (const line of source.split("\n")) {
          if (lineNumber > endLine || lineNumber > MAX_REFERENCE_FILE_BYTES + 1) break;
          const index = lineNumber++ - 1;
          if (lines[index] !== undefined) continue;
          lines[index] = line;
          chars += line.length + 1;
          if (chars > MAX_REFERENCE_FILE_BYTES + 1) break;
        }
        if (chars > MAX_REFERENCE_FILE_BYTES + 1) break;
      }
      if (chars <= MAX_REFERENCE_FILE_BYTES + 1 && lines.length > 0) yield { filePath, lines };
    }
  };
}

import { extname } from "node:path";
import type { Document } from "./VectorStore.js";

/** Stable file and symbol attribution shared by index writers and readers. */
export function chunkHeader(metadata: Document["metadata"]): string {
  const { filePath, symbolName, symbolType, startLine, endLine } = metadata;
  const extension = extname(filePath).toLowerCase();
  const comment = extension === ".py" || extension === ".pyw" ? "#" : "//";
  return symbolName
    ? `${comment} File: ${filePath}\n${comment} Symbol: ${symbolType} ${symbolName} (lines ${startLine}-${endLine})\n`
    : `${comment} File: ${filePath} (lines ${startLine}-${endLine})\n`;
}

/** Remove the retrieval header using the same format as persisted chunks. */
export function indexedChunkSource(document: Document): string | undefined {
  const header = chunkHeader(document.metadata);
  return document.text.startsWith(header) ? document.text.slice(header.length) : undefined;
}

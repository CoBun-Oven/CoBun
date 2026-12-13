import { pathToFileURL } from "node:url";
import { z } from "zod";
import {
  createSymbolReferenceMatcher,
  prioritizeReferenceFiles,
  symbolUsageIndex,
  redactSecrets,
  readBoundedRegularFileAsync,
  resolveSafePath,
} from "@cobun-oven/shared";
import { getCoBunCachePath } from "../cachePaths.js";
import {
  MAX_REFERENCE_FILE_BYTES,
  type ReferenceSource,
} from "../search/IndexedReferenceSource.js";

const ReferenceIndexSchema = z.object({
  files: z.record(z.string(), z.unknown()),
});
const RequestedSymbolsSchema = z.array(z.string().trim().min(1).max(512));
const MAX_REFERENCE_INDEX_BYTES = 256 * 1024 * 1024;
const EXCERPT_LINE_LIMIT = 500;

function normalizeLimit(value: number, fallback: number, maximum: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.min(maximum, Math.trunc(value))) : fallback;
}

export interface ReferenceContext {
  filePath: string;
  line: number;
  excerpt: string;
}

export class ReferencesRetriever {
  constructor(
    private readonly cwd: string,
    private readonly symbolSnapshot?: string,
    private readonly source?: ReferenceSource,
    private readonly permitted?: (path: string) => boolean,
  ) {}

  /** Collect bounded lexical usages with line numbers and surrounding source. */
  public async getReferencesContext(
    symbols: string[],
    maxReferencesPerSymbol = 3,
    maxTotalReferences = 10,
    signal?: AbortSignal,
  ): Promise<string> {
    signal?.throwIfAborted();
    const parsed = RequestedSymbolsSchema.safeParse(symbols);
    if (!parsed.success || parsed.data.length === 0) return "";

    const unique = [...new Set(parsed.data)];
    const perSymbolLimit = normalizeLimit(maxReferencesPerSymbol, 3, 100);
    const totalLimit = normalizeLimit(maxTotalReferences, 10, 1000);
    const hits = unique.map(symbol => ({
      symbol,
      match: createSymbolReferenceMatcher(symbol),
      references: [] as ReferenceContext[],
      take: 0,
    }));
    const candidates = this.source?.(unique, signal) ?? this.readLegacySources(signal);
    // Sample a few extra callers to include tests without scanning an entire large index.
    const target = Math.min(totalLimit, perSymbolLimit * hits.length);
    const sampleLimit = Math.max(12, target * 3);
    let collected = 0;
    let extraFiles = 12;
    for await (const { filePath, lines } of candidates) {
      signal?.throwIfAborted();
      try {
        if (this.permitted && !this.permitted(filePath)) continue;
        resolveSafePath(this.cwd, filePath);
      } catch {
        continue;
      }
      for (const entry of hits) {
        const index = symbolUsageIndex(lines, entry.match);
        if (index === -1) continue;
        const line = index + 1;
        entry.references.push({ filePath, line, excerpt: formatExcerpt(lines, line) });
        if (++collected >= sampleLimit) break;
      }
      if (collected >= sampleLimit || (collected >= target && --extraFiles <= 0)) break;
    }
    signal?.throwIfAborted();

    // Prefer one production caller and one test, then share the remaining slots fairly.
    for (const { references } of hits) {
      prioritizeReferenceFiles(references, ref => ref.filePath);
    }
    let remaining = totalLimit;
    for (let i = 0; i < perSymbolLimit && remaining > 0; i++) {
      for (const entry of hits) {
        if (!entry.references[i]) continue;
        entry.take++;
        if (--remaining === 0) break;
      }
    }
    let output = "";
    for (const { symbol, references, take } of hits) {
      if (!take) continue;
      output += `#### References for symbol: \`${symbol.replace(/[\\`]/g, "\\$&")}\`\n`;
      for (const ref of references.slice(0, take)) {
        const label = ref.filePath.replace(/([\\[\]])/g, "\\$1");
        // Recheck a mutable workspace path before publishing a clickable link.
        let url: string;
        try {
          url = pathToFileURL(resolveSafePath(this.cwd, ref.filePath)).href;
        } catch {
          continue;
        }
        output += `- **File**: [${label}](${url}) (Line ${ref.line})\n`;
        output += `\`\`\`typescript\n${ref.excerpt}\n\`\`\`\n\n`;
      }
    }

    return output
      ? "\n### Symbol Call References (Cross-File Context)\n"
        + "The following are call sites and usage examples of symbols referenced in this task:\n\n"
        + redactSecrets(output)
      : "";
  }

  private async *readLegacySources(signal?: AbortSignal) {
    let files: string[];
    try {
      const raw = this.symbolSnapshot ?? await readBoundedRegularFileAsync(
        getCoBunCachePath(this.cwd, "symbols.json"),
        MAX_REFERENCE_INDEX_BYTES,
      );
      if (raw === undefined) return;
      const parsed = ReferenceIndexSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) return;
      files = Object.keys(parsed.data.files);
    } catch {
      return;
    }
    for (const filePath of files) {
      signal?.throwIfAborted();
      try {
        if (this.permitted && !this.permitted(filePath)) continue;
        const content = await readBoundedRegularFileAsync(
          resolveSafePath(this.cwd, filePath),
          MAX_REFERENCE_FILE_BYTES,
        );
        if (content === undefined) continue;
        yield { filePath, lines: content.split(/\r?\n/) };
      } catch {
        // A removed or unreadable file does not hide other references.
      }
    }
  }
}

function formatExcerpt(lines: readonly (string | undefined)[], target: number): string {
  const excerpt: string[] = [];
  for (let offset = -3; offset <= 3; offset++) {
    const number = target + offset;
    const text = lines[number - 1];
    if (text === undefined) continue;
    excerpt.push(`${offset === 0 ? "> " : "  "}${number}: ${text.slice(0, EXCERPT_LINE_LIMIT)}`);
  }
  return excerpt.join("\n");
}

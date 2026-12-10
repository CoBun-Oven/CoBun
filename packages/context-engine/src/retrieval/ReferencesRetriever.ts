import { pathToFileURL } from "url";
import { z } from "zod";
import { readBoundedRegularFileAsync, resolveSafePath } from "@cobun-oven/shared";
import { getCoBunCachePath } from "../cachePaths.js";

const ReferenceIndexSchema = z.object({
  files: z.record(z.string(), z.unknown()),
});

const RequestedSymbolsSchema = z.array(z.string().trim().min(1).max(512));
const MAX_REFERENCE_FILE_BYTES = 2_000_000;
const MAX_REFERENCE_INDEX_BYTES = 256 * 1024 * 1024;

function normalizeLimit(
  value: number,
  fallback: number,
  maximum: number,
): number {
  return Number.isFinite(value)
    ? Math.max(1, Math.min(maximum, Math.trunc(value)))
    : fallback;
}

export interface ReferenceContext {
  filePath: string;
  line: number;
  excerpt: string;
}

export class ReferencesRetriever {
  constructor(private cwd: string, private readonly symbolSnapshot?: string) {}

  /**
   * Scans the codebase index to find occurrences of the specified symbols,
   * extracting call sites with surrounding code context.
   */
  public async getReferencesContext(
    symbols: string[],
    maxReferencesPerSymbol = 3,
    maxTotalReferences = 10,
  ): Promise<string> {
    let index: z.infer<typeof ReferenceIndexSchema>;
    try {
      const raw = this.symbolSnapshot ?? await readBoundedRegularFileAsync(
        getCoBunCachePath(this.cwd, "symbols.json"),
        MAX_REFERENCE_INDEX_BYTES,
      );
      if (raw === undefined) return "";
      const parsed = ReferenceIndexSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) return "";
      index = parsed.data;
    } catch {
      return "";
    }

    const parsedSymbols = RequestedSymbolsSchema.safeParse(symbols);
    if (!parsedSymbols.success) return "";
    const uniqueSymbols = Array.from(new Set(parsedSymbols.data));
    const perSymbolLimit = normalizeLimit(maxReferencesPerSymbol, 3, 100);
    const totalLimit = normalizeLimit(maxTotalReferences, 10, 1000);
    const matchers: Array<{
      symbol: string;
      regex: RegExp;
      refs: ReferenceContext[];
    }> = [];
    for (const symbol of uniqueSymbols) {
      try {
        const escapedSymbol = symbol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const startBoundary = /^\w/.test(symbol) ? "\\b" : "";
        const endBoundary = /\w$/.test(symbol) ? "\\b" : "";
        matchers.push({
          symbol,
          regex: new RegExp(`${startBoundary}${escapedSymbol}${endBoundary}`),
          refs: [],
        });
      } catch {
        // Skip invalid symbol patterns.
      }
    }
    let totalCollected = 0;

    // Single pass over files so each indexed file is read from disk at most once.
    for (const relPath of Object.keys(index.files)) {
      if (totalCollected >= totalLimit) break;
      const pending = matchers.filter((entry) => entry.refs.length < perSymbolLimit);
      if (pending.length === 0) break;

      try {
        const absPath = resolveSafePath(this.cwd, relPath);
        const content = await readBoundedRegularFileAsync(
          absPath,
          MAX_REFERENCE_FILE_BYTES,
        );
        if (content === undefined) continue;
        const lines = content.split(/\r?\n/);

        for (let i = 0; i < lines.length && totalCollected < totalLimit; i++) {
          const line = lines[i];
          const trimmed = line.trim();

          // Skip comments and declarations of the symbol itself to only get references/calls
          if (
            trimmed.startsWith("//")
            || trimmed.startsWith("*")
            || trimmed.startsWith("/*")
            || line.includes("export ")
            || line.includes("class ")
            || line.includes("function ")
            || line.includes("interface ")
            || line.includes("type ")
          ) {
            continue;
          }

          let excerpt: string | undefined;
          for (const entry of pending) {
            if (entry.refs.length >= perSymbolLimit || totalCollected >= totalLimit) continue;
            if (!entry.regex.test(line)) continue;
            if (excerpt === undefined) {
              const startIdx = Math.max(0, i - 3);
              const endIdx = Math.min(lines.length - 1, i + 3);
              excerpt = lines
                .slice(startIdx, endIdx + 1)
                .map((l, offset) => {
                  const lineNum = startIdx + offset + 1;
                  const prefix = lineNum === i + 1 ? "> " : "  ";
                  return `${prefix}${lineNum}: ${l}`;
                })
                .join("\n");
            }
            entry.refs.push({
              filePath: relPath,
              line: i + 1,
              excerpt,
            });
            totalCollected++;
          }
        }
      } catch {
        // Ignore read errors
      }
    }

    const results = matchers
      .filter((entry) => entry.refs.length > 0)
      .map((entry) => ({ symbol: entry.symbol, references: entry.refs }));

    if (results.length === 0) {
      return "";
    }

    // Format output as clean Markdown
    let output = "\n### Symbol Call References (Cross-File Context)\n";
    output +=
      "The following are call sites and usage examples of symbols referenced in this task:\n\n";

    for (const item of results) {
      output += `#### References for symbol: \`${item.symbol.replace(/[\\`]/g, "\\$&")}\`\n`;
      for (const ref of item.references) {
        const absolutePath = resolveSafePath(this.cwd, ref.filePath);
        const label = ref.filePath.replace(/([\\[\]])/g, "\\$1");
        output += `- **File**: [${label}](${
          pathToFileURL(absolutePath).href
        }) (Line ${ref.line})\n`;
        output += `\`\`\`typescript\n${ref.excerpt}\n\`\`\`\n\n`;
      }
    }

    return output;
  }
}

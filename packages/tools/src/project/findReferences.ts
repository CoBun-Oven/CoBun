import { z } from "zod";
import { existsSync } from "fs";
import {
  createSymbolReferenceMatcher,
  prioritizeReferenceFiles,
  symbolUsageIndex,
  redactSecrets,
  pinPublishedSymbols,
  readBoundedRegularFileAsync,
  resolveSafePath,
} from "@cobun-oven/shared";
import type { CoBunTool, ToolContext, ToolResult } from "../types.js";
import {
  MAX_SYMBOL_INDEX_BYTES,
  MAX_SYMBOL_SOURCE_BYTES,
  parseSymbolIndex,
} from "./searchSymbols.js";

export const FindSymbolReferencesInputSchema = z.object({
  symbol: z
    .string()
    .trim()
    .min(1)
    .max(512)
    .describe("The symbol name to search references for."),
});

export type FindSymbolReferencesInput = z.infer<
  typeof FindSymbolReferencesInputSchema
>;

export interface SymbolReferenceEntry {
  file: string;
  line: number;
  content: string;
}

export class FindSymbolReferencesTool implements
  CoBunTool<
    FindSymbolReferencesInput,
    SymbolReferenceEntry[]
  >
{
  name = "find_symbol_references";
  description =
    "Find references, call sites, and usages of a literal symbol in the current workspace files.";
  inputSchema = FindSymbolReferencesInputSchema;
  risk = "read" as const;

  async execute(
    input: FindSymbolReferencesInput,
    ctx: ToolContext,
  ): Promise<ToolResult<SymbolReferenceEntry[]>> {
    try {
      ctx.abortSignal?.throwIfAborted();
      const { path: indexPath, assertCurrentCheckout } = pinPublishedSymbols(ctx.cwd);
      if (!existsSync(indexPath)) {
        return {
          ok: true,
          data: [],
          display:
            "Symbol index is not yet built. Please run a task first to generate the symbol map.",
        };
      }

      const rawIndex = await readBoundedRegularFileAsync(
        indexPath,
        MAX_SYMBOL_INDEX_BYTES,
      );
      assertCurrentCheckout();
      const index = rawIndex === undefined ? null : parseSymbolIndex(rawIndex);
      if (!index) {
        return {
          ok: true,
          data: [],
          display: "Symbol index format is invalid.",
        };
      }

      const primary: SymbolReferenceEntry[] = [];
      const extra: SymbolReferenceEntry[] = [];
      const limit = 300;
      let truncated = false;
      const isReference = createSymbolReferenceMatcher(input.symbol, {
        includeLocalDeclarations: true,
      });

      for (const file of Object.keys(index.files)) {
        ctx.abortSignal?.throwIfAborted();
        let content: string | undefined;
        try {
          content = await readBoundedRegularFileAsync(
            resolveSafePath(ctx.cwd, file),
            MAX_SYMBOL_SOURCE_BYTES,
          );
        } catch {
          continue;
        }
        if (content === undefined) continue;
        const lines = content.split("\n");
        const first = symbolUsageIndex(lines, isReference);
        if (first < 0) continue;
        const entry = (index: number) => ({
          file,
          line: index + 1,
          content: redactSecrets(lines[index].trim()).slice(0, 500),
        });
        primary.push(entry(first));
        if (primary.length >= limit) {
          truncated = true;
          break;
        }
        // Never let a generated or heavily used module consume every available slot.
        for (const [index, line] of lines.entries()) {
          if (index === first || !isReference(line)) continue;
          if (primary.length + extra.length >= limit) {
            truncated = true;
            break;
          }
          extra.push(entry(index));
        }
      }
      prioritizeReferenceFiles(primary, item => item.file);
      truncated ||= primary.length + extra.length > limit;
      const results = primary.concat(extra).slice(0, limit);

      ctx.abortSignal?.throwIfAborted();
      assertCurrentCheckout();
      const display = results.length > 0
        ? `Found ${results.length} references for symbol "${input.symbol}":\n`
          + results
            .map(
              (r) => `- ${r.file}:${r.line} -> ${r.content.substring(0, 100)}`,
            )
            .join("\n")
        : `No references found for symbol "${input.symbol}".`;

      return {
        ok: true,
        data: results,
        display,
        metadata: { truncated },
      };
    } catch (error: unknown) {
      return {
        ok: false,
        error: `Failed to find references: ${
          error instanceof Error ? error.message : String(error)
        }`,
      };
    }
  }
}

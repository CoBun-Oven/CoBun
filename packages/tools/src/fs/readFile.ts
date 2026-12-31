import { z } from "zod";
import { readBoundedRegularFile } from "@cobun-oven/shared";
import { CoBunTool, ToolContext, ToolResult } from "../types.js";
import { fileWindow } from "./fileWindow.js";
import { MAX_TOOL_FILE_BYTES } from "./fileLimits.js";
import { resolveReadableFile } from "./skillPaths.js";
import { hasFullHostAccess } from "./toolPaths.js";

export const ReadFileInputSchema = z.object({
  path: z.string().min(1).max(4096),
  query: z.string().min(1).max(512).regex(/^[^\r\n]+$/).optional(),
  startLine: z.number().int().positive().optional(),
  endLine: z.number().int().positive().optional(),
});

export type ReadFileInput = z.infer<typeof ReadFileInputSchema>;

export class ReadFileTool implements CoBunTool<ReadFileInput, string> {
  name = "read_file";
  description =
    "Read an existing project file, any host file when unrestricted Full Access is active, or an active Skill resource addressed as skill://<skill-name>/<path>. Skip reads for new outputs. Create them directly with write_file (intent=create). Defaults to 400 lines. Use query for the first literal match and nearby lines, optionally within startLine/endLine. Prefer exact edit_file on excerpts.";
  inputSchema = ReadFileInputSchema;
  risk = "read" as const;
  execution = {
    version: 2,
    readOnly: true,
    idempotent: true,
    concurrency: "parallel",
    cancellation: "boundary",
    timeoutMs: 120_000,
    outputSchema: z.string(),
  } as const;

  async execute(
    input: ReadFileInput,
    ctx: ToolContext,
  ): Promise<ToolResult<string>> {
    try {
      const safePath = resolveReadableFile(ctx, input.path);
      const content = readBoundedRegularFile(safePath, MAX_TOOL_FILE_BYTES, {
        allowSymbolicLink: hasFullHostAccess(ctx),
      });
      if (content === undefined) {
        ctx.fileVersions?.observe(safePath, content);
        throw new Error(`File not found: ${input.path}`);
      }
      const view = fileWindow(content, input);
      const coverage = ctx.fileVersions?.observe(safePath, content, view.coverage);
      let continuation = view.continuation;
      if (coverage && (view.coverage.start > 1 || view.coverage.end < view.coverage.total)) {
        if (coverage.next) {
          const [first, last] = coverage.next;
          continuation = `For full coverage, next missing range: startLine=${first}, endLine=${
            Math.min(last, first + 399)
          }.`;
        } else continuation = "All lines already seen at this version. Reuse prior pages.";
      }
      const hint = [view.hint, continuation].filter(Boolean).join(" ");
      return {
        ok: true,
        data: view.data,
        display: `Read ${view.range} in ${input.path}`,
        ...(hint ? { metadata: { fileWindow: hint } } : {}),
      };
    } catch (error: unknown) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
}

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
    "Read a project file, any host file when unrestricted Full Access is active, or an active Skill resource addressed as skill://<skill-name>/<path>. Defaults to 400 lines. Use query for the first literal match and nearby lines, optionally within startLine/endLine. Prefer exact edit_file on excerpts.";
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
      ctx.fileVersions?.observe(safePath, content, view.coverage);
      return {
        ok: true,
        data: view.data,
        display: `Read ${view.range} in ${input.path}`,
        ...(view.hint ? { metadata: { fileWindow: view.hint } } : {}),
      };
    } catch (error: unknown) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
}

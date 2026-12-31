import { z } from "zod";
import { createHash } from "crypto";
import { readBoundedRegularFile } from "@cobun-oven/shared";
import { existsSync } from "fs";
import { CoBunTool, ToolContext, ToolResult } from "../types.js";
import { atomicWriteToolFile, fileWriteReceipt } from "./atomicWrite.js";
import { MAX_TOOL_FILE_BYTES } from "./fileLimits.js";
import { hasFullHostAccess, recoveryFilePath, resolveToolPath } from "./toolPaths.js";

export const WriteFileInputSchema = z.object({
  path: z.string().trim().min(1).max(4096),
  content: z.string().max(5_000_000),
  intent: z.enum(["create", "overwrite", "upsert"]).optional().describe(
    "New output: create (fails if present). Replacing an observed existing file: overwrite. Omit for upsert only when either is intended.",
  ),
  expectedHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/i)
    .optional()
    .describe(
      "Omit by default, including after your own write. Only copy an explicitly supplied current SHA-256. Never invent one.",
    ),
});

export type WriteFileInput = z.infer<typeof WriteFileInputSchema>;

export class WriteFileTool implements CoBunTool<WriteFileInput, void> {
  name = "write_file";
  description =
    "Atomically write a complete project file (any host path with unrestricted Full Access). Normally send only path, content and intent. Use create once for a new file, overwrite after reading an existing file. A successful write is final for that content. Versions are checked automatically. On conflict, reread and merge changes.";
  inputSchema = WriteFileInputSchema;
  risk = "write" as const;

  recoveryIdentity(input: WriteFileInput, workspaceRoot: string) {
    return {
      ...input,
      path: recoveryFilePath(workspaceRoot, input.path),
      intent: input.intent ?? "upsert",
      ...(input.expectedHash ? { expectedHash: input.expectedHash.toLowerCase() } : {}),
    };
  }

  async execute(
    input: WriteFileInput,
    ctx: ToolContext,
  ): Promise<ToolResult<void>> {
    try {
      const safePath = resolveToolPath(ctx, input.path);
      const fullHostAccess = hasFullHostAccess(ctx);
      let current: string | undefined;
      let currentContentKnown = true;
      try {
        current = readBoundedRegularFile(safePath, MAX_TOOL_FILE_BYTES);
      } catch (error: unknown) {
        if (!fullHostAccess) throw error;
        currentContentKnown = false;
      }
      const fileExists = currentContentKnown
        ? current !== undefined
        : existsSync(safePath);
      if (input.intent === "create" && fileExists) {
        return {
          ok: false,
          error:
            `File already exists: ${input.path}. Read it before deciding whether to replace it.`,
        };
      }
      if (input.intent === "overwrite" && !fileExists) {
        return {
          ok: false,
          error:
            `File does not exist: ${input.path}. Check the path and use intent=create for a new file.`,
        };
      }
      ctx.fileVersions?.assertCurrent(safePath, current, input.path, currentContentKnown);
      ctx.fileVersions?.assertComplete(safePath, input.path);
      if (input.expectedHash) {
        if (!currentContentKnown) {
          return {
            ok: false,
            error:
              `Cannot verify expectedHash because the existing file could not be read within tool bounds: ${input.path}`,
          };
        }
        if (current === undefined) {
          return {
            ok: false,
            error: `Cannot verify expectedHash because the file does not exist: ${input.path}`,
          };
        }
        const currentHash = createHash("sha256").update(current).digest("hex");
        if (currentHash !== input.expectedHash.toLowerCase()) {
          return {
            ok: false,
            error: `File hash mismatch for ${input.path}; refusing to overwrite concurrent edits.`,
          };
        }
      }
      atomicWriteToolFile(
        ctx.cwd,
        input.path,
        input.content,
        currentContentKnown ? (current ?? null) : undefined,
        {
          allowOutsideWorkspace: fullHostAccess,
        },
      );

      const fileWrite = currentContentKnown
        ? fileWriteReceipt(current ?? null, input.content)
        : undefined;
      if (fileWrite) ctx.fileVersions?.record(safePath, fileWrite.afterHash);
      else ctx.fileVersions?.observe(safePath, input.content);
      return {
        ok: true,
        display: currentContentKnown
          ? `${fileExists ? "Updated" : "Created"} ${input.path}`
          : `Wrote file to ${input.path}`,
        ...(fileWrite ? { metadata: { fileWrite } } : {}),
      };
    } catch (error: unknown) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
}

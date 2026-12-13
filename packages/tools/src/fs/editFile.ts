import { z } from "zod";
import { readBoundedRegularFile } from "@cobun-oven/shared";
import { CoBunTool, ToolContext, ToolResult } from "../types.js";
import { verifySyntax, replaceDeclaration } from "./editSyntax.js";
import { replaceProse } from "./editText.js";
import { MAX_TOOL_FILE_BYTES } from "./fileLimits.js";
import { atomicWriteToolFile, fileWriteReceipt } from "./atomicWrite.js";
import { hasFullHostAccess, recoveryFilePath, resolveToolPath } from "./toolPaths.js";
import { buildToolChildEnvironment } from "../runtime/toolEnvironment.js";

export const EditFileInputSchema = z.object({
  path: z.string().trim().min(1).max(4096),
  oldText: z.string().min(1).max(5_000_000),
  newText: z.string().max(5_000_000),
  replaceAll: z.boolean().optional(),
});

export type EditFileInput = z.infer<typeof EditFileInputSchema>;

export class EditFileTool implements CoBunTool<EditFileInput, void> {
  name = "edit_file";
  description =
    "Replace oldText with newText inside a project file, or any host file when unrestricted Full Access is active. If replaceAll is false (default), oldText must occur exactly once in the file to prevent accidental edits.";
  inputSchema = EditFileInputSchema;
  risk = "write" as const;

  recoveryIdentity(input: EditFileInput, workspaceRoot: string) {
    return {
      path: recoveryFilePath(workspaceRoot, input.path),
      oldText: input.oldText.replace(/\r\n/g, "\n"),
      newText: input.newText.replace(/\r\n/g, "\n"),
      replaceAll: input.replaceAll ?? false,
    };
  }

  async execute(
    input: EditFileInput,
    ctx: ToolContext,
  ): Promise<ToolResult<void>> {
    try {
      const safePath = resolveToolPath(ctx, input.path);
      const originalContent = readBoundedRegularFile(
        safePath,
        MAX_TOOL_FILE_BYTES,
      );
      ctx.fileVersions?.assertCurrent(safePath, originalContent, input.path);
      if (originalContent === undefined) {
        return { ok: false, error: `File not found: ${input.path}` };
      }

      // Normalize line endings
      const fileContent = originalContent.replace(/\r\n/g, "\n");
      const oldTextNorm = input.oldText.replace(/\r\n/g, "\n");
      const newTextNorm = input.newText.replace(/\r\n/g, "\n");

      if (!oldTextNorm) return { ok: false, error: "oldText must not be empty." };
      const first = fileContent.indexOf(oldTextNorm);
      if (first >= 0) {
        const next = first + oldTextNorm.length;
        if (!input.replaceAll && fileContent.indexOf(oldTextNorm, first + 1) >= 0) {
          return {
            ok: false,
            error:
              `Found multiple occurrences of oldText in "${input.path}". Please make it unique or enable replaceAll.`,
          };
        }
        let length = fileContent.length;
        const updated = input.replaceAll
          ? fileContent.replaceAll(oldTextNorm, () => {
            length += newTextNorm.length - oldTextNorm.length;
            if (length > MAX_TOOL_FILE_BYTES)
              throw Error("Replacement exceeds the file size limit.");
            return newTextNorm;
          })
          : fileContent.slice(0, first) + newTextNorm + fileContent.slice(next);
        const write = await this.checkAndWrite(
          ctx,
          input.path,
          safePath,
          updated,
          originalContent,
        );
        if (!write.ok) return write;
        return {
          ...write,
          display: `Successfully replaced content in ${input.path}`,
        };
      }

      ctx.fileVersions?.assertComplete(safePath, input.path);
      // A failed search in a large document must not start a quadratic comparison.
      const miss =
        `Could not find target content in "${input.path}". Use read_file with query to locate a unique exact oldText.`;
      if (fileContent.length > 512_000 || oldTextNorm.length > 64_000)
        return { ok: false, error: miss };
      let fallback: { updated: string; display: string } | null = null;
      if (/\.(?:txt|md|rst)$/i.test(input.path)) {
        fallback = replaceProse(
          input.path,
          fileContent,
          oldTextNorm,
          newTextNorm,
          input.replaceAll,
        );
      } else if (!input.replaceAll) {
        const updated = await replaceDeclaration(
          input.path,
          fileContent,
          oldTextNorm,
          newTextNorm,
          buildToolChildEnvironment(ctx),
        );
        if (updated !== null)
          fallback = {
            updated,
            display: `AST-matched replacement in ${input.path}. Verify the changed declaration.`,
          };
      }
      if (!fallback) return { ok: false, error: miss };
      const write = await this.checkAndWrite(
        ctx,
        input.path,
        safePath,
        fallback.updated,
        originalContent,
      );
      return write.ok ? { ...write, display: fallback.display } : write;
    } catch (error: unknown) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private async checkAndWrite(
    ctx: ToolContext,
    filePath: string,
    safePath: string,
    updated: string,
    originalContent: string,
  ): Promise<ToolResult<void>> {
    if (updated.length > MAX_TOOL_FILE_BYTES)
      return { ok: false, error: "Replacement exceeds the file size limit." };
    const syntaxError = await verifySyntax(
      filePath,
      updated,
      buildToolChildEnvironment(ctx),
    );
    if (syntaxError) {
      return {
        ok: false,
        error:
          `Applying this edit would introduce the following syntax error(s). Please correct your replacement block:\n${syntaxError}`,
      };
    }
    const finalContent = originalContent.includes("\r\n")
      ? updated.replace(/\n/g, "\r\n")
      : updated;
    if (Buffer.byteLength(finalContent) > MAX_TOOL_FILE_BYTES)
      return { ok: false, error: "Replacement exceeds the file size limit." };
    atomicWriteToolFile(ctx.cwd, safePath, finalContent, originalContent, {
      allowOutsideWorkspace: hasFullHostAccess(ctx),
    });
    const fileWrite = fileWriteReceipt(originalContent, finalContent);
    ctx.fileVersions?.record(safePath, fileWrite.afterHash);
    return { ok: true, metadata: { fileWrite } };
  }
}

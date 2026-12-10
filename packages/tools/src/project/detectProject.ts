import { z } from "zod";
import { detectProject, type ProjectIndex } from "@cobun-oven/workspace";
import type { CoBunTool, ToolContext, ToolResult } from "../types.js";
export type { ProjectIndex } from "@cobun-oven/workspace";

export const DetectProjectInputSchema = z.object({});
export type DetectProjectInput = z.infer<typeof DetectProjectInputSchema>;

export class DetectProjectTool implements
  CoBunTool<
    DetectProjectInput,
    ProjectIndex
  >
{
  name = "detect_project";
  description =
    "Detect project profile including programming languages, frameworks, package manager, test/lint/build scripts, and main entry files.";
  inputSchema = DetectProjectInputSchema;
  risk = "read" as const;

  async execute(
    _input: DetectProjectInput,
    ctx: ToolContext,
  ): Promise<ToolResult<ProjectIndex>> {
    try {
      const data = detectProject(ctx.cwd);
      return {
        ok: true,
        data,
        display: `Detected Project: ${data.detectedLanguages.join(", ")} project. Frameworks: ${
          data.frameworks.join(", ") || "None"
        }. PM: ${data.packageManager || "None"}`,
      };
    } catch (error: unknown) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
}

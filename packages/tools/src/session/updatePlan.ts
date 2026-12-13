import { TaskPlanNotesSchema } from "@cobun-oven/shared";
import { z } from "zod";
import type { CoBunTool, ToolContext, ToolResult } from "../types.js";

export const UpdatePlanInputSchema = z
  .object({
    ...TaskPlanNotesSchema.shape,
    replaceRequirements: z.boolean().optional().describe(
      "Only when a later user instruction supersedes prior requirements. Explain the change.",
    ),
    supersededBy: z.string().trim().min(1).max(240).optional().describe(
      "For a reduction quote the latest user correction in full, e.g. 'Only deliver draft.json', 'Replace draft.json with final.json' or 'Skip order.json'. Retain ambiguous requirements. Never quote secrets.",
    ),
    explanation: z
      .string()
      .trim()
      .min(1)
      .max(1000)
      .describe("Brief reason for changing the plan.")
      .optional(),
    plan: z
      .array(
        z.object({
          step: z.string().trim().min(1).max(1000),
          status: z.enum(["pending", "in_progress", "completed"]),
        }),
      )
      .max(100),
  })
  .superRefine((value, ctx) => {
    if (value.plan.filter((item) => item.status === "in_progress").length > 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["plan"],
        message: "At most one plan item may be in progress.",
      });
    }
    const normalizedSteps = value.plan.map((item) => item.step.toLowerCase());
    if (new Set(normalizedSteps).size !== normalizedSteps.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["plan"],
        message: "Plan steps must be unique.",
      });
    }
  });

export type UpdatePlanInput = z.infer<typeof UpdatePlanInputSchema>;

/** Lets the model keep the active chat's durable task plan accurate. */
export class UpdatePlanTool implements CoBunTool<UpdatePlanInput, unknown> {
  public readonly name = "update_plan";
  public readonly description =
    "Track this instruction's steps, user constraints and acceptance criteria. Set purpose to proposal for planning only or execution for authorized work. For execution, deliverables lists up to 8 exact workspace-relative nonempty files you will create or edit directly. Omit it for reads, deletions or build artifacts. For progress send ONLY plan (all steps, same names, at most one active). Omitted requirements persist. Preserve existing entries verbatim when adding requirements. Mark steps complete only with evidence.";
  public readonly inputSchema = UpdatePlanInputSchema;
  public readonly risk = "write" as const;

  public async execute(
    input: UpdatePlanInput,
    context: ToolContext,
  ): Promise<ToolResult<unknown>> {
    if (!context.services?.updatePlan) {
      return { ok: false, error: "Task-plan service is unavailable." };
    }
    try {
      const data = await context.services.updatePlan(input);
      return {
        ok: true,
        data,
        display: `Updated task plan with ${input.plan.length} step(s).`,
      };
    } catch (error: unknown) {
      return {
        ok: false,
        error: `Unable to update task plan: ${
          error instanceof Error ? error.message : String(error)
        }`,
      };
    }
  }
}

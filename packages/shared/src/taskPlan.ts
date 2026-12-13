import { z } from "zod";

const notes = z.array(z.string().trim().min(1).max(300)).max(8);

// A declaration only matches paths already captured as edits. Never resolve a model-supplied path here.
export const TaskDeliverablePathSchema = z.string().trim().min(1).max(240).refine(
  value =>
    !/[\u0000-\u001f\u007f\\:*?"<>|]/u.test(value)
    && value.split("/").every(segment =>
      !!segment && !/[. ]$/.test(segment) && !/^(?:\.git|\.cobun)$/i.test(segment)
    ),
  "Use a concrete workspace-relative file path with forward slashes.",
);

/** Bounded model-authored notes. These never confer tool permissions or define executable commands. */
export const TaskPlanNotesSchema = z.object({
  purpose: z.enum(["execution", "proposal"]).optional(),
  constraints: notes.optional(),
  acceptance: notes.optional(),
  deliverables: z.array(TaskDeliverablePathSchema).max(8)
    .refine(files => new Set(files).size === files.length, "Deliverable paths must be unique.")
    .optional(),
});
export type TaskPlanNotes = z.infer<typeof TaskPlanNotesSchema>;

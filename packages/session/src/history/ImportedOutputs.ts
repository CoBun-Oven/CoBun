import { z } from "zod";

const path = z.string().min(1).max(1024).refine(value =>
  value === value.trim() && !/[\\:\x00-\x1f\x7f]/.test(value)
  && value.split("/").every(part => part && !part.startsWith("."))
);
const identity = z.string().min(1).max(200).regex(/^[^\x00-\x1f\x7f]+$/);
const origin = {
  path,
  originalPath: path.optional(),
  id: identity,
  createdAt: z.string().datetime({ offset: true }),
};

/** Only display provenance travels with a copied output. No executable tool or checkpoint state. */
export const ImportedOutputsSchema = z.array(z.discriminatedUnion("kind", [
  z.strictObject({
    ...origin,
    kind: z.literal("media"),
    messageId: identity.max(160).optional(),
    sourceImage: path.nullable().optional(),
  }),
  z.strictObject({
    ...origin,
    kind: z.literal("file"),
    deliverable: z.boolean(),
    toolCallId: identity.optional(),
  }),
  z.strictObject({ kind: z.literal("resource"), path }),
])).max(50).refine(items => new Set(items.map(item => item.path)).size === items.length);

export type ImportedOutputs = z.infer<typeof ImportedOutputsSchema>;
export const IMPORTED_OUTPUTS_EVENT = "conversation_outputs_imported";

/** Imported outputs are separate from activity, usage, edits and undo history. */
export function importedOutputs(
  events: readonly { type: string; payload: unknown }[],
): ImportedOutputs {
  const record = events.find(event => event.type === IMPORTED_OUTPUTS_EVENT);
  if (!record) return [];
  return ImportedOutputsSchema.safeParse(record.payload).data ?? [];
}

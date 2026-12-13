import { z } from "zod";

/** Convert a tool's Zod input contract without depending on Zod internals. */
export function zodToJsonSchema(schema: z.ZodTypeAny): Record<string, unknown> {
  const converted = z.toJSONSchema(schema, {
    io: "input",
    reused: "inline",
    target: "draft-07",
  });
  if (
    typeof converted !== "object"
    || converted === null
    || Array.isArray(converted)
  ) {
    return { type: "object" };
  }
  const json = { ...(converted as Record<string, unknown>) };
  delete json.$schema;
  return json;
}

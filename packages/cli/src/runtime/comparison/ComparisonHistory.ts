import { createHash } from "node:crypto";
import { z } from "zod";
import {
  readBoundedRegularFile,
  replacePrivateFileAtomically,
  resolveSafePath,
} from "@cobun-oven/shared";
import { comparisonName } from "./ComparisonPlan.js";
import { Answer } from "./ModelComparison.js";
import type { ComparisonSnapshot } from "../../workspace-protocol/Comparison.js";

type Run = NonNullable<ComparisonSnapshot["run"]>;
const result = z.strictObject({
  model: comparisonName,
  status: Answer.shape.status,
  text: z.string().max(2 * 1024 * 1024),
  cost: z.number().nonnegative().optional(),
  elapsedMs: z.number().int().nonnegative().optional(),
  verification: z.string().max(200).optional(),
  usage: Answer.shape.receipt.unwrap().shape.usage,
  changes: z.array(
    z.strictObject({ file: z.string().max(4096), patch: z.string().max(1024 * 1024).nullable() }),
  ).max(80),
});
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const receipt = z.strictObject({
  version: z.literal(1),
  id: z.uuid(),
  report: z.uuid(),
  prompt: z.string().max(32000),
  models: z.array(comparisonName).min(2).max(3),
  edits: z.boolean(),
  failed: z.boolean(),
  hashes: z.array(z.string().regex(/^[a-f0-9]{64}$/).nullable()).max(3),
});
function location(root: string, session: string) {
  return resolveSafePath(root, ".cobun/comparisons/latest-" + digest(session) + ".json");
}

/** Index existing reports without duplicating patch bodies or storing the raw prompt. */
export function comparisonIndex(root: string, session: string, report: string, run: Run) {
  const hashes: (string | null)[] = run.models.map(() => null);
  return (index?: number) => {
    if (index !== undefined) hashes[index] = digest(JSON.stringify(run.results[index]));
    const { id, prompt, models, edits, failed } = run;
    replacePrivateFileAtomically(
      location(root, session),
      JSON.stringify({ version: 1, id, report, prompt, models, edits, failed, hashes }),
    );
  };
}

/** Saved project files are untrusted. They can only produce a read-only view, never a job. */
export function lastComparison(root: string, session: string): Run | undefined {
  try {
    const raw = readBoundedRegularFile(location(root, session), 256 * 1024);
    if (!raw) return;
    const { id, report, prompt, models, edits, failed, hashes } = receipt.parse(JSON.parse(raw));
    if (hashes.length !== models.length) return;
    const results = models.map((model, i) => {
      if (!hashes[i]) return null;
      try {
        const path = resolveSafePath(root, ".cobun/comparisons/" + report + "/" + i + ".json");
        const content = readBoundedRegularFile(path, 12 * 1024 * 1024);
        if (!content || digest(content) !== hashes[i]) return null;
        const parsed = result.safeParse(JSON.parse(content));
        return parsed.success && parsed.data.model === model ? parsed.data : null;
      } catch {
        // An unreadable candidate must not hide intact siblings.
        return null;
      }
    });
    if (!results.some(Boolean)) return;
    return {
      id,
      prompt,
      models,
      edits,
      results,
      failed: failed || results.includes(null),
      running: false,
      stopping: false,
      restored: true,
    };
  } catch {
    return;
  }
}

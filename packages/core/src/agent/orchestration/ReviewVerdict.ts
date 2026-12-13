import { z } from "zod";
import { dataPath, replacePrivateFileAtomically, redactSecrets } from "@cobun-oven/shared";
const ReviewFindingSchema = z.object({
  id: z.string().trim().min(1).max(120).prefault("finding"),
  severity: z.enum(["P0", "P1", "P2", "P3"]),
  title: z.string().trim().min(1).max(500),
  file: z.string().trim().min(1).max(1_000),
  line: z.number().int().positive().max(10_000_000).optional(),
  evidence: z.string().trim().min(1).max(8_000),
  impact: z.string().trim().min(1).max(8_000),
  remediation: z.string().trim().min(1).max(8_000),
  disposition: z
    .enum(["open", "accepted", "fixed", "wont_fix"])
    .prefault("open"),
});

const ReviewVerdictSchema = z.object({
  verdict: z.enum(["approved", "rejected"]),
  feedback: z.string().prefault(""),
  findings: z.array(ReviewFindingSchema).max(100).prefault([]),
});

export type ReviewVerdict = z.infer<typeof ReviewVerdictSchema>;

/** Accept a single bounded verdict. Never infer approval from a nested object or example. */
export function parseReviewVerdict(text: string): ReviewVerdict {
  const bounded = text.length <= 32000 ? text.trim() : "";
  const rawJson = /^```(?:json)?\s*([\s\S]*?)```$/i.exec(bounded)?.[1] ?? bounded;
  if (!rawJson) {
    return {
      verdict: "rejected",
      feedback: "Reviewer did not return a structured verdict.",
      findings: [],
    };
  }
  try {
    const parsed = ReviewVerdictSchema.safeParse(JSON.parse(rawJson));
    if (!parsed.success) {
      return {
        verdict: "rejected",
        feedback: `Invalid reviewer verdict: ${parsed.error.message}`,
        findings: [],
      };
    }
    const blocking = parsed.data.findings.some(
      (finding) =>
        (finding.severity === "P0" || finding.severity === "P1")
        && finding.disposition !== "fixed",
    );
    return blocking && parsed.data.verdict === "approved"
      ? {
        ...parsed.data,
        verdict: "rejected",
        feedback: `${parsed.data.feedback} Blocking P0/P1 findings remain open.`,
      }
      : parsed.data;
  } catch (error: unknown) {
    return {
      verdict: "rejected",
      feedback: `Invalid reviewer JSON: ${errorMessage(error)}`,
      findings: [],
    };
  }
}

/** Write supplementary review evidence after the child has settled. */
export function persistReviewArtifact(
  cwd: string,
  perspective: string,
  verdict: ReviewVerdict,
): void {
  const safePerspective = perspective.replace(/[^a-zA-Z0-9._-]+/g, "-").slice(0, 80) || "review";
  try {
    replacePrivateFileAtomically(
      dataPath(cwd, "reviews", `${safePerspective}.json`),
      JSON.stringify(
        {
          schemaVersion: 1,
          perspective,
          reviewedAt: new Date().toISOString(),
          ...verdict,
        },
        null,
        2,
      ),
    );
  } catch {
    // A review artifact is supplementary evidence; a filesystem failure must
    // never turn a completed agent run into a false success or crash.
  }
}

export function errorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return redactSecrets(raw)
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 2000);
}

/** Preserve actionable evidence even when a reviewer returned only structured findings. */
export function repairFeedback(reviews: readonly ReviewVerdict[]): string {
  const rejected = reviews.filter(review => review.verdict === "rejected");
  const findings = rejected.flatMap(review => review.findings)
    .filter(finding => finding.disposition !== "fixed")
    .sort((a, b) => a.severity.localeCompare(b.severity));
  const lines = new Set<string>();
  for (const finding of findings) {
    const location = finding.file.slice(0, 300) + (finding.line ? ":" + finding.line : "");
    lines.add(
      redactSecrets(
        [
          finding.severity,
          location,
          finding.title.slice(0, 200),
          finding.evidence.slice(0, 450),
          finding.remediation.slice(0, 450),
        ].join(" | "),
      ),
    );
  }
  const notes = rejected.map(review => redactSecrets(review.feedback).trim().slice(0, 500)).filter(
    Boolean,
  );
  return [...new Set(notes), ...lines].join("\n").slice(0, 6000);
}

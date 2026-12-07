import { execFileSync } from "node:child_process";
import { join } from "node:path";
import picocolors from "picocolors";
import {
  dataPath,
  ensurePrivateDirectory,
  HIDDEN_CHILD_PROCESS_OPTIONS,
  redactSecrets,
  replacePrivateFileAtomically,
} from "@cobun-oven/shared";
import { createCliRunOverrides } from "../runtime/CliRunOverrides.js";
import { ReviewArtifactSchema, type ReviewArtifact } from "./review.js";
import { exitCodeForOutcome, runAgent } from "./run.js";

const SAFE_GIT_REF_PATTERN = /^[a-zA-Z0-9._/@^{}~-]+$/;
const SAFE_ARTIFACT_NAME_PATTERN = /^[a-zA-Z0-9._-]+$/;
const MAX_REVIEW_DIFF_CHARS = 80_000;

export interface LocalReviewDiffOptions {
  staged?: boolean;
  base?: string;
}

export interface LocalReviewDiffResult {
  ok: boolean;
  scopeLabel: string;
  files: string[];
  diff: string;
  truncated: boolean;
  error?: string;
}

export interface LocalReviewRunOptions extends LocalReviewDiffOptions {
  provider?: string;
  model?: string;
  maxTurns?: number;
  save?: string | boolean;
  json?: boolean;
  agentProfile?: string;
}

const READ_ONLY_REVIEW_ALLOWED_TOOLS = [
  "read_file",
  "list_files",
  "glob",
  "grep",
  "git_diff",
  "git_status",
  "inspect_project",
  "detect_project",
  "search_symbols",
  "find_symbol_references",
];

/** Validate a git ref and collect bounded diff text for local AI code review. */
export function collectLocalReviewDiff(
  cwd: string,
  options: LocalReviewDiffOptions = {},
): LocalReviewDiffResult {
  const execOpts = {
    ...HIDDEN_CHILD_PROCESS_OPTIONS,
    cwd,
    encoding: "utf8" as const,
    maxBuffer: 4 * 1024 * 1024,
  };

  let gitDiffArgs: string[];
  let gitNameArgs: string[];
  let scopeLabel: string;

  if (options.base) {
    const base = options.base.trim();
    if (!base || base.startsWith("-") || !SAFE_GIT_REF_PATTERN.test(base)) {
      return {
        ok: false,
        scopeLabel: base || "base",
        files: [],
        diff: "",
        truncated: false,
        error: `Invalid git base ref: ${base || "(empty)"}`,
      };
    }
    scopeLabel = `${base}...HEAD`;
    gitDiffArgs = ["diff", "--no-color", `${base}...HEAD`];
    gitNameArgs = ["diff", "--name-only", `${base}...HEAD`];
  } else if (options.staged) {
    scopeLabel = "staged";
    gitDiffArgs = ["diff", "--cached", "--no-color"];
    gitNameArgs = ["diff", "--cached", "--name-only"];
  } else {
    scopeLabel = "working-tree";
    gitDiffArgs = ["diff", "HEAD", "--no-color"];
    gitNameArgs = ["diff", "HEAD", "--name-only"];
  }

  try {
    let rawFiles = execFileSync("git", gitNameArgs, execOpts)
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    let rawDiff = execFileSync("git", gitDiffArgs, execOpts);

    // Also inspect untracked files in working-tree mode when HEAD diff is empty or partial.
    if (!options.base && !options.staged) {
      const untracked = execFileSync(
        "git",
        ["ls-files", "--others", "--exclude-standard"],
        execOpts,
      )
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      if (untracked.length > 0) {
        rawFiles = Array.from(new Set([...rawFiles, ...untracked]));
        rawDiff = `${rawDiff}\n# Untracked files:\n${untracked.map((f) => `+ ${f}`).join("\n")}\n`;
      }
    }

    const files = rawFiles.slice(0, 200);
    let diff = redactSecrets(rawDiff.trim());
    let truncated = false;
    if (diff.length > MAX_REVIEW_DIFF_CHARS) {
      diff = `${diff.slice(0, MAX_REVIEW_DIFF_CHARS)}\n\n... [truncated by CoBun review runner]`;
      truncated = true;
    }

    return {
      ok: true,
      scopeLabel,
      files,
      diff,
      truncated,
    };
  } catch (error: unknown) {
    return {
      ok: false,
      scopeLabel,
      files: [],
      diff: "",
      truncated: false,
      error: redactSecrets(error instanceof Error ? error.message : String(error)),
    };
  }
}

/** Build the structured prompt instructing CoBun's read-only reviewer pass. */
export function buildLocalReviewPrompt(diffResult: LocalReviewDiffResult): string {
  return [
    `Perform a rigorous, evidence-backed code review of the ${diffResult.scopeLabel} changes.`,
    `Changed files (${diffResult.files.length}): ${diffResult.files.join(", ") || "(none)"}`,
    diffResult.truncated
      ? "Note: diff was truncated for length; use read_file / grep to inspect full file context where needed."
      : "Inspect surrounding files with read_file / grep when needed to verify invariants.",
    "",
    "Focus on bugs, security/path-boundary flaws, concurrency/state regressions, missing tests, and broken contracts.",
    "Do NOT propose style-only nitpicks unless they cause real risk.",
    "When saving/exporting or in your final section, include a concise JSON block matching CoBun's ReviewArtifact schema (`schemaVersion: 1`, `perspective`, `reviewedAt`, `verdict`, `feedback`, `findings`).",
    "",
    "```diff",
    diffResult.diff,
    "```",
  ].join("\n");
}

/** Extract and validate a structured ReviewArtifact JSON block from model output. */
export function parseReviewArtifactJson(
  rawText: string,
  perspective = "local-cli-review",
): ReviewArtifact | undefined {
  const candidates: string[] = [];
  const fenced = /```(?:json)?\s*\n([\s\S]*?)```/gi;
  for (const match of rawText.matchAll(fenced)) {
    if (match[1]?.trim()) candidates.push(match[1].trim());
  }
  const trimmed = rawText.trim();
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    candidates.push(trimmed);
  }
  for (const candidate of candidates) {
    try {
      const parsedJson: unknown = JSON.parse(candidate);
      if (typeof parsedJson !== "object" || parsedJson === null) continue;
      const record = parsedJson as Record<string, unknown>;
      const normalized = {
        schemaVersion: 1,
        perspective: typeof record.perspective === "string" && record.perspective.trim()
          ? record.perspective.trim()
          : perspective,
        reviewedAt: typeof record.reviewedAt === "string" && record.reviewedAt.trim()
          ? record.reviewedAt.trim()
          : new Date().toISOString(),
        verdict: record.verdict === "rejected" ? "rejected" : "approved",
        feedback: typeof record.feedback === "string"
          ? redactSecrets(record.feedback)
          : "Automated local code review completed.",
        findings: Array.isArray(record.findings) ? record.findings : [],
      };
      const result = ReviewArtifactSchema.safeParse(normalized);
      if (result.success) return result.data;
    } catch {
      // Try next JSON block.
    }
  }
  return undefined;
}

/** Execute a read-only local AI review over git diffs cleanly from the CLI. */
export async function runLocalCodeReview(
  cwd: string,
  options: LocalReviewRunOptions = {},
): Promise<number> {
  const diffResult = collectLocalReviewDiff(cwd, options);
  if (!diffResult.ok) {
    console.error(picocolors.red(`✖ Review diff failed: ${diffResult.error}`));
    return 1;
  }
  if (diffResult.files.length === 0 && !diffResult.diff) {
    if (options.json) {
      console.log(
        JSON.stringify({
          ok: true,
          clean: true,
          scope: diffResult.scopeLabel,
          findings: [],
        }),
      );
    } else {
      console.log(picocolors.green(`✔ No changes in ${diffResult.scopeLabel} to review.`));
    }
    return 0;
  }

  let captureText = "";
  const overrides = createCliRunOverrides({
    provider: options.provider,
    model: options.model,
    fullAccess: false,
  });

  const outcome = await runAgent(
    cwd,
    buildLocalReviewPrompt(diffResult),
    overrides,
    false,
    {
      nonInteractive: true,
      maxTurns: options.maxTurns ?? 12,
      agentProfile: options.agentProfile,
      allowedTools: READ_ONLY_REVIEW_ALLOWED_TOOLS,
      outputFormat: options.json ? "json" : "plain",
      onResultText: (text) => {
        captureText = text;
      },
    },
  );

  if (options.save && captureText.trim()) {
    const artifact = parseReviewArtifactJson(captureText, `local-${diffResult.scopeLabel}`);
    if (artifact) {
      const requestedName = typeof options.save === "string" && options.save.trim()
        ? options.save.trim()
        : `local-${diffResult.scopeLabel}-${new Date().toISOString().replace(/[:.]/g, "-")}`;
      const safeName = SAFE_ARTIFACT_NAME_PATTERN.test(requestedName)
        ? (requestedName.endsWith(".json") ? requestedName : `${requestedName}.json`)
        : `local-review-${Date.now()}.json`;
      const reviewsRoot = dataPath(cwd, "reviews");
      ensurePrivateDirectory(reviewsRoot);
      const outFile = join(reviewsRoot, safeName);
      replacePrivateFileAtomically(outFile, `${JSON.stringify(artifact, null, 2)}\n`);
      if (!options.json) {
        console.log(picocolors.green(`✔ Saved review artifact: .cobun/reviews/${safeName}`));
      }
    }
  }

  return exitCodeForOutcome(outcome);
}

import { promises as fs } from "fs";
import { dirname, relative, resolve } from "path";
import { inspectVerificationCandidates } from "@cobun-oven/workspace";
import { resolveSafePath } from "@cobun-oven/shared";
import { writeNewScaffoldFile } from "./ScaffoldFileWriter.js";

export interface ProjectScaffoldOptions {
  /** Preserve the pre-0.7.6 behavior and create only COBUN.md. */
  minimal?: boolean;
}

export interface ProjectScaffoldFile {
  path: string;
  status: "created" | "existing";
  purpose: "agent-contract" | "verification" | "workflow";
}

export interface ProjectScaffoldResult {
  files: ProjectScaffoldFile[];
  ecosystems: string[];
  verificationSuites: string[];
  warnings: string[];
}

interface ScaffoldEntry {
  path: string;
  content: string;
  purpose: ProjectScaffoldFile["purpose"];
}

/** Create a safe, non-destructive project contract for CoBun's agent runtime. */
export async function scaffoldAgentProject(
  cwd: string,
  options: ProjectScaffoldOptions = {},
): Promise<ProjectScaffoldResult> {
  const workspace = await fs.realpath(resolve(cwd));
  const project = inspectVerificationCandidates(workspace);
  const files: ProjectScaffoldFile[] = [];
  const warnings = project.warnings;
  const entries: ScaffoldEntry[] = [
    {
      path: "COBUN.md",
      content: renderAgentContract(project.ecosystems, project.suites),
      purpose: "agent-contract",
    },
  ];

  if (!options.minimal) {
    if (Object.keys(project.suites).length > 0) {
      entries.push({
        path: ".cobun/verification.json",
        content: `${
          JSON.stringify(
            { suites: project.suites, maxRepairAttempts: 3 },
            null,
            2,
          )
        }\n`,
        purpose: "verification",
      });
    }
    entries.push(
      {
        path: ".cobun/commands/implement.md",
        content: IMPLEMENT_WORKFLOW,
        purpose: "workflow",
      },
      {
        path: ".cobun/commands/review.md",
        content: REVIEW_WORKFLOW,
        purpose: "workflow",
      },
    );
  }

  // Validate the entire plan before creating anything: a later path conflict
  // must not leave an otherwise predictable half-initialized project.
  for (const entry of entries) {
    await inspectScaffoldTarget(workspace, entry.path);
  }
  for (const entry of entries) {
    files.push(
      await writeScaffoldFile(
        workspace,
        entry.path,
        entry.content,
        entry.purpose,
      ),
    );
  }
  const verification = files.find((file) => file.purpose === "verification");
  if (verification?.status === "created") {
    warnings.push(
      "Review the generated verification commands, then enable security.trustProjectExecutables in cobun.config.yaml before CoBun may execute them.",
    );
  } else if (verification?.status === "existing") {
    warnings.push(
      "Existing .cobun/verification.json was preserved; inferred verification candidates were not applied.",
    );
  }

  return {
    files,
    ecosystems: project.ecosystems,
    verificationSuites: Object.keys(project.suites),
    warnings,
  };
}

async function writeScaffoldFile(
  workspace: string,
  relativePath: string,
  content: string,
  purpose: ProjectScaffoldFile["purpose"],
): Promise<ProjectScaffoldFile> {
  const { target, existing } = await inspectScaffoldTarget(
    workspace,
    relativePath,
  );
  if (existing) {
    return { path: normalizePath(relativePath), status: "existing", purpose };
  }
  const parent = resolveSafePath(workspace, dirname(target));
  await fs.mkdir(parent, { recursive: true });
  const canonicalParent = await fs.realpath(parent);
  resolveSafePath(workspace, canonicalParent);
  try {
    await writeNewScaffoldFile(target, content);
    return {
      path: normalizePath(relative(workspace, target)),
      status: "created",
      purpose,
    };
  } catch (error: unknown) {
    if (isAlreadyExists(error)) {
      // A concurrent initializer may have won, but a directory or link is
      // not a successfully initialized file.
      if (!(await inspectScaffoldTarget(workspace, relativePath)).existing)
        throw error;
      return {
        path: normalizePath(relative(workspace, target)),
        status: "existing",
        purpose,
      };
    }
    throw error;
  }
}

async function inspectScaffoldTarget(
  workspace: string,
  relativePath: string,
): Promise<{ target: string; existing: boolean }> {
  const target = resolveSafePath(workspace, relativePath);
  let parent = dirname(target);
  while (parent !== workspace) {
    try {
      if (!(await fs.stat(parent)).isDirectory()) {
        throw new Error(
          `Scaffold parent must be a directory: ${normalizePath(relative(workspace, parent))}`,
        );
      }
      break;
    } catch (error: unknown) {
      if (hasErrorCode(error, "ENOENT")) {
        parent = dirname(parent);
        continue;
      }
      if (hasErrorCode(error, "ENOTDIR")) {
        throw new Error(
          `Scaffold parent must be a directory: ${normalizePath(relative(workspace, parent))}`,
          { cause: error },
        );
      }
      throw error;
    }
  }
  try {
    if (!(await fs.lstat(target)).isFile()) {
      throw new Error(
        `Scaffold target must be a regular file: ${normalizePath(relativePath)}`,
      );
    }
    return { target, existing: true };
  } catch (error: unknown) {
    if (hasErrorCode(error, "ENOENT")) return { target, existing: false };
    throw error;
  }
}

function renderAgentContract(
  ecosystems: string[],
  suites: Record<string, string>,
): string {
  const detected = ecosystems.length > 0 ? ecosystems.join(", ") : "not detected";
  const verification = Object.entries(suites)
    .map(([name, command]) => `- ${name}: \`${command}\``)
    .join("\n")
    || "- No safe command was inferred; inspect the project before choosing verification.";
  return `# CoBun Agent Contract

CoBun is an engineering agent for this project. Treat each request as an outcome to deliver, not merely a message to answer.

## Execution loop

1. Inspect the relevant code, configuration, tests, and current Git state before editing.
2. For multi-step work, maintain a short task plan with exactly one active step.
3. Make bounded changes that respect existing architecture, ownership, security, and style.
4. Use native tools for filesystem, shell, planning, and verification actions; never simulate execution in prose.
5. Run the narrowest meaningful check first, repair failures, then expand verification in proportion to risk.
6. Do not declare completion until requested artifacts exist and verification evidence has been recorded.
7. Report the outcome, changed files, verification performed, remaining risks, and any action still requiring user authority.

## Project signals

- Detected ecosystems: ${detected}
- Generated verification candidates:
${verification}

## Safety and quality

- Keep all file operations inside this workspace and preserve unrelated user changes.
- Never expose credentials or place them in source, generated artifacts, logs, or commits.
- Keep constructors free of I/O; validate external boundaries; prefer deterministic scripts for fragile repeated work.
- External publication, destructive operations, and irreversible actions require explicit authorization.
`;
}

const IMPLEMENT_WORKFLOW = `---
description: Deliver an engineering task through inspection, implementation, and verification
argument-hint: <objective and acceptance criteria>
---

Treat $ARGUMENTS as a concrete agent objective. Inspect the workspace, state a short plan when the work is multi-step, implement the complete bounded change, run risk-appropriate verification, repair failures, and finish with an evidence-backed delivery receipt. Do not stop at advice when the requested outcome requires code or artifacts.
`;

const REVIEW_WORKFLOW = `---
description: Audit an implementation without changing it
argument-hint: <scope, diff, or acceptance criteria>
---

Review $ARGUMENTS as a read-only engineering audit. Inspect relevant code and tests, prioritize correctness, security, regressions, recovery, and missing verification, and report findings with precise file references. Do not modify files unless the user separately authorizes a fix.
`;

function isAlreadyExists(error: unknown): boolean {
  return hasErrorCode(error, "EEXIST");
}

function hasErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object"
    && error !== null
    && "code" in error
    && error.code === code
  );
}

function normalizePath(path: string): string {
  return path.replace(/\\/g, "/");
}

import { existsSync } from "node:fs";
import { join } from "node:path";
import { readBoundedRegularFile } from "@cobun-oven/shared";
import {
  readNodeProject,
  MAX_PROJECT_MANIFEST_BYTES,
  packageScriptCommand,
  hasRunnableScript,
} from "./NodeProject.js";
/** Infer reviewable candidates without executing commands or writing project state. */
export function inspectVerificationCandidates(workspace: string): {
  ecosystems: string[];
  suites: Record<string, string>;
  warnings: string[];
} {
  const ecosystems: string[] = [];
  const suites: Record<string, string> = {};
  const warnings: string[] = [];
  const node = readNodeProject(workspace, warnings);
  if (node) {
    ecosystems.push("Node.js");
    for (const script of ["lint", "typecheck", "test", "build"] as const) {
      if (node.packageManager && hasRunnableScript(node, script)) {
        suites[script] = packageScriptCommand(node.packageManager, script);
      }
    }
  }

  if (existsSync(join(workspace, "Cargo.toml"))) {
    ecosystems.push("Rust");
    suites["rust-check"] = "cargo check";
    suites["rust-test"] = "cargo test";
  }
  if (existsSync(join(workspace, "go.mod"))) {
    ecosystems.push("Go");
    suites["go-test"] = "go test ./...";
  }
  if (hasPytest(workspace)) {
    ecosystems.push("Python");
    suites["python-test"] = "python -m pytest";
  } else if (
    existsSync(join(workspace, "pyproject.toml"))
    || existsSync(join(workspace, "requirements.txt"))
  ) {
    ecosystems.push("Python");
  }

  return { ecosystems: [...new Set(ecosystems)], suites, warnings };
}

/** Detect an explicitly configured Python test suite. */
export function hasPytest(workspace: string): boolean {
  if (existsSync(join(workspace, "pytest.ini"))) return true;
  for (const filename of ["pyproject.toml", "requirements.txt"]) {
    const path = join(workspace, filename);
    if (!existsSync(path)) continue;
    const content = readBoundedRegularFile(path, MAX_PROJECT_MANIFEST_BYTES);
    if (content && /(?:^|[^a-z])pytest(?:[^a-z]|$)/i.test(content)) return true;
  }
  return false;
}

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { resolvePinnedPnpmCommand } from "./pnpm-runner.mjs";

const repositoryRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const noticePaths = [
  resolve(repositoryRoot, "THIRD_PARTY_NOTICES.md"),
  resolve(repositoryRoot, "packages", "cli", "THIRD_PARTY_NOTICES.md"),
];
const checkOnly = process.argv.includes("--check");

const PackageSchema = z.object({
  name: z.string().min(1),
  versions: z.array(z.string().min(1)).min(1),
  license: z.string().min(1),
  homepage: z.string().url().optional(),
});
const LicenseReportSchema = z.record(z.string(), z.array(PackageSchema));

function runPnpmLicenses() {
  const invocation = resolvePinnedPnpmCommand(
    ["licenses", "list", "--prod", "--json"],
    repositoryRoot,
  );
  const result = spawnSync(invocation.command, invocation.args, {
    cwd: repositoryRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error((result.stderr || result.stdout).trim());
  }
  return LicenseReportSchema.parse(JSON.parse(result.stdout));
}

function renderNotices(report) {
  const lines = [
    "# Third-party notices",
    "",
    "This file records the production dependency licenses included in CoBun's",
    "published runtime bundle. It is generated from the lockfile with",
    "`pnpm notices` and does not determine CoBun's own license.",
    "",
  ];
  for (const license of Object.keys(report).sort()) {
    lines.push(`## ${license}`, "");
    for (const dependency of [...report[license]].sort((left, right) =>
      left.name.localeCompare(right.name)
    )) {
      const versions = [...dependency.versions].sort().join(", ");
      const homepage = dependency.homepage ? ` — ${dependency.homepage}` : "";
      lines.push(`- \`${dependency.name}\` ${versions}${homepage}`);
    }
    lines.push("");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

const expected = renderNotices(runPnpmLicenses());
if (checkOnly) {
  for (const noticePath of noticePaths) {
    const current = readFileSync(noticePath, "utf8");
    if (current !== expected) {
      throw new Error(
        `${noticePath} is stale. Run \`pnpm notices\` and commit both notice files.`,
      );
    }
  }
  console.log(
    "✔ Repository and CLI package notices match the production lockfile.",
  );
} else {
  for (const noticePath of noticePaths) {
    writeFileSync(noticePath, expected, "utf8");
  }
  console.log("✔ Updated repository and CLI package third-party notices.");
}

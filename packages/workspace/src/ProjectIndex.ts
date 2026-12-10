import { existsSync } from "node:fs";
import { join } from "node:path";
import { readNodeProject, packageScriptCommand, hasRunnableScript } from "./NodeProject.js";
import { hasPytest } from "./VerificationCandidates.js";
export interface ProjectIndex {
  root: string;
  detectedLanguages: string[];
  frameworks: string[];
  packageManager?:
    | "npm"
    | "pnpm"
    | "yarn"
    | "bun"
    | "pip"
    | "poetry"
    | "cargo"
    | "go"
    | "maven";
  testCommands: string[];
  lintCommands: string[];
  buildCommands: string[];
  entrypoints: string[];
  importantFiles: string[];
  ignoredFiles: string[];
  generatedAt: string;
}

// A partial project index can still describe other ecosystems when a Node manifest cannot be read.
function indexNodeProject(root: string) {
  try {
    return readNodeProject(root, []);
  } catch {
    return undefined;
  }
}

/** Describe a workspace from bounded manifest reads and known file names. */
export function detectProject(root: string): ProjectIndex {
  const languages: string[] = [];
  const frameworks: string[] = [];
  let packageManager: ProjectIndex["packageManager"];
  const testCommands: string[] = [];
  const lintCommands: string[] = [];
  const buildCommands: string[] = [];
  const entrypoints: string[] = [];
  const importantFiles: string[] = [];
  const ignoredFiles: string[] = ["node_modules", ".git", "dist", "build"];

  if (existsSync(join(root, "package.json"))) {
    languages.push("javascript");

    const node = indexNodeProject(root);
    if (node?.dependencies.includes("typescript") || existsSync(join(root, "tsconfig.json")))
      languages.push("typescript");
    if (node) {
      importantFiles.push("package.json");
      packageManager = node.packageManager;
      for (const [dependency, framework] of Object.entries({
        react: "React",
        vue: "Vue",
        next: "Next.js",
        nuxt: "Nuxt.js",
        express: "Express",
        "@nestjs/core": "NestJS",
        vite: "Vite",
      })) {
        if (node.dependencies.includes(dependency)) frameworks.push(framework);
      }
      if (packageManager) {
        if (hasRunnableScript(node, "test"))
          testCommands.push(packageScriptCommand(packageManager, "test"));
        if (hasRunnableScript(node, "lint"))
          lintCommands.push(packageScriptCommand(packageManager, "lint"));
        if (hasRunnableScript(node, "build"))
          buildCommands.push(packageScriptCommand(packageManager, "build"));
      }
    }
  }

  if (
    existsSync(join(root, "requirements.txt"))
    || existsSync(join(root, "pyproject.toml"))
    || existsSync(join(root, "poetry.lock"))
  ) {
    languages.push("python");
    if (existsSync(join(root, "poetry.lock"))) packageManager = "poetry";
    else packageManager = "pip";

    if (existsSync(join(root, "manage.py"))) frameworks.push("Django");
    if (existsSync(join(root, "main.py"))) entrypoints.push("main.py");

    try {
      if (hasPytest(root)) testCommands.push("python -m pytest");
    } catch {
      // An unreadable Python manifest must not hide other ecosystems in the summary.
    }
    for (const manifest of ["pyproject.toml", "requirements.txt", "poetry.lock"]) {
      if (existsSync(join(root, manifest))) importantFiles.push(manifest);
    }
  }

  if (existsSync(join(root, "Cargo.toml"))) {
    languages.push("rust");
    packageManager = "cargo";
    testCommands.push("cargo test");
    buildCommands.push("cargo build");
    importantFiles.push("Cargo.toml");
    if (existsSync(join(root, "src/main.rs")))
      entrypoints.push("src/main.rs");
    if (existsSync(join(root, "src/lib.rs")))
      entrypoints.push("src/lib.rs");
  }

  if (existsSync(join(root, "go.mod"))) {
    languages.push("go");
    packageManager = "go";
    testCommands.push("go test ./...");
    buildCommands.push("go build ./...");
    importantFiles.push("go.mod");
    if (existsSync(join(root, "main.go"))) entrypoints.push("main.go");
  }

  if (existsSync(join(root, "pom.xml"))) {
    languages.push("java");
    packageManager = "maven";
    testCommands.push("mvn test");
    buildCommands.push("mvn package");
    importantFiles.push("pom.xml");
  }

  return {
    root,
    detectedLanguages: Array.from(new Set(languages)),
    frameworks: Array.from(new Set(frameworks)),
    packageManager,
    testCommands,
    lintCommands,
    buildCommands,
    entrypoints,
    importantFiles,
    ignoredFiles,
    generatedAt: new Date().toISOString(),
  };
}

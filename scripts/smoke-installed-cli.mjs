import { testEnvironment } from "./testing/environment.mjs";
import { resolveNpmInvocation } from "./npm-runner.mjs";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const cliEnv = testEnvironment();
const repositoryRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const cliRoot = join(repositoryRoot, "packages", "cli");
// On managed Windows runners, child npm processes may receive a different
// token from the parent and cannot traverse a freshly-created %TEMP% ACL.
// Keep the install sandbox inside CoBun's ignored workspace test root there;
// it remains isolated while inheriting the same access boundary as the CLI.
const temporaryBase = process.platform === "win32"
  ? join(repositoryRoot, "rag-test-temp")
  : tmpdir();
mkdirSync(temporaryBase, { recursive: true });
const temporaryRoot = mkdtempSync(join(temporaryBase, "cobun-installed-cli-"));
const installRoot = join(temporaryRoot, "install");

const ManifestSchema = z.object({
  version: z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/),
});

function run(command, args, cwd = repositoryRoot, env = process.env) {
  const result = spawnSync(command, args, {
    cwd,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    timeout: 180_000,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed (${result.status}): ${
        (result.stderr || result.stdout).trim()
      }`,
    );
  }
  return result.stdout.trim();
}

function runInstalledCoBun(args) {
  const binRoot = join(installRoot, "node_modules", ".bin");
  if (process.platform === "win32") {
    return run(
      process.execPath,
      [
        join(
          installRoot,
          "node_modules",
          "@cobun-oven",
          "cobun",
          "dist",
          "index.js",
        ),
        ...args,
      ],
      temporaryRoot,
      cliEnv,
    );
  }
  return run(join(binRoot, "cobun"), args, temporaryRoot, cliEnv);
}

function runNpm(args) {
  const invocation = resolveNpmInvocation(args);
  return run(invocation.command, invocation.args);
}

try {
  const manifest = ManifestSchema.parse(
    JSON.parse(readFileSync(join(cliRoot, "package.json"), "utf8")),
  );
  runNpm([
    "pack",
    cliRoot,
    "--pack-destination",
    temporaryRoot,
    "--ignore-scripts",
    "--silent",
  ]);
  const archives = readdirSync(temporaryRoot).filter((file) => file.endsWith(".tgz"));
  if (archives.length !== 1) {
    throw new Error(`Expected one CLI archive, found ${archives.length}.`);
  }
  const archivePath = join(temporaryRoot, archives[0]);
  runNpm([
    "install",
    "--prefix",
    installRoot,
    archivePath,
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
  ]);

  const version = runInstalledCoBun(["--version"]);
  if (version !== manifest.version) {
    throw new Error(
      `Installed cobun reports ${JSON.stringify(version)} instead of ${manifest.version}.`,
    );
  }
  const help = runInstalledCoBun(["--help"]);
  for (const command of [
    "clean",
    "uninstall",
    "doctor",
    "exec",
    "update",
    "daemon",
    "acp",
    "sessions",
  ]) {
    if (!help.includes(command)) {
      throw new Error(`Installed CLI help is missing ${command}.`);
    }
  }
  const daemonHelp = runInstalledCoBun(["daemon", "--help"]);
  for (const command of [
    "submit",
    "inspect",
    "events",
    "cancel",
    "resume",
    "remove",
  ]) {
    if (!daemonHelp.includes(command)) {
      throw new Error(`Installed CLI daemon help is missing ${command}.`);
    }
  }
  if (!runInstalledCoBun(["daemon", "status", "--help"]).includes("--url")) {
    throw new Error("Installed CLI daemon status help is missing --url.");
  }
  if (!runInstalledCoBun(["sessions", "--help"]).includes("retention")) {
    throw new Error("Installed CLI sessions help is missing retention.");
  }
  const reviewHelp = runInstalledCoBun(["review", "--help"]);
  for (const command of ["github-check", "github-comment", "github-dispatch"]) {
    if (!reviewHelp.includes(command)) {
      throw new Error(`Installed CLI review help is missing ${command}.`);
    }
  }
  if (existsSync(join(installRoot, "node_modules", "playwright-core"))) {
    throw new Error("The installed CLI unexpectedly includes a browser automation driver.");
  }
  if (process.platform === "darwin") {
    const host = join(
      installRoot,
      "node_modules/@cobun-oven/cobun/dist/CoBun Browser.app/Contents/MacOS/CoBunBrowser",
    );
    const probe = spawnSync(host, ["--version"], { encoding: "utf8", timeout: 5000 });
    if (probe.status !== 0 || probe.stdout?.trim() !== "CoBun Browser 1")
      throw new Error("The installed macOS CoBun Browser is missing or cannot execute.");
  }
  const safariPath = runInstalledCoBun(["webui", "--safari-extension-path"]).trim();
  if (
    realpathSync(safariPath)
      !== realpathSync(join(installRoot, "node_modules/@cobun-oven/cobun/dist/safari-extension"))
    || !existsSync(join(safariPath, "manifest.json"))
  ) {
    throw new Error("Installed CLI did not locate its bundled Safari extension.");
  }
  const doctor = JSON.parse(runInstalledCoBun(["doctor", "--json"]));
  if (doctor.cobun?.version !== manifest.version) {
    throw new Error("Installed CLI doctor output has a stale CoBun version.");
  }
  const acpRegistry = JSON.parse(
    runInstalledCoBun(["acp", "registry", "validate", "--json"]),
  );
  if (acpRegistry.schemaVersion !== 1 || acpRegistry.ok !== true) {
    throw new Error("Installed CLI local ACP registry validation failed.");
  }
  if (
    !runInstalledCoBun(["acp", "registry", "validate", "--help"]).includes(
      "--require-signature",
    )
  ) {
    throw new Error(
      "Installed CLI ACP registry help is missing signature enforcement.",
    );
  }
  if (!runInstalledCoBun(["acp", "--help"]).includes("import")) {
    throw new Error("Installed CLI ACP help is missing history import.");
  }
  const skills = JSON.parse(runInstalledCoBun(["skills", "list", "--json"]));
  if (
    !Array.isArray(skills.skills)
    || !skills.skills.some((skill) => skill.name === "cumcm-draft")
  ) {
    throw new Error("Installed CLI did not discover cumcm-draft.");
  }

  runNpm([
    "uninstall",
    "--prefix",
    installRoot,
    "@cobun-oven/cobun",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
  ]);
  const installedPackage = join(
    installRoot,
    "node_modules",
    "@cobun-oven",
    "cobun",
  );
  const installedExecutable = join(
    installRoot,
    "node_modules",
    ".bin",
    process.platform === "win32" ? "cobun.cmd" : "cobun",
  );
  if (existsSync(installedPackage) || existsSync(installedExecutable)) {
    throw new Error(
      "npm uninstall left the CoBun package or executable behind.",
    );
  }

  const globalPrefix = join(temporaryRoot, "global install");
  runNpm([
    "install",
    "--global",
    "--prefix",
    globalPrefix,
    archivePath,
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
  ]);
  const globalPackage = join(
    globalPrefix,
    process.platform === "win32" ? "" : "lib",
    "node_modules",
    "@cobun-oven",
    "cobun",
  );
  const globalBin = join(globalPrefix, process.platform === "win32" ? "cobun.cmd" : "bin/cobun");
  if (!existsSync(globalBin)) throw new Error("Global CoBun launcher is missing.");
  run(
    process.execPath,
    [join(globalPackage, "dist", "index.js"), "uninstall", "--yes"],
    temporaryRoot,
    {
      ...cliEnv,
      npm_config_prefix: globalPrefix,
    },
  );
  if (existsSync(globalPackage) || existsSync(globalBin))
    throw new Error("Self-uninstall left the global CoBun package or launcher in place.");

  console.log(
    `✔ Installed CLI install/uninstall smoke passed for ${
      basename(archivePath)
    } (${manifest.version}).`,
  );
} finally {
  rmSync(temporaryRoot, {
    recursive: true,
    force: true,
    maxRetries: process.platform === "win32" ? 10 : 3,
    retryDelay: 100,
  });
}

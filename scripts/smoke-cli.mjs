import { testEnvironment } from "./testing/environment.mjs";
import { once } from "node:events";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const cliEnv = testEnvironment();
const repositoryRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const cliRoot = join(repositoryRoot, "packages", "cli");
const cliEntry = join(cliRoot, "dist", "index.js");
const manifest = z
  .object({ version: z.string().regex(/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/) })
  .parse(JSON.parse(readFileSync(join(cliRoot, "package.json"), "utf8")));

const DoctorSmokeSchema = z.object({
  schemaVersion: z.literal(1),
  status: z.enum(["ok", "warning", "error"]),
  cobun: z.object({ version: z.string(), configSchemaVersion: z.number() }),
  runtime: z.object({ nodeSupported: z.boolean() }).passthrough(),
  workspace: z.object({ pathRedacted: z.literal(true) }).passthrough(),
  provider: z.object({ apiKeyLoaded: z.boolean() }).passthrough(),
});

const JsonRpcResponseSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number(), z.null()]),
  result: z.unknown().optional(),
  error: z.unknown().optional(),
});

function fail(message) {
  throw new Error(`CLI smoke test failed: ${message}`);
}

function runCli(args, options = {}) {
  const result = spawnSync(process.execPath, [cliEntry, ...args], {
    env: cliEnv,
    cwd: options.cwd || repositoryRoot,
    input: options.input,
    encoding: "utf8",
    stdio: [options.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    timeout: options.timeout || 20_000,
    windowsHide: true,
  });
  if (result.error) throw result.error;
  const expectedStatus = options.expectedStatus ?? 0;
  if (result.status !== expectedStatus) {
    fail(
      `${JSON.stringify(args)} exited with ${result.status}, expected ${expectedStatus}: ${
        (result.stderr || result.stdout).trim()
      }`,
    );
  }
  return {
    status: result.status,
    stdout: result.stdout.trim(),
    stderr: result.stderr.trim(),
  };
}

function jsonAfterFirstBrace(output) {
  const start = output.indexOf("{");
  if (start < 0) fail("expected JSON output");
  return JSON.parse(output.slice(start));
}

function writeRpc(child, message) {
  const body = JSON.stringify(message);
  child.stdin.write(
    `Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n${body}`,
  );
}

async function smokeLsp() {
  await new Promise((resolveSmoke, rejectSmoke) => {
    const child = spawn(process.execPath, [cliEntry, "lsp"], {
      env: cliEnv,
      cwd: repositoryRoot,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    let buffer = Buffer.alloc(0);
    let expectedBodyBytes;
    let stage = "initialize";
    let stderr = "";
    const timeout = setTimeout(() => {
      child.kill();
      rejectSmoke(new Error("LSP smoke test timed out."));
    }, 10_000);

    const finish = (error) => {
      clearTimeout(timeout);
      if (error) rejectSmoke(error);
      else resolveSmoke();
    };
    child.stderr.on("data", (chunk) => {
      stderr = `${stderr}${chunk.toString("utf8")}`.slice(-4_000);
    });
    child.on("error", finish);
    child.on("exit", (code) => {
      if (stage === "exit" && code === 0) finish();
      else finish(new Error(`LSP exited unexpectedly (${code}): ${stderr}`));
    });
    child.stdout.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (true) {
        if (expectedBodyBytes === undefined) {
          const headerEnd = buffer.indexOf("\r\n\r\n");
          if (headerEnd < 0) return;
          const header = buffer.subarray(0, headerEnd).toString("ascii");
          const match = header.match(/^Content-Length:\s*(\d+)\s*$/im);
          if (!match) return finish(new Error("Invalid LSP response frame."));
          expectedBodyBytes = Number(match[1]);
          buffer = buffer.subarray(headerEnd + 4);
        }
        if (buffer.length < expectedBodyBytes) return;
        const body = buffer.subarray(0, expectedBodyBytes).toString("utf8");
        buffer = buffer.subarray(expectedBodyBytes);
        expectedBodyBytes = undefined;
        const response = JsonRpcResponseSchema.parse(JSON.parse(body));
        if (stage === "initialize") {
          if (response.id !== 1 || response.error) {
            return finish(new Error("LSP initialize failed."));
          }
          stage = "shutdown";
          writeRpc(child, { jsonrpc: "2.0", id: 2, method: "shutdown" });
        } else if (stage === "shutdown") {
          if (response.id !== 2 || response.error) {
            return finish(new Error("LSP shutdown failed."));
          }
          stage = "exit";
          writeRpc(child, { jsonrpc: "2.0", method: "exit" });
          child.stdin.end();
        }
      }
    });
    writeRpc(child, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { processId: null, rootUri: null, capabilities: {} },
    });
  });
}

if (!existsSync(cliEntry)) fail("built CLI entry is missing; run pnpm build");

const version = runCli(["--version"]).stdout;
if (version !== manifest.version) fail(`version mismatch: ${version}`);

const help = runCli(["--help"]).stdout;
for (const command of [
  "doctor",
  "bench",
  "lsp",
  "exec",
  "login",
  "daemon",
  "acp",
  "sessions",
]) {
  if (!help.includes(command)) fail(`help is missing ${command}`);
}
const daemonHelp = runCli(["daemon", "--help"]).stdout;
for (const command of [
  "submit",
  "inspect",
  "events",
  "cancel",
  "resume",
  "remove",
]) {
  if (!daemonHelp.includes(command)) fail(`daemon help is missing ${command}`);
}
if (!runCli(["daemon", "status", "--help"]).stdout.includes("--url")) {
  fail("daemon status help is missing remote URL control");
}
const sessionsHelp = runCli(["sessions", "--help"]).stdout;
if (!sessionsHelp.includes("retention")) {
  fail("sessions help is missing retention");
}
const reviewHelp = runCli(["review", "--help"]).stdout;
for (const command of ["github-check", "github-comment", "github-dispatch"]) {
  if (!reviewHelp.includes(command)) {
    fail(`review help is missing ${command}`);
  }
}

const displayedConfig = jsonAfterFirstBrace(runCli(["config"]).stdout);
if (displayedConfig.schemaVersion !== 1)
  fail("config schema version is missing");
if (
  /sk-[A-Za-z0-9_-]{16,}|Bearer\s+[A-Za-z0-9_-]{16,}/.test(
    JSON.stringify(displayedConfig),
  )
) {
  fail("config output appears to contain a credential");
}

const doctor = DoctorSmokeSchema.parse(
  JSON.parse(runCli(["doctor", "--json"]).stdout),
);
if (
  doctor.cobun.version !== manifest.version
  || !doctor.runtime.nodeSupported
) {
  fail("doctor reported an unsupported runtime or wrong CoBun version");
}

const tempWorkspace = mkdtempSync(join(tmpdir(), "cobun-cli-smoke-"));
try {
  const initResult = JSON.parse(
    runCli(["init", "--json"], { cwd: tempWorkspace }).stdout,
  );
  if (
    initResult.schemaVersion !== 1
    || !initResult.files?.some(
      (file) => file.path === "COBUN.md" && file.status === "created",
    )
  ) {
    fail("cobun init did not report its Agent scaffold");
  }
  const backupPath = join(tempWorkspace, "selected-backup.json");
  const backup = JSON.parse(
    runCli(["backup", "create", "-o", backupPath, "--json"], { cwd: tempWorkspace }).stdout,
  );
  if (backup.outputPath !== backupPath || !existsSync(backupPath))
    fail("backup create ignored its output path");
  const instructionsPath = join(tempWorkspace, "COBUN.md");
  if (!existsSync(instructionsPath)) fail("cobun init did not create COBUN.md");
  const instructions = readFileSync(instructionsPath, "utf8");
  if (!instructions.includes("CoBun Agent Contract")) {
    fail("COBUN.md does not contain the expected Agent contract");
  }
  const acpRegistry = JSON.parse(
    runCli(["acp", "registry", "validate", "--json"], {
      cwd: tempWorkspace,
    }).stdout,
  );
  if (acpRegistry.schemaVersion !== 1 || acpRegistry.ok !== true) {
    fail("empty local ACP registry did not validate cleanly");
  }
  if (
    !runCli(["acp", "registry", "validate", "--help"], {
      cwd: tempWorkspace,
    }).stdout.includes("--require-signature")
  ) {
    fail("ACP registry validation help is missing signature enforcement");
  }
  if (
    !runCli(["acp", "--help"], { cwd: tempWorkspace }).stdout.includes("import")
  ) {
    fail("ACP help is missing explicit history import");
  }
  const retention = JSON.parse(
    runCli(["sessions", "retention", "--max-sessions", "1", "--json"], {
      cwd: tempWorkspace,
    }).stdout,
  );
  if (retention.schemaVersion !== 1 || retention.applied !== false) {
    fail("empty session retention plan was not a dry-run");
  }
  for (const workflow of ["implement.md", "review.md"]) {
    if (!existsSync(join(tempWorkspace, ".cobun", "commands", workflow))) {
      fail(`cobun init did not create the ${workflow} starter workflow`);
    }
  }
  const repeatInit = JSON.parse(
    runCli(["init", "--json"], { cwd: tempWorkspace }).stdout,
  );
  if (
    !repeatInit.files?.every((file) => file.status === "existing")
    || readFileSync(instructionsPath, "utf8") !== instructions
  ) {
    fail("cobun init is not idempotent or changed an existing contract");
  }
  const absentWorkflow = "wf_00000000-0000-4000-8000-000000000001";
  const repl = spawn(process.execPath, [cliEntry], {
    env: cliEnv,
    cwd: tempWorkspace,
    stdio: ["pipe", "pipe", "inherit"],
    timeout: 15_000,
    killSignal: "SIGKILL",
    windowsHide: true,
  });
  let transcript = "";
  repl.stdout.setEncoding("utf8").on("data", chunk => {
    transcript += chunk;
  });
  const closed = once(repl, "close");
  // Keep the upstream open: /exit must terminate independently of the writer's lifetime.
  repl.stdin.write(`/workflow status ${absentWorkflow}\n/exit\n`);
  if ((await closed)[0] !== 0 || !transcript.includes("Exiting CoBun Interactive Shell"))
    fail("non-TTY interactive fallback did not exit cleanly");
  if (!transcript.includes(`Workflow run ${absentWorkflow} was not found`))
    fail("non-TTY interactive fallback did not process the piped command");
  const failedExec = runCli(
    [
      "exec",
      "-",
      "--max-turns",
      "1",
      "--provider",
      "cobun-missing-provider",
      "--jsonl",
    ],
    { cwd: tempWorkspace, input: "provider failure smoke\n", expectedStatus: 4 },
  );
  const terminalEvent = failedExec.stdout
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .find((event) => event.type === "agent_completed");
  if (
    terminalEvent?.payload?.success !== false
    || terminalEvent?.payload?.result?.error?.code !== "provider_error"
  ) {
    fail("cobun exec did not emit a structured provider failure outcome");
  }
  const cleanup = JSON.parse(
    runCli(["clean", "--project", "--yes", "--json"], { cwd: tempWorkspace }).stdout,
  );
  if (
    cleanup.applied !== true || existsSync(join(tempWorkspace, ".cobun"))
    || !existsSync(instructionsPath)
  ) {
    fail("cobun clean --project --yes did not apply the requested project-only cleanup");
  }
  const cleanupAgain = JSON.parse(
    runCli(["clean", "--project", "--yes", "--json"], { cwd: tempWorkspace }).stdout,
  );
  if (cleanupAgain.applied !== false || cleanupAgain.removed.length !== 0) {
    fail("repeated project cleanup did not return a JSON no-op");
  }
} finally {
  rmSync(tempWorkspace, { recursive: true, force: true });
}

await smokeLsp();

console.log(
  `✔ CLI smoke passed: version, help, redacted config, doctor JSON, init, text REPL, exec exit codes/JSONL, project-only cleanup, and LSP lifecycle (${manifest.version}).`,
);

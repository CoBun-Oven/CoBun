import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  mockTools as vi,
} from "../../../../scripts/testing/support.mjs";
import fs from "fs";
import path from "path";
import { tmpdir } from "os";
import { VerificationContractManager } from "./VerificationContractManager.js";
import { CheckpointManager } from "@cobun-oven/sandbox";
import { execSync } from "child_process";

describe("VerificationContractManager Tests", () => {
  let cwd: string;
  let cpManager: CheckpointManager;

  beforeEach(() => {
    cwd = fs.mkdtempSync(path.join(tmpdir(), "cobun-verify-test-"));
    fs.mkdirSync(path.join(cwd, ".cobun"), { recursive: true });

    cpManager = new CheckpointManager(cwd, "test-session");
  });

  afterEach(() => {
    if (fs.existsSync(cwd)) {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("combines pinned file rules with integration tests without changing the source contract", async () => {
    fs.writeFileSync(
      path.join(cwd, ".cobun", "verification.json"),
      JSON.stringify({
        requiredFiles: ["result.json"],
        allowedModifiedFiles: ["result.json"],
        maxRepairAttempts: 1,
      }),
    );
    const manager = new VerificationContractManager(cwd, "test-session", cpManager, true);
    manager.initialize();
    const check = (files: string[]) => manager.forIntegration(cwd, files, ["npm test"]);
    const candidate = check(["result.json"]);
    expect(candidate.hasVerificationSuite()).toBe(true);
    expect(candidate.getMaxRepairAttempts()).toBe(1);
    expect(manager.hasVerificationSuite()).toBe(false);
    const execute = vi.fn(async () => ({ stdout: "", stderr: "" }));
    expect((await candidate.runVerification(execute)).success).toBe(false);
    fs.writeFileSync(path.join(cwd, "result.json"), "{}");
    expect((await check(["unexpected.txt"]).runVerification(execute)).success).toBe(false);
    expect((await candidate.runVerification(execute)).success).toBe(true);
    expect(execute).toHaveBeenCalledWith({ command: "npm test" });
  });

  it("should return true/success if no contract exists", async () => {
    const manager = new VerificationContractManager(
      cwd,
      "test-session",
      cpManager,
      true,
    );
    manager.initialize();
    expect(manager.hasContract()).toBe(false);

    const res = await manager.runVerification();
    expect(res.success).toBe(true);
  });

  it("should run verification suite commands and report failure if exit code is non-zero", async () => {
    // Write contract with failing command
    fs.writeFileSync(
      path.join(cwd, ".cobun", "verification.json"),
      JSON.stringify({
        suites: {
          testCommand: 'node -e "process.exit(1)"',
        },
      }),
      "utf8",
    );

    const manager = new VerificationContractManager(
      cwd,
      "test-session",
      cpManager,
      true,
    );
    manager.initialize();
    expect(manager.hasContract()).toBe(true);

    const execute = vi.fn(async () => {
      throw new Error("Command exited with status 1");
    });
    const res = await manager.runVerification(execute);
    expect(res.success).toBe(false);
    expect(res.error).toContain("testCommand");
    expect(execute).toHaveBeenCalledWith({
      command: 'node -e "process.exit(1)"',
    });
  });

  it("fails closed without a policy executor and after cancellation", async () => {
    fs.writeFileSync(
      path.join(cwd, ".cobun", "verification.json"),
      JSON.stringify({ suites: { check: "npm test" } }),
    );
    const manager = new VerificationContractManager(
      cwd,
      "test-session",
      cpManager,
      true,
    );
    manager.initialize();
    expect((await manager.runVerification()).error).toContain(
      "policy-controlled",
    );
    const controller = new AbortController();
    const execute = vi.fn(async () => {
      controller.abort();
      return { stdout: "", stderr: "" };
    });
    expect(
      (await manager.runVerification(execute, controller.signal)).success,
    ).toBe(false);
  });

  it("exposes a bounded contract-specific repair budget", () => {
    fs.writeFileSync(
      path.join(cwd, ".cobun", "verification.json"),
      JSON.stringify({ maxRepairAttempts: 5 }),
      "utf8",
    );
    const manager = new VerificationContractManager(
      cwd,
      "test-session",
      cpManager,
      true,
    );
    manager.initialize();

    expect(manager.getMaxRepairAttempts()).toBe(5);
  });

  it("fails verification when the contract is oversized", async () => {
    fs.writeFileSync(
      path.join(cwd, ".cobun", "verification.json"),
      "x".repeat(1_048_577),
      "utf8",
    );
    const manager = new VerificationContractManager(
      cwd,
      "test-session",
      cpManager,
      true,
    );

    manager.initialize();

    expect(manager.hasContract()).toBe(true);
    const outcome = await manager.runVerification();
    expect(outcome.success).toBe(false);
    expect(outcome.error).toContain("could not be loaded");
  });

  it("discards the previous contract when a replacement is invalid or removed", async () => {
    const contractPath = path.join(cwd, ".cobun", "verification.json");
    fs.writeFileSync(contractPath, JSON.stringify({ suites: { check: "npm test" } }));
    const manager = new VerificationContractManager(cwd, "test-session", cpManager, true);
    const execute = vi.fn(async () => ({ stdout: "", stderr: "" }));
    manager.initialize();
    expect(manager.hasContract()).toBe(true);

    fs.writeFileSync(contractPath, "{");
    manager.initialize();
    expect((await manager.runVerification(execute)).success).toBe(false);
    expect(execute).not.toHaveBeenCalled();

    fs.unlinkSync(contractPath);
    manager.initialize();
    expect(manager.hasContract()).toBe(false);
    expect((await manager.runVerification(execute)).success).toBe(true);
    expect(execute).not.toHaveBeenCalled();
  });

  it("should verify required files presence", async () => {
    fs.writeFileSync(
      path.join(cwd, ".cobun", "verification.json"),
      JSON.stringify({
        requiredFiles: ["dist/bundle.js"],
      }),
      "utf8",
    );

    const manager = new VerificationContractManager(
      cwd,
      "test-session",
      cpManager,
      true,
    );
    manager.initialize();

    // First run (file missing -> fails)
    const res1 = await manager.runVerification();
    expect(res1.success).toBe(false);
    expect(res1.error).toContain("dist/bundle.js");

    const artifact = path.join(cwd, "dist", "bundle.js");
    fs.mkdirSync(artifact, { recursive: true });
    expect((await manager.runVerification()).success).toBe(false);
    fs.rmdirSync(artifact);
    fs.writeFileSync(path.join(cwd, "dist", "bundle.js"), "content", "utf8");

    // Second run (file exists -> succeeds)
    const res2 = await manager.runVerification();
    expect(res2.success).toBe(true);
  });

  it("should enforce bounds on modified files using git status", async () => {
    fs.writeFileSync(
      path.join(cwd, ".cobun", "verification.json"),
      JSON.stringify({
        allowedModifiedFiles: ["src/**/*.ts"],
      }),
      "utf8",
    );

    const manager = new VerificationContractManager(
      cwd,
      "test-session",
      cpManager,
      true,
    );
    manager.initialize();

    // Initialize dummy git repo
    try {
      execSync("git init", { cwd, stdio: "ignore" });
      execSync("git config user.name test", { cwd, stdio: "ignore" });
      execSync("git config user.email test@example.com", {
        cwd,
        stdio: "ignore",
      });
    } catch {
      // If git is not installed, skip git-specific assertion
      return;
    }

    // Create allowed file
    fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "src", "index.ts"), "code", "utf8");

    // Create disallowed file
    fs.writeFileSync(path.join(cwd, "disallowed.txt"), "oops", "utf8");

    const res = await manager.runVerification();
    expect(res.success).toBe(false);
    expect(res.error).toContain("disallowed.txt");
  });

  it("accepts allowed modified filenames containing spaces", async () => {
    fs.writeFileSync(
      path.join(cwd, ".cobun", "verification.json"),
      JSON.stringify({ allowedModifiedFiles: ["src/**/*.ts"] }),
      "utf8",
    );
    try {
      execSync("git init", { cwd, stdio: "ignore" });
    } catch {
      return;
    }
    fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "src", "file with spaces.ts"), "code");

    const manager = new VerificationContractManager(
      cwd,
      "test-session",
      cpManager,
      true,
    );
    manager.initialize();

    await expect(manager.runVerification()).resolves.toEqual({
      success: true,
    });
  });

  it("matches changed paths with a trailing globstar and a single-character wildcard", async () => {
    execSync("git init", { cwd, stdio: "ignore" });
    const config = path.join(cwd, ".cobun", "verification.json");
    fs.writeFileSync(config, JSON.stringify({ allowedModifiedFiles: ["src/**", "doc?.md"] }));
    fs.mkdirSync(path.join(cwd, "src", "deep"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "src", "deep", "index.ts"), "ok");
    fs.writeFileSync(path.join(cwd, "doc1.md"), "ok");
    const manager = new VerificationContractManager(cwd, "test-session", cpManager, true);
    manager.initialize();
    expect(await manager.runVerification()).toEqual({ success: true });
    fs.writeFileSync(path.join(cwd, "doc12.md"), "outside");
    expect((await manager.runVerification()).error).toContain("doc12.md");
  });

  it("preserves the initial modified-file scope after a restart", async () => {
    execSync("git init", { cwd, stdio: "ignore" });
    const project = path.join(cwd, "nested-project");
    const git = (command: string) => execSync(command, { cwd: project, stdio: "ignore" });
    const config = path.join(project, ".cobun", "verification.json");
    const notes = path.join(project, "notes.txt");
    fs.mkdirSync(path.dirname(config), { recursive: true });
    fs.writeFileSync(config, JSON.stringify({ allowedModifiedFiles: ["src/**/*.ts"] }));
    fs.writeFileSync(notes, "original");
    git("git add notes.txt");
    git("git -c user.name=Test -c user.email=test@example.com commit -m initial");
    fs.writeFileSync(notes, "user edits before the task");
    git("git add notes.txt");
    const createManager = () =>
      new VerificationContractManager(project, "sess_verify-scope-123", cpManager, true);
    const manager = createManager();
    manager.initialize();
    await manager.captureRunBaseline(undefined, "current-instruction");
    // A successfully captured identical baseline has no new edits, even with staged user files.
    expect((await manager.runVerification()).success).toBe(true);
    fs.mkdirSync(path.join(project, "src"));
    fs.writeFileSync(path.join(project, "src", "main.ts"), "export {}");
    expect((await manager.runVerification()).success).toBe(true);

    const resumed = createManager();
    resumed.initialize();
    await resumed.captureRunBaseline(undefined, "current-instruction", true);
    expect((await resumed.runVerification()).success).toBe(true);
    fs.appendFileSync(notes, "\ntask edits outside its scope");
    expect((await resumed.runVerification()).error).toContain("notes.txt");
    git("git restore notes.txt");
    git("git mv notes.txt src/notes.ts");
    expect((await resumed.runVerification()).error).toContain("notes.txt");
  });

  it("redacts credentials from failed suite output", async () => {
    const credential = "sk-abcdefghijklmnopqrstuvwxyz1234567890";
    fs.writeFileSync(
      path.join(cwd, ".cobun", "verification.json"),
      JSON.stringify({
        suites: {
          secret: `node -e "console.error('${credential}'); process.exit(1)"`,
        },
      }),
      "utf8",
    );
    const manager = new VerificationContractManager(
      cwd,
      "test-session",
      cpManager,
      true,
    );
    manager.initialize();

    const result = await manager.runVerification(async () => {
      throw new Error(credential);
    });
    expect(result.success).toBe(false);
    expect(result.error).not.toContain(credential);
    expect(result.error).toContain("REDACTED");
  });

  it("ignores repository verification commands unless project executables are trusted", () => {
    fs.writeFileSync(
      path.join(cwd, ".cobun", "verification.json"),
      JSON.stringify({ suites: { unsafe: 'node -e "process.exit(1)"' } }),
      "utf8",
    );

    const manager = new VerificationContractManager(
      cwd,
      "test-session",
      cpManager,
      false,
    );
    manager.initialize();

    expect(manager.hasContract()).toBe(false);
  });

  it("rejects required files outside the workspace", async () => {
    fs.writeFileSync(
      path.join(cwd, ".cobun", "verification.json"),
      JSON.stringify({ requiredFiles: ["../outside.txt"] }),
      "utf8",
    );
    const manager = new VerificationContractManager(
      cwd,
      "test-session",
      cpManager,
      true,
    );
    manager.initialize();

    const result = await manager.runVerification();
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/outside workspace boundary/i);
  });
});

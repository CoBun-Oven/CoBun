import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import {
  classifyVerificationCommand,
  detectTrustedTerminalSuccess,
  RunTestsTool,
} from "./runTests.js";
import { PROCESS_OUTPUT_MAX_BYTES } from "./processLimits.js";

describe("RunTestsTool", () => {
  it("classifies conventional standalone verification commands", () => {
    expect(classifyVerificationCommand("pnpm test")).toBe("test");
    expect(classifyVerificationCommand("npm run build")).toBe("build");
    expect(classifyVerificationCommand("pnpm test:cli")).toBe("test");
    expect(classifyVerificationCommand("pnpm exec vitest run src")).toBe(
      "test",
    );
    expect(classifyVerificationCommand("python -m pytest -q")).toBe("test");
    expect(classifyVerificationCommand("npx tsc --noEmit")).toBe("typecheck");
    expect(
      classifyVerificationCommand('"C:\\nodejs\\node.exe" --check app.js'),
    ).toBe("syntax");
    expect(
      classifyVerificationCommand("python -m py_compile code/reporting.py"),
    ).toBe("syntax");
    expect(
      classifyVerificationCommand(
        "python code/finalize.py --strict-layout --render-pages",
      ),
    ).toBe("build");
    expect(
      classifyVerificationCommand(
        "python .cumcm/finalize.py --strict-layout --render-pages",
      ),
    ).toBe("build");
  });

  it("requires a passing Node test and rejects shell or runner shortcuts", async () => {
    expect(classifyVerificationCommand("node --test")).toBe("test");
    expect(classifyVerificationCommand("node --test src/a.test.ts test/b.mjs")).toBe("test");
    for (const tail of ["--help", "--version", "script.js", "../x.test.js", "test.js | cat"]) {
      expect(classifyVerificationCommand("node --test " + tail)).toBeUndefined();
    }
    const cwd = mkdtempSync(join(tmpdir(), "cobun-test-command-"));
    const check = (command: string) =>
      new RunTestsTool().execute({ command }, { cwd, sessionId: "node-tests" });
    // A nested Node test runner otherwise exits without discovering any files.
    const parent = process.env.NODE_TEST_CONTEXT;
    try {
      delete process.env.NODE_TEST_CONTEXT;
      expect((await check("node --test")).metadata?.verificationEvidence).toBe(false);
      const file = join(cwd, "schema.test.mjs");
      writeFileSync(file, 'import test from "node:test"; test.skip("skipped", () => {});');
      expect((await check("node --test schema.test.mjs")).metadata?.verificationEvidence).toBe(
        false,
      );
      writeFileSync(file, 'import test from "node:test"; test("ok", () => {});');
      expect((await check("node --test schema.test.mjs")).metadata?.verificationEvidence).toBe(
        true,
      );
    } finally {
      if (parent !== undefined) process.env.NODE_TEST_CONTEXT = parent;
      rmSync(cwd, { recursive: true, force: true });
    }
  });
  it("does not treat arbitrary or compound shell commands as verification", () => {
    expect(classifyVerificationCommand("echo ok")).toBeUndefined();
    expect(
      classifyVerificationCommand('node -e "process.exit(0)"'),
    ).toBeUndefined();
    expect(classifyVerificationCommand("true || pnpm test")).toBeUndefined();
    expect(classifyVerificationCommand("pnpm test && echo ok")).toBeUndefined();
    expect(classifyVerificationCommand("pnpm test\nexit 0")).toBeUndefined();
    expect(classifyVerificationCommand("pnpm test & exit 0")).toBeUndefined();
    expect(
      classifyVerificationCommand("vitest run --passWithNoTests"),
    ).toBeUndefined();
  });

  it("trusts the terminal marker only from the project-local CUMCM finalizer", () => {
    const marker = "[COBUN_TERMINAL_SUCCESS] delivery complete";
    expect(
      detectTrustedTerminalSuccess(
        "python .cumcm/finalize.py --strict-layout",
        process.cwd(),
        marker,
        0,
      ),
    ).toBe("cumcm-finalizer");
    expect(
      detectTrustedTerminalSuccess(
        "python code/finalize.py --strict-layout",
        process.cwd(),
        marker,
        0,
      ),
    ).toBe("cumcm-finalizer");
    expect(
      detectTrustedTerminalSuccess(
        "python ../outside/code/finalize.py",
        process.cwd(),
        marker,
        0,
      ),
    ).toBeUndefined();
    expect(
      detectTrustedTerminalSuccess(
        "echo [COBUN_TERMINAL_SUCCESS]",
        process.cwd(),
        marker,
        0,
      ),
    ).toBeUndefined();
    expect(
      detectTrustedTerminalSuccess(
        "python code/finalize.py; echo unexpected",
        process.cwd(),
        marker,
        0,
      ),
    ).toBeUndefined();
    expect(
      detectTrustedTerminalSuccess(
        "python code/finalize.py",
        process.cwd(),
        marker,
        1,
      ),
    ).toBeUndefined();
  });
  it("fails safely when test output exceeds the process capture limit", async () => {
    const result = await new RunTestsTool().execute(
      {
        command: `node -e "process.stdout.write('x'.repeat(${PROCESS_OUTPUT_MAX_BYTES + 1024}))"`,
      },
      { cwd: process.cwd(), sessionId: "test-session" },
    );

    expect(result.ok).toBe(false);
    expect(result.error).toContain("capture limit");
    expect(result.data?.stdout.length).toBeLessThan(25_000);
    expect(result.metadata).toMatchObject({
      truncated: true,
      outputLimitExceeded: true,
    });
  });

  it("does not report an aborted test command as successful", async () => {
    const controller = new AbortController();
    const pending = new RunTestsTool().execute(
      { command: `node -e "setTimeout(() => {}, 10000)"` },
      {
        cwd: process.cwd(),
        sessionId: "test-session",
        abortSignal: controller.signal,
      },
    );

    setTimeout(() => controller.abort(), 50);
    await expect(pending).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining("interrupted"),
    });
  });
});

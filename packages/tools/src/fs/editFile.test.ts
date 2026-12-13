import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
} from "../../../../scripts/testing/support.mjs";
import { writeFileSync, readFileSync, rmSync, mkdirSync, mkdtempSync } from "fs";
import { createHash } from "node:crypto";
import { join } from "path";
import { tmpdir } from "os";
import { EditFileTool } from "./editFile.js";
import { applyPermissionModePreset, ConfigSchema } from "@cobun-oven/config";

async function isPythonAvailable(): Promise<boolean> {
  try {
    const { execFileSync } = await import("child_process");
    execFileSync("python", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

describe("EditFileTool Fuzzy Hunk Merging Cascade", () => {
  let tempDir: string;
  let filePath: string;
  const tool = new EditFileTool();

  beforeEach(() => {
    tempDir = join(tmpdir(), `cobun-edit-file-test-${Date.now()}`);
    mkdirSync(tempDir, { recursive: true });
    filePath = join(tempDir, "sample.txt");
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("should fallback to whitespace-insensitive matching and succeed", async () => {
    writeFileSync(filePath, "line1\n  line2  \nline3\n", "utf8");

    const result = await tool.execute(
      {
        path: "sample.txt",
        oldText: "line1\nline2\nline3",
        newText: "line1\nlineX\nline3",
      },
      { cwd: tempDir, sessionId: "test" },
    );

    expect(result.ok).toBe(true);
    const content = readFileSync(filePath, "utf8");
    // It should replace while preserving surrounding spacing or simple formatting
    expect(content).toContain("lineX");
  });

  it("reports the actual CRLF bytes written after matching normalized text", async () => {
    const before = "first\r\nsecond\r\n", after = "first\r\nchanged\r\n";
    writeFileSync(filePath, before);
    const result = await tool.execute(
      { path: filePath, oldText: "second", newText: "changed" },
      { cwd: tempDir, sessionId: "receipt" },
    );
    expect(result).toMatchObject({
      ok: true,
      metadata: {
        fileWrite: {
          beforeHash: createHash("sha256").update(before).digest("hex"),
          afterHash: createHash("sha256").update(after).digest("hex"),
        },
      },
    });
    expect(readFileSync(filePath, "utf8")).toBe(after);
  });

  it("edits a host file only with unrestricted Full Access", async () => {
    const hostDirectory = mkdtempSync(join(tmpdir(), "cobun-host-edit-"));
    const hostFile = join(hostDirectory, "outside.txt");
    writeFileSync(hostFile, "before", "utf8");
    try {
      await expect(
        tool.execute(
          { path: hostFile, oldText: "before", newText: "blocked" },
          { cwd: tempDir, sessionId: "normal" },
        ),
      ).resolves.toMatchObject({ ok: false });

      const config = ConfigSchema.parse({});
      applyPermissionModePreset(config, "auto");
      await expect(
        tool.execute(
          { path: hostFile, oldText: "before", newText: "after" },
          { cwd: tempDir, sessionId: "full", config },
        ),
      ).resolves.toMatchObject({ ok: true });
      expect(readFileSync(hostFile, "utf8")).toBe("after");
    } finally {
      rmSync(hostDirectory, { recursive: true, force: true });
    }
  });

  it("should adjust indentation dynamically based on the file content", async () => {
    // Indented with 4 spaces in file
    writeFileSync(filePath, "class Test {\n    constructor() {}\n}", "utf8");

    const result = await tool.execute(
      {
        path: "sample.txt",
        // old/new text is formatted with 2 spaces
        oldText: "class Test {\n  constructor() {}\n}",
        newText: "class Test {\n  constructor() {}\n  init() {}\n}",
      },
      { cwd: tempDir, sessionId: "test" },
    );

    expect(result.ok).toBe(true);
    const content = readFileSync(filePath, "utf8");
    // The newly inserted line should have 4 spaces indentation, matching the file!
    expect(content).toBe(
      "class Test {\n    constructor() {}\n    init() {}\n}",
    );
  });

  it("replaces every whitespace-insensitive match when replaceAll is enabled", async () => {
    writeFileSync(
      filePath,
      "start\n  alpha = 1  \nend\nstart\n    alpha = 1\nend\n",
      "utf8",
    );

    const result = await tool.execute(
      {
        path: "sample.txt",
        oldText: "start\nalpha = 1\nend",
        newText: "start\nalpha = 2\nend",
        replaceAll: true,
      },
      { cwd: tempDir, sessionId: "test" },
    );

    expect(result.ok).toBe(true);
    const content = readFileSync(filePath, "utf8");
    expect(content.match(/alpha = 2/g)).toHaveLength(2);
    expect(content).not.toContain("alpha = 1");
  });

  it("should match using Levenshtein distance when similarity is above 80%", async () => {
    writeFileSync(
      filePath,
      'import { a } from "module";\n// some comments\nconst x = 10;\nexport default x;',
      "utf8",
    );

    const result = await tool.execute(
      {
        path: "sample.txt",
        // Has slightly different comment and missing export line
        oldText: 'import { a } from "module";\n// different comment\nconst x = 10;',
        newText: 'import { a } from "module";\n// different comment\nconst x = 20;',
      },
      { cwd: tempDir, sessionId: "test" },
    );

    expect(result.ok).toBe(true);
    const content = readFileSync(filePath, "utf8");
    expect(content).toContain("const x = 20;");
  });

  it("should fail if Levenshtein similarity is below 80%", async () => {
    writeFileSync(filePath, "const x = 10;\nconst y = 20;", "utf8");

    const result = await tool.execute(
      {
        path: "sample.txt",
        oldText: "const z = 99;\nconst w = 88;",
        newText: "const z = 100;",
      },
      { cwd: tempDir, sessionId: "test" },
    );

    expect(result.ok).toBe(false);
    expect(result.error).toContain("Could not find target content");
  });

  it("should block edits that introduce JSON syntax errors", async () => {
    const jsonPath = join(tempDir, "sample.json");
    writeFileSync(jsonPath, '{\n  "key": "value"\n}', "utf8");

    const result = await tool.execute(
      {
        path: "sample.json",
        oldText: '"key": "value"',
        newText: '"key": "value",', // trailing comma makes it invalid JSON
      },
      { cwd: tempDir, sessionId: "test" },
    );

    expect(result.ok).toBe(false);
    expect(result.error).toContain(
      "Applying this edit would introduce the following syntax error",
    );
    expect(result.error).toContain("JSON Syntax Error");
  });

  it("should block edits that introduce JS syntax errors", async () => {
    const jsPath = join(tempDir, "sample.js");
    writeFileSync(jsPath, "const a = 10;\nconsole.log(a);", "utf8");

    const result = await tool.execute(
      {
        path: "sample.js",
        oldText: "const a = 10;",
        newText: "const a = {;", // unclosed brace
      },
      { cwd: tempDir, sessionId: "test" },
    );

    expect(result.ok).toBe(false);
    expect(result.error).toContain(
      "Applying this edit would introduce the following syntax error",
    );
    expect(result.error).toContain("JavaScript Syntax Error");
  });

  it("should accept valid ESM exports in .mjs files", async () => {
    const modulePath = join(tempDir, "sample.mjs");
    writeFileSync(modulePath, "export const answer = 41;\n", "utf8");

    const result = await tool.execute(
      {
        path: "sample.mjs",
        oldText: "export const answer = 41;",
        newText: "export const answer = 42;",
      },
      { cwd: tempDir, sessionId: "test" },
    );

    expect(result.ok).toBe(true);
    expect(readFileSync(modulePath, "utf8")).toContain(
      "export const answer = 42;",
    );
  });

  it("should block edits that introduce TS syntax errors", async () => {
    const tsPath = join(tempDir, "sample.ts");
    writeFileSync(tsPath, "const x: number = 10;\nconsole.log(x);", "utf8");

    const result = await tool.execute(
      {
        path: "sample.ts",
        oldText: "const x: number = 10;",
        newText: "const x: number = ;", // incomplete assignment
      },
      { cwd: tempDir, sessionId: "test" },
    );

    expect(result.ok).toBe(false);
    expect(result.error).toContain(
      "Applying this edit would introduce the following syntax error",
    );
    expect(result.error).toContain("TypeScript Syntax Error");
  }, 15_000);

  it("reports the replaced block and location for fuzzy matches", async () => {
    const filePath = join(tempDir, "fuzzy.txt");
    writeFileSync(
      filePath,
      "alpha line one\nbeta line two here\ngamma line three\n",
      "utf8",
    );

    const result = await tool.execute(
      {
        path: "fuzzy.txt",
        // Close to line 2 but not an exact or whitespace-insensitive match.
        oldText: "beta line too here",
        newText: "beta line 2 rewritten",
      },
      { cwd: tempDir, sessionId: "test" },
    );

    expect(result.ok).toBe(true);
    expect(result.display).toContain("Fuzzy-matched replacement");
    expect(result.display).toContain("lines 2-2");
    expect(result.display).toContain("> beta line two here");
    expect(result.display).toContain("Verify this targeted");
    expect(readFileSync(filePath, "utf8")).toContain("beta line 2 rewritten");
  });

  it("refuses ambiguous fuzzy matches instead of guessing", async () => {
    const filePath = join(tempDir, "ambiguous.txt");
    writeFileSync(
      filePath,
      [
        "function process(itemx) {",
        "  return itemx;",
        "}",
        "",
        "function process(itemy) {",
        "  return itemy;",
        "}",
        "",
      ].join("\n"),
      "utf8",
    );

    const result = await tool.execute(
      {
        path: "ambiguous.txt",
        oldText: "function process(itemz) {",
        newText: "function process(item) {",
      },
      { cwd: tempDir, sessionId: "test" },
    );

    expect(result.ok).toBe(false);
    expect(result.error).toContain("ambiguous");
    expect(readFileSync(filePath, "utf8")).toContain("itemx");
  });

  it("never replaces a similar price, different function body, or ambiguous method", async () => {
    for (const [path, oldText, source, newText] of [
      [
        "rates.json",
        '{"sku":"SKU-0736","unitCents":1800}',
        '{"sku":"SKU-0735","unitCents":1800}',
        '{"sku":"SKU-0736","unitCents":1575}',
      ],
      [
        "calc.ts",
        "function price(){return 9;}",
        "function price() { return 1800; }",
        "function price() { return 1575; }",
      ],
      [
        "two.ts",
        "price(){ return 1; }",
        "class A { price() { return 1; } }\nclass B { price() { return 1; } }",
        "price(){return 2;}",
      ],
      [
        "calc.py",
        "def price(): return 9",
        "def price():\n    return 1800",
        "def price(): return 1575",
      ],
      [
        "two.py",
        "def price(self): return 1",
        "class A:\n    def price(self):\n        return 1\nclass B:\n    def price(self):\n        return 1",
        "def price(self): return 2",
      ],
    ]) {
      const file = join(tempDir, path);
      writeFileSync(file, source);
      expect(
        (await tool.execute({ path, oldText, newText }, { cwd: tempDir, sessionId: "test" })).ok,
      ).toBe(false);
      expect(readFileSync(file, "utf8")).toBe(source);
    }
  });

  it("uses the formatted Python declaration without consuming the following statement", async () => {
    if (!await isPythonAvailable()) return;
    const path = "calc.py";
    const file = join(tempDir, path);
    writeFileSync(file, "def total(n):\n    return n * 2\nother = 9\n");
    const result = await tool.execute(
      { path, oldText: "def total(n): return n*2", newText: "def total(n): return n*3" },
      { cwd: tempDir, sessionId: "test" },
    );
    expect(result.ok).toBe(true);
    expect(readFileSync(file, "utf8")).toBe("def total(n): return n*3\nother = 9\n");
  });

  it("preserves CRLF and Unicode across Python declaration replacement", async () => {
    if (!await isPythonAvailable()) return;
    const path = "total.py";
    const file = join(tempDir, path);
    writeFileSync(file, "# 合计\r\ndef total(n):\r\n    return n * 2\r\nother = 9");
    const result = await tool.execute(
      { path, oldText: "def total(n): return n*2", newText: "def total(n):\n    return n*3" },
      { cwd: tempDir, sessionId: "test" },
    );
    expect(result.ok).toBe(true);
    expect(readFileSync(file, "utf8")).toBe(
      "# 合计\r\ndef total(n):\r\n    return n*3\r\nother = 9",
    );
  });

  it("bounds failed fuzzy searches on very long similar lines", async () => {
    const source = "x".repeat(40000);
    writeFileSync(filePath, source);
    const result = await tool.execute(
      { path: "sample.txt", oldText: source + "?", newText: "lost" },
      { cwd: tempDir, sessionId: "test" },
    );
    expect(result.ok).toBe(false);
    expect(readFileSync(filePath, "utf8")).toBe(source);
  });

  it("should fallback to AST-based symbol matching and succeed when text spacing/newlines do not match exactly", async () => {
    const tsPath = join(tempDir, "sample.ts");
    writeFileSync(
      tsPath,
      `class Calc {
  add(a: number, b: number): number {
    // some comment
    return a + b;
  }
}`,
      "utf8",
    );

    const result = await tool.execute(
      {
        path: "sample.ts",
        oldText: `add(  a: number,
  b: number
): number {
  return a + b;
}`,
        newText: `add(a: number, b: number): number {
  return a + b + 1;
}`,
      },
      { cwd: tempDir, sessionId: "test" },
    );

    expect(result.ok).toBe(true);
    const content = readFileSync(tsPath, "utf8");
    expect(content).toContain("return a + b + 1;");
  });

  it("should block edits that introduce Python syntax errors", async () => {
    const pyPath = join(tempDir, "sample.py");
    writeFileSync(pyPath, 'def greet():\n    print("hello")', "utf8");

    const result = await tool.execute(
      {
        path: "sample.py",
        oldText: 'print("hello")',
        newText: 'print("hello"', // missing closing paren
      },
      { cwd: tempDir, sessionId: "test" },
    );

    if (await isPythonAvailable()) {
      expect(result.ok).toBe(false);
      expect(result.error).toContain("Python Syntax Error");
    } else {
      expect(result.ok).toBe(true);
    }
  });

  it("should fall back when the Python runtime cannot be started", async () => {
    const pyPath = join(tempDir, "unavailable.py");
    writeFileSync(pyPath, 'def greet():\n    print("hello")', "utf8");
    const originalPath = process.env.PATH;
    process.env.PATH = "";

    try {
      const result = await tool.execute(
        {
          path: "unavailable.py",
          oldText: 'print("hello")',
          newText: 'print("hello"',
        },
        { cwd: tempDir, sessionId: "test" },
      );

      expect(result.ok).toBe(true);
      expect(readFileSync(pyPath, "utf8")).toContain('print("hello"');
    } finally {
      if (originalPath === undefined) delete process.env.PATH;
      else process.env.PATH = originalPath;
    }
  });

  it("should fallback to Python AST-based symbol matching and succeed when formatting varies", async () => {
    const pyPath = join(tempDir, "sample.py");
    writeFileSync(
      pyPath,
      `class Calculator:
    def add(self, a, b):
        # original comment
        return a + b`,
      "utf8",
    );

    const result = await tool.execute(
      {
        path: "sample.py",
        oldText: `def add(  self,
        a,
        b
    ):
        return a + b`,
        newText: `def add(self, a, b):
        return a + b + 100`,
      },
      { cwd: tempDir, sessionId: "test" },
    );

    if (await isPythonAvailable()) {
      expect(result.ok).toBe(true);
      const content = readFileSync(pyPath, "utf8");
      expect(content).toContain("return a + b + 100");
    }
  });
});

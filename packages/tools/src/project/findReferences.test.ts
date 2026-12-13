import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
} from "../../../../scripts/testing/support.mjs";
import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import { indexCacheRoot } from "@cobun-oven/shared";
import { writeFileSync, rmSync, mkdirSync } from "fs";
import { basename, join, resolve } from "path";
import { tmpdir } from "os";
import { FindSymbolReferencesInputSchema, FindSymbolReferencesTool } from "./findReferences.js";

describe("FindSymbolReferencesTool tests", () => {
  let tempDir: string;
  let outsideFiles: string[];

  beforeEach(() => {
    tempDir = join(tmpdir(), `cobun-find-references-tool-test-${Date.now()}`);
    outsideFiles = [];
    mkdirSync(tempDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
    for (const outsideFile of outsideFiles) {
      rmSync(outsideFile, { force: true });
    }
  });

  it("retains actual calls and tests when one file fills the result budget", async () => {
    mkdirSync(join(tempDir, ".cobun"));
    const files = ["main.ts", "other.ts", "main.test.ts"];
    writeFileSync(
      join(tempDir, ".cobun", "symbols.json"),
      JSON.stringify({
        files: Object.fromEntries(files.map(file => [file, { mtime: 1, symbols: [] }])),
        indexedAt: new Date().toISOString(),
      }),
    );
    for (const file of files) writeFileSync(join(tempDir, file), "runBatch();");
    writeFileSync(
      join(tempDir, files[0]),
      "import { runBatch } from './api';\n" + "runBatch();\n".repeat(350),
    );
    const result = await new FindSymbolReferencesTool().execute(
      { symbol: "runBatch" },
      { cwd: tempDir, sessionId: "test" },
    );
    expect(result.data?.length).toBe(300);
    expect(result.metadata?.truncated).toBe(true);
    expect(result.data?.slice(0, 3).map(e => [e.file, e.line])).toEqual([
      ["main.ts", 2],
      ["main.test.ts", 1],
      ["other.ts", 1],
    ]);
  });

  it("should find symbol references in actual workspace files", async () => {
    const cobunDir = join(tempDir, ".cobun");
    mkdirSync(cobunDir, { recursive: true });

    const indexContent = {
      files: {
        "src/utils.ts": {
          mtime: 1,
          symbols: [{ name: "formatDate", type: "function", line: 12 }],
        },
        "src/main.ts": {
          mtime: 2,
          symbols: [],
        },
      },
      indexedAt: "2026-07-13T00:00:00.000Z",
    };
    writeFileSync(
      join(cobunDir, "symbols.json"),
      JSON.stringify(indexContent, null, 2),
      "utf8",
    );

    mkdirSync(join(tempDir, "src"), { recursive: true });
    writeFileSync(
      join(tempDir, "src/utils.ts"),
      'export function formatDate() {\n  return "date";\n}',
      "utf8",
    );
    writeFileSync(
      join(tempDir, "src/main.ts"),
      'import { formatDate } from "./utils.js";\n\nconst formatted = formatDate();\n// formatDate comment should be skipped\nconsole.log(formatted);',
      "utf8",
    );

    const tool = new FindSymbolReferencesTool();
    const result = await tool.execute(
      { symbol: "formatDate" },
      { cwd: tempDir, sessionId: "test" },
    );

    expect(result.ok).toBe(true);
    expect(result.data).toBeDefined();
    // It should find references in src/main.ts (import line and call line)
    expect(result.data!.length).toBe(2);

    const files = result.data!.map((r) => r.file);
    expect(files).toContain("src/main.ts");

    writeFileSync(
      join(tempDir, "src/main.ts"),
      "export function changed() { return formatDate(); }",
    );
    const updated = await tool.execute(
      { symbol: "formatDate" },
      { cwd: tempDir, sessionId: "test" },
    );
    expect(updated.data).toEqual([{
      file: "src/main.ts",
      line: 1,
      content: "export function changed() { return formatDate(); }",
    }]);
  });

  it("drops references if Git switches while a source file is being read", async () => {
    const git = (...args: string[]) =>
      execFileSync("git", [
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.test",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ], { cwd: tempDir, stdio: "ignore" });
    git("init", "-b", "main");
    const source = join(tempDir, "uses.ts");
    writeFileSync(source, "const old = target();");
    git("add", "uses.ts");
    git("commit", "-m", "fixture");
    git("checkout", "-b", "second");
    writeFileSync(source, "const next = target();");
    git("add", "uses.ts");
    git("commit", "-m", "alternate");
    git("checkout", "main");
    const root = indexCacheRoot(tempDir);
    mkdirSync(root, { recursive: true });
    writeFileSync(
      join(root, "symbols.json"),
      JSON.stringify({
        files: { "uses.ts": { mtime: 1, symbols: [] } },
        indexedAt: new Date().toISOString(),
      }),
    );
    const open = fs.open;
    let switched = false;
    try {
      fs.open = async (...args) => {
        if (!switched && typeof args[0] === "string" && resolve(args[0]) === source) {
          switched = true;
          // The loaded index still describes the original checkout.
          git("checkout", "second");
        }
        return open(...args);
      };
      const result = await new FindSymbolReferencesTool().execute(
        { symbol: "target" },
        { cwd: tempDir, sessionId: "test" },
      );
      expect(switched).toBe(true);
      expect(result).toMatchObject({
        ok: false,
        error: expect.stringContaining("checkout changed"),
      });
      expect(result.data).toBeUndefined();
    } finally {
      fs.open = open;
    }
  });

  it("treats regex metacharacters in symbol names literally", async () => {
    const cobunDir = join(tempDir, ".cobun");
    const srcDir = join(tempDir, "src");
    mkdirSync(cobunDir, { recursive: true });
    mkdirSync(srcDir, { recursive: true });
    writeFileSync(
      join(cobunDir, "symbols.json"),
      JSON.stringify({
        files: {
          "src/special.ts": {
            mtime: 1,
            symbols: [{ name: "foo.bar", type: "function", line: 1 }],
          },
        },
        indexedAt: "2026-07-13T00:00:00.000Z",
      }),
      "utf8",
    );
    writeFileSync(
      join(srcDir, "special.ts"),
      ["const exact = foo.bar();", "const decoy = fooXbar();"].join("\n"),
      "utf8",
    );

    const result = await new FindSymbolReferencesTool().execute(
      { symbol: "foo.bar" },
      { cwd: tempDir, sessionId: "test" },
    );

    expect(result.ok).toBe(true);
    expect(result.data).toHaveLength(1);
    expect(result.data?.[0]).toMatchObject({
      file: "src/special.ts",
      line: 1,
      content: "const exact = foo.bar();",
    });
  });

  it("does not read indexed paths that traverse outside the workspace", async () => {
    const cobunDir = join(tempDir, ".cobun");
    const srcDir = join(tempDir, "src");
    mkdirSync(cobunDir, { recursive: true });
    mkdirSync(srcDir, { recursive: true });
    const outsideFile = join(tempDir, "..", `${basename(tempDir)}-outside.ts`);
    outsideFiles.push(outsideFile);
    writeFileSync(outsideFile, "dangerousSymbol();", "utf8");
    writeFileSync(join(srcDir, "main.ts"), "dangerousSymbol();", "utf8");
    writeFileSync(
      join(cobunDir, "symbols.json"),
      JSON.stringify({
        files: {
          [`../${basename(outsideFile)}`]: {
            mtime: 1,
            symbols: [],
          },
          "src/main.ts": {
            mtime: 2,
            symbols: [],
          },
        },
        indexedAt: "2026-07-13T00:00:00.000Z",
      }),
      "utf8",
    );

    const result = await new FindSymbolReferencesTool().execute(
      { symbol: "dangerousSymbol" },
      { cwd: tempDir, sessionId: "test" },
    );

    expect(result.ok).toBe(true);
    expect(result.data).toEqual([
      {
        file: "src/main.ts",
        line: 1,
        content: "dangerousSymbol();",
      },
    ]);
  });

  it("uses JavaScript identifier boundaries for Unicode combining marks", async () => {
    const cobunDir = join(tempDir, ".cobun");
    const srcDir = join(tempDir, "src");
    mkdirSync(cobunDir, { recursive: true });
    mkdirSync(srcDir, { recursive: true });
    writeFileSync(
      join(cobunDir, "symbols.json"),
      JSON.stringify({
        files: {
          "src/unicode.ts": { mtime: 1, symbols: [] },
        },
        indexedAt: "2026-07-13T00:00:00.000Z",
      }),
      "utf8",
    );
    writeFileSync(
      join(srcDir, "unicode.ts"),
      ["const e = source;", "const e\u0301 = source;"].join("\n"),
      "utf8",
    );

    const result = await new FindSymbolReferencesTool().execute(
      { symbol: "e" },
      { cwd: tempDir, sessionId: "test" },
    );

    expect(result.ok).toBe(true);
    expect(result.data).toEqual([
      { file: "src/unicode.ts", line: 1, content: "const e = source;" },
    ]);
  });

  it("skips indexed directories and degrades gracefully for invalid JSON", async () => {
    const cobunDir = join(tempDir, ".cobun");
    const srcDir = join(tempDir, "src");
    mkdirSync(cobunDir, { recursive: true });
    mkdirSync(srcDir, { recursive: true });
    writeFileSync(
      join(cobunDir, "symbols.json"),
      JSON.stringify({
        files: { src: { mtime: 1, symbols: [] } },
        indexedAt: "2026-07-13T00:00:00.000Z",
      }),
      "utf8",
    );

    const tool = new FindSymbolReferencesTool();
    const directoryResult = await tool.execute(
      { symbol: "anything" },
      { cwd: tempDir, sessionId: "test" },
    );
    expect(directoryResult.ok).toBe(true);
    expect(directoryResult.data).toEqual([]);

    writeFileSync(join(cobunDir, "symbols.json"), "{not-json", "utf8");
    const corruptResult = await tool.execute(
      { symbol: "anything" },
      { cwd: tempDir, sessionId: "test" },
    );
    expect(corruptResult.ok).toBe(true);
    expect(corruptResult.data).toEqual([]);
    expect(corruptResult.display).toContain("format is invalid");
  });

  it("rejects empty or unreasonably large symbol names", () => {
    expect(
      FindSymbolReferencesInputSchema.safeParse({ symbol: "   " }).success,
    ).toBe(false);
    expect(
      FindSymbolReferencesInputSchema.safeParse({ symbol: "x".repeat(513) })
        .success,
    ).toBe(false);
  });
});

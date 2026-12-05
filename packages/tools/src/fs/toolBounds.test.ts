import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "../../../../scripts/testing/support.mjs";
import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { GlobInputSchema, GlobTool } from "./glob.js";
import { ListFilesTool } from "./listFiles.js";
import { ReadFileTool } from "./readFile.js";
import { applyPermissionModePreset, ConfigSchema } from "@cobun-oven/config";
import { GrepTool } from "./grep.js";

describe("filesystem tool output bounds", () => {
  let cwd: string;

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), "orbit-tool-bounds-"));
    for (let index = 0; index < 4; index += 1) {
      writeFileSync(join(cwd, `file-${index}.txt`), `file ${index}`, "utf8");
    }
  });

  afterEach(() => {
    rmSync(cwd, { recursive: true, force: true });
  });

  it("bounds glob and recursive listing results", async () => {
    const context = { cwd, sessionId: "test" };
    const globResult = await new GlobTool().execute(
      { pattern: "*.txt", maxResults: 2 },
      context,
    );
    const listResult = await new ListFilesTool().execute(
      { maxResults: 3 },
      context,
    );

    expect(globResult.data).toHaveLength(2);
    expect(globResult.display).toContain("2 of 4");
    expect(listResult.data).toHaveLength(3);
    expect(listResult.display).toContain("3 of 4");
  });

  it("bounds a single extremely long line read from a file", async () => {
    writeFileSync(join(cwd, "large.txt"), "x".repeat(130_000), "utf8");

    const result = await new ReadFileTool().execute(
      { path: "large.txt" },
      { cwd, sessionId: "test" },
    );

    expect(result.ok).toBe(true);
    expect(result.data?.length).toBeLessThanOrEqual(120_000);
    expect(result.data).toContain("[truncated by read_file]");
  });

  it("rejects files too large to load safely as one source document", async () => {
    const filePath = join(cwd, "oversized.txt");
    writeFileSync(filePath, "");
    truncateSync(filePath, 16 * 1024 * 1024 + 1);

    const result = await new ReadFileTool().execute(
      { path: "oversized.txt" },
      { cwd, sessionId: "test" },
    );

    expect(result.ok).toBe(false);
    expect(result.error).toContain("byte limit");
  });

  it("reads and lists host paths only with unrestricted Full Access", async () => {
    const hostDirectory = mkdtempSync(join(tmpdir(), "orbit-host-read-"));
    const target = join(hostDirectory, "outside.txt");
    writeFileSync(target, "host content", "utf8");
    try {
      const normalRead = await new ReadFileTool().execute(
        { path: target },
        { cwd, sessionId: "normal" },
      );
      expect(normalRead.ok).toBe(false);

      const config = ConfigSchema.parse({});
      applyPermissionModePreset(config, "auto");
      const context = { cwd, sessionId: "full", config };
      const fullRead = await new ReadFileTool().execute(
        { path: target },
        context,
      );
      const fullList = await new ListFilesTool().execute(
        { path: hostDirectory },
        context,
      );
      const fullGlob = await new GlobTool().execute(
        { path: hostDirectory, pattern: "*.txt" },
        context,
      );
      const fullGrep = await new GrepTool().execute(
        { path: hostDirectory, pattern: "host content" },
        context,
      );

      expect(fullRead).toMatchObject({ ok: true, data: "host content" });
      expect(fullList.data).toContain("outside.txt");
      expect(fullGlob.data).toContain("outside.txt");
      expect(fullGrep.data).toEqual([
        expect.objectContaining({
          file: "outside.txt",
          content: "host content",
        }),
      ]);
    } finally {
      rmSync(hostDirectory, { recursive: true, force: true });
    }
  });

  it("rejects glob patterns that can leave the workspace", async () => {
    expect(GlobInputSchema.safeParse({ pattern: "../*.txt" }).success).toBe(
      false,
    );

    const result = await new GlobTool().execute(
      { pattern: "../*.txt" },
      { cwd, sessionId: "test" },
    );

    expect(result.ok).toBe(false);
    expect(result.error).toContain("inside the search directory");
  });

  it("addresses active Skill resources without workspace shadowing", async () => {
    const skillRoot = join(cwd, "..", "paper-skill");
    mkdirSync(join(cwd, "assets"), { recursive: true });
    mkdirSync(join(skillRoot, "assets"), { recursive: true });
    mkdirSync(join(skillRoot, "references"), { recursive: true });
    writeFileSync(join(cwd, "assets", "template.tex"), "workspace", "utf8");
    writeFileSync(
      join(skillRoot, "assets", "template.tex"),
      "skill-template",
      "utf8",
    );
    writeFileSync(join(skillRoot, "references", "rules.md"), "rules", "utf8");
    const context = {
      cwd,
      sessionId: "test",
      readRoots: [{ name: "paper-draft", path: skillRoot }],
    };

    const readResult = await new ReadFileTool().execute(
      { path: "skill://paper-draft/assets/template.tex" },
      context,
    );
    const listResult = await new ListFilesTool().execute(
      { path: "skill://paper-draft", depth: 3 },
      context,
    );
    const globResult = await new GlobTool().execute(
      { pattern: "skill://paper-draft/**/*.md" },
      context,
    );

    expect(readResult.data).toBe("skill-template");
    expect(listResult.data).toEqual(
      expect.arrayContaining([
        "skill://paper-draft/assets/template.tex",
        "skill://paper-draft/references/rules.md",
      ]),
    );
    expect(globResult.data).toEqual([
      "skill://paper-draft/references/rules.md",
    ]);
  });

  it("rejects inactive and traversing Skill resource addresses", async () => {
    const skillRoot = join(cwd, "..", "paper-skill");
    mkdirSync(skillRoot, { recursive: true });
    const tool = new ReadFileTool();

    const inactive = await tool.execute(
      { path: "skill://paper-draft/SKILL.md" },
      { cwd, sessionId: "test" },
    );
    const traversal = await tool.execute(
      { path: "skill://paper-draft/../outside.txt" },
      {
        cwd,
        sessionId: "test",
        readRoots: [{ name: "paper-draft", path: skillRoot }],
      },
    );

    expect(inactive.ok).toBe(false);
    expect(inactive.error).toContain("not active");
    expect(traversal.ok).toBe(false);
    expect(traversal.error).toContain("outside workspace boundary");
  });
});

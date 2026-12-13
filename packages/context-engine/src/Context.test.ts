import { DEFAULT_CONFIG } from "@cobun-oven/config";
import { describe, it, expect, beforeEach, afterEach } from "../../../scripts/testing/support.mjs";
import { writeFileSync, rmSync, mkdirSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { getWorkspaceRetrievalService } from "./retrieval/WorkspaceRetrievalService.js";
import { ContextPackBuilder } from "./ContextPackBuilder.js";

describe("ContextPackBuilder tests", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = join(tmpdir(), `cobun-context-test-${Date.now()}`);
    mkdirSync(tempDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("skips cold indexing on opt-out, reuses identical policies and rebuilds on protection changes", async () => {
    const config = structuredClone(DEFAULT_CONFIG);
    config.skills.enabled = false;
    config.providers = {};
    config.context.autoCodebaseRetrieval = false;
    writeFileSync(join(tempDir, "private.ts"), "export function HiddenLandmark(){ return 1; }");
    writeFileSync(join(tempDir, "visible.ts"), "export function PublicLandmark(){ return 2; }");
    const service = getWorkspaceRetrievalService(tempDir);
    const builder = new ContextPackBuilder(tempDir);
    try {
      await builder.build([], "@no-codebase inspect", { config });
      await builder.settleBackgroundWork();
      expect(service.getIndexStatus().hasSnapshot).toBe(false);
      const inspect = async () =>
        (await builder.build([], "@codebase inspect Landmarks", { config })).codebaseContext;
      expect(await inspect()).toContain("HiddenLandmark");
      const generation = service.getIndexStatus().generation;
      expect(await inspect()).toContain("HiddenLandmark");
      expect(service.getIndexStatus().generation).toBe(generation);
      config.permissions.protectedPaths.push("private.ts");
      const filtered = await inspect();
      expect(filtered).toContain("PublicLandmark");
      expect(filtered).not.toContain("HiddenLandmark");
      expect(service.getIndexStatus().generation).toBeGreaterThan(generation);
    } finally {
      await builder.drainBackgroundWork();
    }
  });

  it("uses the active run's skill and file policy and coalesces aliases before the file cap", async () => {
    const config = structuredClone(DEFAULT_CONFIG);
    config.skills.enabled = false;
    config.permissions.protectedPaths.push("internal/**");
    mkdirSync(join(tempDir, "internal"));
    writeFileSync(join(tempDir, "internal", "private.ts"), "private data");
    writeFileSync(join(tempDir, "visible.ts"), "export const shown=1;");
    writeFileSync(join(tempDir, "last.ts"), "export const last=1;");
    const dir = join(tempDir, ".cobun", "skills", "local");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "SKILL.md"),
      "---\nname: local\ndescription: guide\n---\nOnly when enabled.",
    );
    const pack = await new ContextPackBuilder(tempDir).build(
      [
        { path: "internal/private.ts", reason: "protected" },
        ...Array.from({ length: 65 }, () => ({ path: "visible.ts", reason: "first" })),
        { path: "./visible.ts", reason: "reference", readOnly: true },
        { path: "last.ts", reason: "last" },
      ],
      "$local",
      { config },
    );
    expect(pack.activeSkills).toEqual([]);
    expect(JSON.stringify(pack)).not.toContain("private data");
    expect(pack.relevantFiles.filter(file => file.path.endsWith("visible.ts"))).toEqual([
      expect.objectContaining({ readOnly: true }),
    ]);
    expect(pack.relevantFiles.at(-1)?.path).toBe("last.ts");
  });

  it("honors protection for workspace rules and README fallback sources", async () => {
    const config = structuredClone(DEFAULT_CONFIG);
    config.permissions.protectedPaths.push("AGENTS.md", "README.md");
    writeFileSync(join(tempDir, "AGENTS.md"), "excluded instructions");
    writeFileSync(join(tempDir, "README.md"), "excluded fallback");
    const pack = await new ContextPackBuilder(tempDir).build([], undefined, {
      config,
      extraRules: ["inline rule"],
    });
    expect(pack.projectInstructions).toContain("inline rule");
    expect(pack.projectInstructions).not.toContain("excluded");
  });

  it("preserves project rules under file and metadata pressure", async () => {
    const rule = "Preserve the stable API. ".repeat(38);
    writeFileSync(join(tempDir, "AGENTS.md"), rule);
    writeFileSync(join(tempDir, "one.ts"), "x".repeat(32000));
    const pack = await new ContextPackBuilder(tempDir).build(
      Array.from({ length: 64 }, (_, i) => ({
        path: i === 0 ? "one.ts" : "missing-" + i + ".ts",
        reason: "budget".repeat(30),
      })),
      undefined,
      { maxTokens: 1300 },
    );
    expect(pack.projectInstructions).toContain(rule.trim());
    expect(pack.tokenBudget.usedEstimate).toBeLessThanOrEqual(1300);
  });

  it("rejects invalid limits and refuses work once the builder has drained", async () => {
    const builder = new ContextPackBuilder(tempDir);
    await expect(builder.build([], undefined, { maxTokens: NaN })).rejects.toThrow();
    await builder.drainBackgroundWork();
    await expect(builder.build([])).rejects.toMatchObject({ name: "AbortError" });
  });

  it("should load project instructions and summarize relevant files", async () => {
    writeFileSync(
      join(tempDir, "README.md"),
      "# Test Project Instruction",
      "utf8",
    );
    writeFileSync(join(tempDir, "src.js"), 'console.log("hello");', "utf8");

    const builder = new ContextPackBuilder(tempDir);
    const pack = await builder.build([
      { path: "src.js", reason: "Initial entry" },
    ]);

    expect(pack.projectInstructions).toContain("Test Project Instruction");
    expect(pack.relevantFiles.length).toBe(1);
    expect(pack.relevantFiles[0].path).toBe("src.js");
    expect(pack.relevantFiles[0].excerpt).toContain('console.log("hello");');
  });

  it("fits large instructions and file excerpts to a model-provided budget", async () => {
    writeFileSync(
      join(tempDir, "AGENTS.md"),
      `# Rules\n${"必须遵循安全边界。".repeat(1000)}`,
      "utf8",
    );
    writeFileSync(
      join(tempDir, "large.ts"),
      Array.from(
        { length: 500 },
        (_, index) => `export const value${index} = ${index};`,
      ).join("\n"),
      "utf8",
    );

    const pack = await new ContextPackBuilder(tempDir).build(
      [{ path: "large.ts", reason: "budget regression" }],
      "review",
      { maxTokens: 2000 },
    );

    expect(pack.tokenBudget.max).toBe(2000);
    expect(pack.tokenBudget.usedEstimate).toBeLessThanOrEqual(2000);
    expect(
      `${pack.projectInstructions}\n${pack.relevantFiles[0].excerpt}`,
    ).toContain("truncated to fit token budget");
  });

  it("should index skills and load matching skill instructions on demand", async () => {
    const skillDir = join(tempDir, ".cobun", "skills", "api-tuning");
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(
      join(tempDir, "cobun.config.yaml"),
      "skills:\n  directories:\n    - .cobun/skills\n  maxSkillBytes: 512\n",
      "utf8",
    );
    writeFileSync(
      join(skillDir, "SKILL.md"),
      [
        "---",
        "name: api-tuning",
        "description: Optimize OpenAI compatible provider throughput",
        "---",
        "",
        "Use streaming and short retry backoff for API gateways.",
      ].join("\n"),
      "utf8",
    );

    const builder = new ContextPackBuilder(tempDir);
    const pack = await builder.build([], "please use $api-tuning");

    expect(pack.skillsIndex?.map((skill) => skill.name)).toContain(
      "api-tuning",
    );
    expect(pack.activeSkills?.[0].content).toContain("short retry backoff");
    expect(pack.activeSkills?.[0].activation).toBe("explicit");
    expect(pack.activeSkills?.[0].truncated).toBe(false);
  });

  it("loads auto-triggered skills with a smaller budget", async () => {
    const skillDir = join(tempDir, ".cobun", "skills", "api-tuning");
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(
      join(tempDir, "cobun.config.yaml"),
      "skills:\n  directories:\n    - .cobun/skills\n  maxSkillBytes: 512\n",
      "utf8",
    );
    writeFileSync(
      join(skillDir, "SKILL.md"),
      [
        "---",
        "name: api-tuning",
        "description: Optimize OpenAI compatible provider throughput",
        "---",
        "",
        "Use streaming and short retry backoff for API gateways.",
        "This extra guidance should be truncated for automatic activation.",
        "Extended automatic guidance. ".repeat(80),
      ].join("\n"),
      "utf8",
    );

    const builder = new ContextPackBuilder(tempDir);
    const pack = await builder.build([], "optimize provider throughput");

    expect(pack.activeSkills?.[0].activation).toBe("auto");
    expect(pack.activeSkills?.[0].loadedBytes).toBeLessThanOrEqual(512);
    expect(pack.activeSkills?.[0].truncated).toBe(true);
  });

  it("discovers Claude-compatible project skills by default", async () => {
    const skillDir = join(tempDir, ".claude", "skills", "code-review");
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(
      join(skillDir, "SKILL.md"),
      [
        "---",
        "name: code-review",
        "description: Review code for regressions",
        "---",
        "",
        "Prioritize bugs, regressions, and missing tests.",
      ].join("\n"),
      "utf8",
    );

    const builder = new ContextPackBuilder(tempDir);
    const pack = await builder.build([], "please run $code-review");

    expect(pack.skillsIndex?.map((skill) => skill.name)).toContain(
      "code-review",
    );
    expect(pack.activeSkills?.[0].content).toContain("Prioritize bugs");
  });

  it("honors maxAutoSkillBytes when selecting automatic skills", async () => {
    const skillDir = join(tempDir, ".cobun", "skills", "api-tuning");
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(
      join(skillDir, "SKILL.md"),
      [
        "---",
        "name: api-tuning",
        "description: provider throughput",
        "---",
        "",
        "Use streaming. ".repeat(200),
      ].join("\n"),
      "utf8",
    );
    writeFileSync(
      join(tempDir, "cobun.config.yaml"),
      "skills:\n  maxAutoSkillBytes: 512\n",
      "utf8",
    );
    const builder = new ContextPackBuilder(tempDir);
    const pack = await builder.build([], "optimize provider throughput");
    const active = pack.activeSkills ?? [];

    expect(active[0].activation).toBe("auto");
    expect(active[0].loadedBytes).toBeLessThanOrEqual(512);
    expect(active[0].truncated).toBe(true);
    expect(active[0].truncationReason).toBe("auto-size-limit");
  });

  it("keeps drafts out of the index and reports an explicit blocked invocation", async () => {
    const dir = join(tempDir, ".cobun", "skills", "draft-review");
    mkdirSync(join(dir, "agents"), { recursive: true });
    writeFileSync(
      join(dir, "SKILL.md"),
      "---\nname: draft-review\ndescription: Review code\n---\nUnreviewed procedure.",
    );
    writeFileSync(
      join(dir, "agents", "openai.yaml"),
      "policy:\n  review_status: draft\n  allow_implicit_invocation: true\n",
    );
    const builder = new ContextPackBuilder(tempDir);
    const pack = await builder.build([], "$draft-review");
    expect(pack.activeSkills).toEqual([]);
    expect(
      pack.skillsIndex?.some((skill) => skill.name === "draft-review"),
    ).toBe(false);
    expect(pack.skillDiagnostics).toContainEqual(
      expect.objectContaining({ code: "review-required" }),
    );
  });
  it("attributes final Skill clipping to the shared context budget", async () => {
    const dir = join(tempDir, ".cobun", "skills", "long-review");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "SKILL.md"),
      "---\nname: long-review\ndescription: Review\n---\n"
        + "Inspect every requirement carefully. ".repeat(700),
    );
    const pack = await new ContextPackBuilder(tempDir).build(
      [],
      "$long-review",
      { maxTokens: 2000 },
    );
    expect(pack.activeSkills?.[0]).toMatchObject({
      truncated: true,
      truncationReason: "context-budget",
    });
    expect(pack.tokenBudget.usedEstimate).toBeLessThanOrEqual(2000);
  });
});

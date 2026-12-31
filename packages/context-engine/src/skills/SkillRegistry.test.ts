import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "../../../../scripts/testing/support.mjs";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { dirname, join, resolve } from "path";
import { fileURLToPath } from "url";
import { ConfigSchema } from "@cobun-oven/config";
import { discoverSkills } from "./SkillRegistry.js";
import { selectSkills } from "./selection.js";
import { resolveSkillDirectories } from "./discovery.js";
import {
  MAX_SKILL_DIRECTORY_DEPTH,
  MAX_SKILL_FILES,
  MAX_SKILL_FILE_BYTES,
  MAX_SKILL_PRESENTATION_BYTES,
} from "./constants.js";

describe("SkillRegistry", () => {
  let cwd: string;

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), "cobun-skills-"));
  });

  afterEach(() => {
    rmSync(cwd, { recursive: true, force: true });
  });

  function config() {
    return ConfigSchema.parse({
      skills: { directories: [".cobun/skills"], maxSkillBytes: 512 },
    }).skills;
  }

  it("parses CRLF YAML frontmatter and respects UTF-8 byte limits", async () => {
    const directory = join(cwd, ".cobun", "skills", "web-design");
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, "SKILL.md"),
      [
        "---",
        "name: web-design",
        "description: |",
        "  优化 WebUI 设计、响应式布局与交互体验。",
        "---",
        "",
        "界面规范。".repeat(200),
      ].join("\r\n"),
    );

    const catalog = await discoverSkills(cwd, config());

    expect(catalog.diagnostics).toEqual([]);
    expect(catalog.skills[0]).toMatchObject({
      name: "web-design",
      truncated: true,
    });
    expect(catalog.skills[0].loadedBytes).toBeLessThanOrEqual(512);
  });

  it("reports invalid and duplicate skills instead of silently ignoring them", async () => {
    for (const name of ["first", "second"]) {
      const directory = join(cwd, ".cobun", "skills", name);
      mkdirSync(directory, { recursive: true });
      writeFileSync(
        join(directory, "SKILL.md"),
        `---\nname: shared\ndescription: Shared workflow\n---\nUse it.\n`,
      );
    }
    const invalid = join(cwd, ".cobun", "skills", "invalid");
    mkdirSync(invalid, { recursive: true });
    writeFileSync(join(invalid, "SKILL.md"), "No frontmatter.");

    const catalog = await discoverSkills(cwd, config());

    expect(catalog.skills).toHaveLength(1);
    expect(catalog.skills[0].path).toContain("/first/SKILL.md");
    expect(catalog.diagnostics.map((item) => item.severity)).toEqual([
      "error",
      "warning",
    ]);
  });

  it("supports Chinese automatic matching and individual disabling", async () => {
    const directory = join(cwd, ".cobun", "skills", "web-design");
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, "SKILL.md"),
      "---\nname: web-design\ndescription: 优化网页设计和交互体验\n---\nKeep the UI focused.\n",
    );
    const base = config();
    const catalog = await discoverSkills(cwd, base);

    expect(
      selectSkills(catalog.skills, "帮我优化一下网页设计", base),
    ).toHaveLength(1);
    const disabled = { ...base, disabled: ["web-design"] };
    const disabledCatalog = await discoverSkills(cwd, disabled);
    expect(
      selectSkills(disabledCatalog.skills, "使用 $web-design", disabled),
    ).toEqual([]);
  });

  it("loads standard UI metadata and honors explicit-only policy", async () => {
    const directory = join(cwd, ".cobun", "skills", "release");
    mkdirSync(join(directory, "agents"), { recursive: true });
    writeFileSync(
      join(directory, "SKILL.md"),
      "---\nname: release\ndescription: Prepare a project release\n---\nVerify the artifact.\n",
    );
    writeFileSync(
      join(directory, "agents", "openai.yaml"),
      [
        "interface:",
        '  display_name: "Release Readiness"',
        '  short_description: "Verify a safe release"',
        '  default_prompt: "Use $release to prepare this version."',
        "policy:",
        "  allow_implicit_invocation: false",
      ].join("\n"),
    );

    const base = config();
    const catalog = await discoverSkills(cwd, base);

    expect(catalog.skills[0]).toMatchObject({
      displayName: "Release Readiness",
      shortDescription: "Verify a safe release",
      defaultPrompt: "Use $release to prepare this version.",
      allowImplicitInvocation: false,
    });
    expect(
      selectSkills(catalog.skills, "prepare a project release", base),
    ).toEqual([]);
    expect(selectSkills(catalog.skills, "use $release", base)).toHaveLength(1);
  });

  it("quarantines malformed policy rather than implicitly enabling a draft", async () => {
    const dir = join(cwd, ".cobun", "skills", "draft");
    mkdirSync(join(dir, "agents"), { recursive: true });
    writeFileSync(
      join(dir, "SKILL.md"),
      "---\nname: draft\ndescription: Draft work\n---\nProcedure.",
    );
    for (const policy of ["policy: [", "policy:\n  review_status: unknown"]) {
      writeFileSync(join(dir, "agents", "openai.yaml"), policy);
      const catalog = await discoverSkills(cwd, config());
      expect(catalog.skills[0]).toMatchObject({
        reviewStatus: "draft",
        allowImplicitInvocation: false,
      });
      expect(selectSkills(catalog.skills, "$draft", config())).toEqual([]);
      expect(catalog.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(
        expect.arrayContaining(["presentation-warning", "review-required"]),
      );
    }
  });

  it("bounds Skill and presentation files before parsing them", async () => {
    const oversizedSkill = join(cwd, ".cobun", "skills", "oversized");
    const validSkill = join(cwd, ".cobun", "skills", "valid");
    mkdirSync(join(validSkill, "agents"), { recursive: true });
    mkdirSync(oversizedSkill, { recursive: true });
    writeFileSync(
      join(oversizedSkill, "SKILL.md"),
      "x".repeat(MAX_SKILL_FILE_BYTES + 1),
    );
    writeFileSync(
      join(validSkill, "SKILL.md"),
      "---\nname: valid\ndescription: Valid bounded skill\n---\nBody.\n",
    );
    writeFileSync(
      join(validSkill, "agents", "openai.yaml"),
      "x".repeat(MAX_SKILL_PRESENTATION_BYTES + 1),
    );

    const catalog = await discoverSkills(cwd, config());

    expect(catalog.skills.map((skill) => skill.name)).toEqual(["valid"]);
    expect(catalog.skills[0].displayName).toBeUndefined();
    expect(catalog.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "oversized-file" }),
        expect.objectContaining({ code: "presentation-warning" }),
      ]),
    );
  });

  it("accepts Claude-format frontmatter keys instead of rejecting the skill", async () => {
    const directory = join(cwd, ".claude", "skills", "pdf");
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, "SKILL.md"),
      [
        "---",
        "name: pdf",
        "description: Work with PDF files",
        "license: Apache-2.0",
        "allowed-tools: [bash, read_file]",
        "metadata:",
        "  version: 1.0.0",
        "totally-custom-key: value",
        "---",
        "",
        "Extract text with the bundled scripts.",
      ].join("\n"),
    );
    const claudeConfig = ConfigSchema.parse({
      skills: { directories: [".claude/skills"] },
    }).skills;

    const catalog = await discoverSkills(cwd, claudeConfig);

    expect(catalog.skills.map((skill) => skill.name)).toEqual(["pdf"]);
    expect(catalog.skills[0].content).not.toContain("---");
    expect(catalog.skills[0].content).toContain("Extract text");
    const unknown = catalog.diagnostics.filter(
      (item) => item.code === "unknown-keys",
    );
    expect(unknown).toHaveLength(1);
    expect(unknown[0].severity).toBe("warning");
    expect(unknown[0].message).toContain("totally-custom-key");
    expect(unknown[0].message).not.toContain("license");
  });

  it("honors disable-model-invocation from Claude-format frontmatter", async () => {
    const directory = join(cwd, ".cobun", "skills", "deploy");
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, "SKILL.md"),
      [
        "---",
        "name: deploy",
        "description: Deploy the service to production safely",
        "disable-model-invocation: true",
        "---",
        "Deployment checklist.",
      ].join("\n"),
    );
    const base = config();
    const catalog = await discoverSkills(cwd, base);

    expect(catalog.skills[0].allowImplicitInvocation).toBe(false);
    expect(
      selectSkills(catalog.skills, "deploy the service to production", base),
    ).toEqual([]);
    expect(selectSkills(catalog.skills, "run $deploy now", base)).toHaveLength(
      1,
    );
  });

  it("anchors explicit markers at word boundaries", async () => {
    for (
      const [name, description] of [
        ["test", "Run the unit test suite"],
        ["test-runner", "Configure the automated test runner"],
      ] as const
    ) {
      const directory = join(cwd, ".cobun", "skills", name);
      mkdirSync(directory, { recursive: true });
      writeFileSync(
        join(directory, "SKILL.md"),
        `---\nname: ${name}\ndescription: ${description}\n---\nBody.\n`,
      );
    }
    const base = config();
    const catalog = await discoverSkills(cwd, base);

    const selected = selectSkills(catalog.skills, "use $test-runner", base);
    expect(selected.map((skill) => skill.name)).toEqual(["test-runner"]);
    expect(selected[0].activation).toBe("explicit");
  });

  it("requires a minimum score before auto-activating a skill", async () => {
    const directory = join(cwd, ".cobun", "skills", "gateway-tuning");
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, "SKILL.md"),
      "---\nname: gateway-tuning\ndescription: Tune the api gateway rate limits\n---\nBody.\n",
    );
    const base = config();
    const catalog = await discoverSkills(cwd, base);

    // A single weak 3-letter overlap ("api") must not pull the skill in;
    // a real topical overlap must.
    expect(
      selectSkills(catalog.skills, "check the api response shape", base),
    ).toEqual([]);
    expect(
      selectSkills(catalog.skills, "tune the api gateway limits", base),
    ).toHaveLength(1);
  });

  it("does not activate workflow skills from one incidental generic term", async () => {
    const directory = join(cwd, ".cobun", "skills", "cobun-skill-workflows");
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, "SKILL.md"),
      [
        "---",
        "name: cobun-skill-workflows",
        "description: Create and revise reusable Skill workflows and slash commands",
        "---",
        "Package reusable expertise.",
      ].join("\n"),
    );
    const base = config();
    const catalog = await discoverSkills(cwd, base);

    expect(
      selectSkills(
        catalog.skills,
        "Fix invoice rounding and run the verification workflow",
        base,
      ),
    ).toEqual([]);
    expect(
      selectSkills(catalog.skills, "create a reusable skill workflow", base),
    ).toHaveLength(1);
    expect(
      selectSkills(catalog.skills, "use $cobun-skill-workflows", base),
    ).toHaveLength(1);
  });

  it("deduplicates configured directories on their resolved paths", async () => {
    const directory = join(cwd, ".cobun", "skills", "single");
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, "SKILL.md"),
      "---\nname: single\ndescription: Exactly one copy\n---\nBody.\n",
    );
    const doubled = ConfigSchema.parse({
      skills: { directories: [".cobun/skills", "./.cobun/skills"] },
    }).skills;

    const catalog = await discoverSkills(cwd, doubled);

    expect(catalog.skills).toHaveLength(1);
    expect(catalog.diagnostics).toEqual([]);
  });

  it("preserves case-distinct directories on case-sensitive platforms", () => {
    const resolved = resolveSkillDirectories(cwd, [
      ".cobun/skills",
      ".cobun/Skills",
    ]);

    expect(resolved).toHaveLength(process.platform === "win32" ? 1 : 2);
  });

  it("bounds deeply nested discovery trees and reports the skipped branch", async () => {
    let directory = join(cwd, ".cobun", "skills");
    mkdirSync(directory, { recursive: true });
    for (let depth = 0; depth <= MAX_SKILL_DIRECTORY_DEPTH; depth += 1) {
      directory = join(directory, "nested");
      mkdirSync(directory);
    }
    writeFileSync(
      join(directory, "SKILL.md"),
      "---\nname: too-deep\ndescription: Must not be discovered\n---\nBody.\n",
    );

    const catalog = await discoverSkills(cwd, config());

    expect(catalog.skills).toEqual([]);
    expect(catalog.diagnostics).toEqual([
      expect.objectContaining({
        code: "discovery-limit",
        severity: "warning",
        message: expect.stringContaining("directory levels"),
      }),
    ]);
  });

  it("reports rather than silently dropping Skill files beyond the cap", async () => {
    const root = join(cwd, ".cobun", "skills");
    for (let index = 0; index <= MAX_SKILL_FILES; index += 1) {
      const directory = join(root, `skill-${String(index).padStart(3, "0")}`);
      mkdirSync(directory, { recursive: true });
      writeFileSync(
        join(directory, "SKILL.md"),
        `---\nname: skill-${index}\ndescription: Bounded Skill ${index}\n---\nBody.\n`,
      );
    }

    const catalog = await discoverSkills(cwd, config());

    expect(catalog.skills).toHaveLength(MAX_SKILL_FILES);
    expect(catalog.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "discovery-limit",
        message: expect.stringContaining(String(MAX_SKILL_FILES)),
      }),
    );
  });

  it("discovers CoBun development Skills alongside additional project Skills", async () => {
    const repositoryRoot = resolve(
      dirname(fileURLToPath(import.meta.url)),
      "../../../..",
    );
    const builtinConfig = ConfigSchema.parse({
      skills: { directories: [".agents/skills"] },
    }).skills;

    const catalog = await discoverSkills(repositoryRoot, builtinConfig);

    expect(catalog.diagnostics).toEqual([]);
    const developmentSkills = [
      "cobun-release-readiness",
      "cobun-skill-workflows",
      "cobun-verify-change",
      "cobun-webui-craft",
    ];
    expect(catalog.skills.map((skill) => skill.name)).toEqual(
      expect.arrayContaining(developmentSkills),
    );
    // Additional project Skills need not provide the optional UI sidecar.
    // Assert the development bundle contract without fixing the whole registry.
    for (const name of developmentSkills) {
      const skill = catalog.skills.find((entry) => entry.name === name);
      expect(skill?.displayName).toBeTruthy();
      expect(skill?.defaultPrompt).toBeTruthy();
    }
  });

  it("discovers the Skill bundled with the installed CLI", async () => {
    const bundledConfig = ConfigSchema.parse({
      skills: { directories: ["@cobun/builtin-skills"] },
    }).skills;

    const catalog = await discoverSkills(cwd, bundledConfig);

    expect(catalog.diagnostics).toEqual([]);
    expect(catalog.skills.map((skill) => skill.name)).toEqual(
      expect.arrayContaining([
        "cumcm-draft",
        "ui-craft-polish",
        "deep-web-research",
        "security-architecture-review",
        "release-ship-audit",
      ]),
    );
    expect(catalog.skills[0]?.path.replace(/\\/g, "/")).toContain(
      "/packages/cli/skills/",
    );
    const explicit = selectSkills(
      catalog.skills,
      "使用 $cumcm-draft 完成国赛论文与支撑材料",
      bundledConfig,
    );
    expect(explicit).toHaveLength(1);
    expect(explicit[0]).toMatchObject({
      name: "cumcm-draft",
      activation: "explicit",
      truncated: false,
    });
    expect(explicit[0].content).toContain("official 2026 trial AI");
    expect(
      selectSkills(
        catalog.skills,
        "帮我审查全国大学生数学建模竞赛论文",
        bundledConfig,
      ),
    ).toEqual([]);
    expect(
      selectSkills(
        catalog.skills,
        "优化普通项目的 CSV 导出和文件名",
        bundledConfig,
      ),
    ).toEqual([]);
  });
});

import { estimateTokenCount } from "@cobun-oven/shared";
import { detectProject } from "@cobun-oven/workspace";
import { describe, it, expect } from "../../../../scripts/testing/support.mjs";
import { fitContext, type ContextInputs } from "./ContextBudget.js";

describe("context budget", () => {
  const content = "准则📚\n".repeat(300);
  const inputs: ContextInputs = {
    projectIndex: detectProject(process.cwd()),
    projectInstructions: "Keep this rule.",
    activeSkills: [{
      name: "guide",
      path: "guide.md",
      description: "test",
      content,
      rootDir: ".",
      activation: "explicit",
      loadedBytes: Buffer.byteLength(content),
      truncated: false,
    }],
    relevantFiles: Array.from({ length: 32 }, (_, i) => ({
      path: i + ".ts",
      reason: "test",
      excerpt: '\n"\t🙌\\'.repeat(500),
    })),
    codebaseContext: "Landmarks " + "检索🔎".repeat(1200),
    skillsIndex: [],
  };

  it("accounts for JSON escaping, code points and explicit skill metadata", () => {
    for (const max of [512, 601, 1100, 2500, 4000]) {
      const { tokenBudget, ...pack } = fitContext(inputs, max);
      expect(tokenBudget.usedEstimate).toBe(estimateTokenCount(JSON.stringify(pack)));
      expect(tokenBudget.usedEstimate).toBeLessThanOrEqual(max);
      expect(pack.projectInstructions).toBe(inputs.projectInstructions);
      const skill = pack.activeSkills[0];
      expect(skill.content).toContain("准则");
      expect(skill.loadedBytes).toBe(Buffer.byteLength(skill.content));
      expect(JSON.stringify(pack)).not.toMatch(/\\ud[89ab][0-9a-f]{2}|\\ud[c-f][0-9a-f]{2}/i);
    }
    expect(inputs.activeSkills[0].truncated).toBe(false);
  });

  it("reserves retrieval capacity under pressure from many large excerpts", () => {
    const pack = fitContext({ ...inputs, activeSkills: [] }, 1200);
    expect(pack.relevantFiles[0].excerpt).toContain("🙌");
    expect(pack.codebaseContext).toContain("Landmarks");
  });
  it("refuses impossible metadata without silently increasing the limit", () => {
    expect(() => fitContext(inputs, 1)).toThrow("hard budget");
  });
});

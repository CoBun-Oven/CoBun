import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import { classifyTaskComplexity, routeModel } from "./ModelRouter.js";

const base = {
  defaultModel: "deepseek-flash",
  fastModel: "deepseek-flash",
  qualityModel: "deepseek-v4-pro",
};

describe("routeModel", () => {
  it("keeps a repeatedly failed repair on quality even after an intermediate model switch", () => {
    const input = {
      ...base,
      query: "continue",
      activeModel: "intermediate",
      hasWrittenFiles: true,
      verificationFailureCount: 2,
    };
    expect(routeModel(input).model).toBe(base.qualityModel);
    expect(routeModel({ ...input, lockedModel: base.fastModel }).model).toBe(base.fastModel);
    expect(routeModel({ ...input, fallbackModel: "backup" }).model).toBe("backup");
  });
  it("does not turn a free default into a paid request during escalation or recovery", () => {
    for (const defaultModel of ["meta/test:free", "openrouter/free"]) {
      for (const query of ["list files", "architecture redesign"]) {
        const input = { ...base, defaultModel, query };
        expect(routeModel(input).model).toBe(defaultModel);
        expect(routeModel({ ...input, repairTurn: true }).model).toBe(defaultModel);
        expect(routeModel({ ...input, fallbackModel: "paid" }).model).toBe(defaultModel);
        expect(routeModel({ ...input, lockedModel: "chosen" }).model).toBe("chosen");
      }
    }
  });

  it("honors an explicit user lock", () => {
    expect(
      routeModel({ ...base, query: "refactor", lockedModel: "custom", fallbackModel: "fallback" }),
    ).toMatchObject({
      model: "custom",
      lane: "locked",
      reason: "user_locked",
    });
  });

  it("keeps task complexity independent from a locked model lane", () => {
    expect(
      classifyTaskComplexity({ query: "debug and refactor this architecture" }),
    ).toBe("complex");
    expect(
      routeModel({
        ...base,
        query: "debug and refactor this architecture",
        lockedModel: "deepseek-chat",
      }).lane,
    ).toBe("locked");
  });

  it("routes complex and repair work to the quality lane", () => {
    expect(routeModel({ ...base, query: "分析并重构并发架构" })).toMatchObject({
      model: "deepseek-v4-pro",
      reason: "complex_request",
    });
    expect(
      routeModel({ ...base, query: "retry", repairTurn: true }),
    ).toMatchObject({
      model: "deepseek-v4-pro",
      reason: "verification_repair",
    });
  });

  it("uses the fast lane for small reads and escalates multi-file writes", () => {
    expect(routeModel({ ...base, query: "list files" }).model).toBe(
      "deepseek-flash",
    );
    expect(
      routeModel({
        ...base,
        query: "continue",
        activeModel: "deepseek-flash",
        hasWrittenFiles: true,
        affectedFileCount: 3,
      }),
    ).toMatchObject({ model: "deepseek-v4-pro", reason: "write_escalation" });
  });

  it("does not mistake every short prompt or single-file edit for complex work", () => {
    expect(classifyTaskComplexity({ query: "fix race condition" })).toBe(
      "complex",
    );
    expect(
      classifyTaskComplexity({
        query: "continue",
        hasWrittenFiles: true,
        affectedFileCount: 1,
      }),
    ).toBe("balanced");
  });
});

it("classifies the instruction rather than complexity words inside file mentions", () => {
  for (const query of [
    '显示 @"项目/安全 设计.md"',
    "list @src/debug.ts",
    "显示 @安全设计.md",
    "show @docs/refactor.md @docs/refactor.md",
  ]) {
    expect(routeModel({ ...base, query }).model).toBe(base.fastModel);
  }
  for (const query of [
    '分析 @"项目/设计.md"',
    "debug @foo.ts",
    'show @a.ts @b.ts @"测试 说明.md"',
    "显示 @a.md，分析安全隐患",
    "评估 @a.md",
  ]) {
    expect(routeModel({ ...base, query }).model).toBe(base.qualityModel);
    expect(routeModel({ ...base, query, lockedModel: "mine" }).model).toBe("mine");
  }
});

it("distinguishes inline file references from a complex instruction", () => {
  expect(classifyTaskComplexity({ query: "查看 `src/security/DebugPanel.ts`" })).toBe("simple");
  expect(classifyTaskComplexity({ query: "查看 `a.ts` `b.ts` `c.ts`" })).toBe("complex");
});

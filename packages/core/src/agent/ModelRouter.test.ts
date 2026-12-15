import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import { classifyTaskComplexity, routeModel } from "./ModelRouter.js";

const base = {
  defaultModel: "deepseek-flash",
  fastModel: "deepseek-flash",
  qualityModel: "deepseek-v4-pro",
};

describe("routeModel", () => {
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

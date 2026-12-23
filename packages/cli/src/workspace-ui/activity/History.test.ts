import { describe, expect, it } from "../../../../../scripts/testing/support.mjs";
import { activityPolicy, activityScrollDelta, bindToolHistory } from "./History.js";

describe("activity access details", () => {
  it("keeps permission policy separate from success or failure", () => {
    expect(activityPolicy("network", "ask", (_, zh) => zh)).toBe("网络访问 · 需确认");
    expect(activityPolicy("write", "deny", (_, __, tw) => tw)).toBe("寫入 · 禁止");
    expect(activityPolicy("execute", "allow", en => en)).toBe("Execute · Allowed");
  });
  it("preserves unrecognized historical labels and skips missing fields", () => {
    expect(activityPolicy("archived", "", en => en)).toBe("archived");
    expect(activityPolicy("", "", en => en)).toBe("");
  });
});

describe("activity disclosure position", () => {
  it("leaves visible records still and reveals a clipped footer", () => {
    expect(activityScrollDelta(80, 270, 290)).toBe(0);
    expect(activityScrollDelta(120, 325, 290)).toBe(47);
  });
  it("keeps the heading reachable even if the full section cannot fit", () => {
    expect(activityScrollDelta(245, 850, 290)).toBe(233);
    expect(activityScrollDelta(0, 340, 290)).toBe(0);
    expect(activityScrollDelta(-10, 50, 290)).toBe(-22);
  });
});

it("leaves unchanged details mounted, but refreshes status and replaces cleared sessions", () => {
  let draws = 0;
  const container = { firstChild: {} } as HTMLElement;
  const render = bindToolHistory(() => {
    draws++;
  });
  const item = {
    id: "video",
    name: "generate_video",
    risk: "network",
    decision: "ask",
    status: "pending" as const,
    startedAt: "2026-12-21T08:00:00Z",
  };
  const update = (status: "success" | "pending") =>
    render(
      container,
      container,
      [{ ...item, status }],
      { noToolCalls: "", done: "", running: "", error: "" },
      en => en,
      name => name,
      activityPolicy,
    );
  update("pending");
  update("pending");
  expect(draws).toBe(1);
  update("success");
  expect(draws).toBe(2);
  Object.assign(container, { firstChild: null });
  update("success");
  expect(draws).toBe(3);
});

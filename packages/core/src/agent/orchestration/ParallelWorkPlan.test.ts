import { describe, expect, it } from "../../../../../scripts/testing/support.mjs";
import { ParallelWorkPlanSchema, parseParallelWorkPlan } from "./ParallelWorkPlan.js";

describe("parallel work plans", () => {
  it("parses fenced planner JSON and normalizes portable scopes", () => {
    const plan = parseParallelWorkPlan(`Plan follows:
\`\`\`json
{"summary":"Split UI and server work.","tasks":[{"id":"server","task":"Update API","scopes":["packages\\cli\\src\\runtime"]},{"id":"ui","task":"Update styles","scopes":["packages/cli/src/runtime/webui"]}]}
\`\`\``);

    // A parent and child scope overlap, so an unsafe parallel plan is refused.
    expect(plan).toBeUndefined();
  });

  it("validates explicit dependencies, rejecting unknown shapes, missing or cyclic prerequisites", () => {
    const tasks = [
      { id: "api", task: "Add API", scopes: ["src"] },
      { id: "client", task: "Consume API", scopes: ["ui"] },
    ];
    const plan = { summary: "Update in order", tasks };
    expect(() =>
      parseParallelWorkPlan(
        JSON.stringify({ ...plan, dependencies: { client: ["missing"] } }),
        "dispatch",
      )
    ).toThrow("Invalid writer dependencies");
    expect(parseParallelWorkPlan("Old text plan", "dispatch")).toBeUndefined();
    expect(() =>
      parseParallelWorkPlan(
        JSON.stringify({ ...plan, tasks: [tasks[0], { ...tasks[1], scopes: ["src"] }] }),
        "dispatch",
      )
    ).toThrow("No writers");
    expect(() => parseParallelWorkPlan('{"tasks":[', "dispatch")).toThrow("No writers");
    expect(parseParallelWorkPlan(JSON.stringify({ ...plan, dependencies: { client: ["api"] } })))
      .toBeUndefined();
    expect(
      parseParallelWorkPlan(
        JSON.stringify({ ...plan, tasks: [tasks[0], { ...tasks[1], dependsOn: ["api"] }] }),
      )?.tasks[1].dependsOn,
    ).toEqual(["api"]);
    for (
      const edges of [[["missing"], []], [["api"], []], [["client"], ["api"]], [[], ["api", "api"]]]
    ) {
      expect(
        ParallelWorkPlanSchema.safeParse({
          ...plan,
          tasks: tasks.map((task, i) => ({ ...task, dependsOn: edges[i] })),
        }).success,
      ).toBe(false);
    }
  });

  it("never dispatches a partial, ambiguous or empty structured plan as prose", () => {
    const valid = '{"summary":"work","tasks":[{"id":"api","task":"Update","scopes":["src"]}]}';
    const fence = "```json\n" + valid + "\n```";
    expect(parseParallelWorkPlan(fence, "dispatch")?.tasks[0].id).toBe("api");
    for (const input of [
      " ",
      "{}",
      "{tasks: []}",
      '{"summary":"unfinished"}',
      "[" + valid + "]",
      fence + "\n" + fence,
      valid + " trailing text",
      "```json\n" + valid,
    ]) expect(() => parseParallelWorkPlan(input, "dispatch")).toThrow("No writers");
  });

  it("accepts independent writer scopes", () => {
    expect(
      parseParallelWorkPlan(
        JSON.stringify({
          summary: "Split implementation and docs.",
          tasks: [
            { id: "runtime", task: "Implement runtime", scopes: ["src"] },
            { id: "docs", task: "Update docs", scopes: ["docs"] },
          ],
        }),
      ),
    ).toEqual({
      summary: "Split implementation and docs.",
      tasks: [
        { id: "runtime", task: "Implement runtime", scopes: ["src"] },
        { id: "docs", task: "Update docs", scopes: ["docs"] },
      ],
    });
  });

  it("rejects duplicate ids, workspace-wide writers, and malformed JSON", () => {
    expect(
      ParallelWorkPlanSchema.safeParse({
        summary: "unsafe",
        tasks: [
          { id: "same", task: "one", scopes: ["*"] },
          { id: "same", task: "two", scopes: ["docs"] },
        ],
      }).success,
    ).toBe(false);
    expect(parseParallelWorkPlan("not json")).toBeUndefined();
  });

  it("retains a single workspace-wide task for safe fallback", () => {
    expect(
      parseParallelWorkPlan(
        '{"summary":"Coupled change","tasks":[{"id":"implementation","task":"Implement everything together","scopes":["workspace"]}]}',
      ),
    ).toEqual({
      summary: "Coupled change",
      tasks: [
        {
          id: "implementation",
          task: "Implement everything together",
          scopes: ["*"],
        },
      ],
    });
  });
});

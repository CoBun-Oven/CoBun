import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import type { CoBunMessage } from "@cobun-oven/model-providers";
import { ReadCycleGuard, projectAgentHistory, recentReadPaths } from "./ReadProgress.js";

const text = "project evidence ".repeat(500);
const call = { id: "read", name: "read_file", arguments: '{"path":"a"}' };
function exchange(
  id: string,
  body = text,
  name = call.name,
  args = call.arguments,
): CoBunMessage[] {
  const createdAt = new Date().toISOString();
  return [
    {
      id: "a" + id,
      createdAt,
      role: "assistant",
      content: [{ type: "tool_call", toolCall: { id, name, arguments: args } }],
    },
    {
      id: "t" + id,
      createdAt,
      role: "tool",
      content: [{ type: "tool_result", toolResult: { name, toolCallId: id, content: body } }],
    },
  ];
}

describe("read evidence", () => {
  it("recognizes equivalent pages in mixed batches but preserves changed or clipped results", () => {
    const a = exchange("3", "facts", "read_file", '{"startLine":1,"path":"a"}');
    const b = exchange("4", "hits", "grep", '{"query":"x"}');
    const batch = a.map((message, i) => ({
      ...message,
      content: [...b[i].content, ...message.content],
    }));
    const history = [
      ...exchange("1", "facts"),
      ...exchange("2", "hits", "grep", '{"query":"x"}'),
      ...batch,
    ];
    const prompt = JSON.stringify(projectAgentHistory(history));
    expect(prompt).toContain("No new evidence");
    expect(prompt).toContain("Fresh read unchanged");
    expect(JSON.stringify(history)).not.toContain("No new evidence");
    expect(JSON.stringify(projectAgentHistory([...exchange("1", "changed"), ...history.slice(2)])))
      .not.toContain("No new evidence");
    const clipped = text + "[truncated by read_file]";
    const pages = [...exchange("1", clipped), ...exchange("2", clipped)];
    expect(projectAgentHistory(pages)).toEqual(pages);
  });
  it("only shows the remaining budget on the latest file operation", () => {
    const history = [...exchange("1", "unchanged"), ...exchange("2", "unchanged")];
    expect(JSON.stringify(projectAgentHistory(history, undefined, 2)[3])).toContain(
      "3 model replies left",
    );
    const edited = [...history, ...exchange("3", "new", "write_file")];
    const request = projectAgentHistory(edited, undefined, 1);
    expect(JSON.stringify(request.at(-1))).toContain("2 model replies left");
    expect(JSON.stringify(request.slice(0, -1))).not.toContain("Run budget");
    expect(JSON.stringify(edited)).not.toContain("Run budget");
    expect(JSON.stringify(history)).not.toContain("Run budget");
    expect(JSON.stringify(projectAgentHistory(exchange("fresh", "new"), undefined, 0))).toContain(
      "Last reply before pause",
    );
    expect(JSON.stringify(projectAgentHistory(history, undefined, 8))).not.toContain("Run budget");
    expect(JSON.stringify(projectAgentHistory(history, undefined, 1).slice(0, 3))).not.toContain(
      "Run budget",
    );
  });
  it("distinguishes new outputs from successful writes without assuming a failed batch succeeded", () => {
    const prompt = (messages: CoBunMessage[]) =>
      JSON.stringify(projectAgentHistory(messages, undefined, 2));
    const read = exchange("a", "initial");
    const write = exchange("b", "Created b", "write_file");
    expect(prompt(read)).toContain("Skip reads for new outputs");
    expect(prompt(write)).toContain("Do not repeat successful writes");
    const result = write[1].content[0];
    if (result.type !== "tool_result") throw Error("missing result");
    result.toolResult.isError = true;
    expect(prompt(write)).not.toContain("Do not repeat successful writes");
    expect(prompt(write)).toContain("On conflict");
    expect(JSON.stringify(read)).not.toContain("Skip reads");
  });
  it("distinguishes new files in a batch and never treats partial reads as a complete stage", () => {
    const [calls, results] = exchange("a", "first");
    const [other, more] = exchange("b", "second");
    calls.content.push(...other.content);
    results.content.push(...more.content);
    const batch = [calls, results];
    const reminder = () => JSON.stringify(projectAgentHistory(batch, undefined, 3));
    expect(reminder()).toContain("intent=create");
    expect(reminder()).toContain("expectedHash");
    const first = results.content[0];
    if (first.type !== "tool_result") throw Error("missing read result");
    first.toolResult.content = "[truncated by read_file]";
    expect(reminder()).not.toContain("intent=create");
    expect(JSON.stringify(projectAgentHistory(batch, undefined, 0, true))).not.toContain(
      "complete authorized stage action",
    );
  });
  it("does not sacrifice the last authorized stage action to a status report", () => {
    for (const name of ["read_file", "update_plan"]) {
      const history = exchange("first", "ok", name);
      const request = projectAgentHistory(history, undefined, 0, true);
      expect(JSON.stringify(request)).toContain("complete authorized stage action");
      expect(JSON.stringify(request)).not.toContain("Report actual progress");
      expect(JSON.stringify(projectAgentHistory(history, undefined, 1, true))).not.toContain(
        "reserve one reply",
      );
      expect(JSON.stringify(history)).not.toContain("Run budget");
    }
    const failed = exchange("fail", "wrong target", "write_file");
    const tail = failed[1].content[0];
    if (tail.type !== "tool_result") throw Error("missing result");
    tail.toolResult.isError = true;
    expect(JSON.stringify(projectAgentHistory(failed, undefined, 0, true))).not.toContain(
      "complete authorized stage action",
    );
    expect(
      JSON.stringify(
        projectAgentHistory(exchange("ok", "Created", "write_file"), undefined, 0, true),
      ),
    ).toContain("Report actual progress");
  });
  it("preserves conflicts and never turns an uncertain execution into advice to retry", () => {
    const history = exchange("edit", "File changed on disk", "edit_file");
    const tail = history[1].content[0];
    if (tail.type !== "tool_result") throw Error("missing edit");
    tail.toolResult.isError = true;
    const projected = projectAgentHistory(history, undefined, 2);
    expect(JSON.stringify(projected)).toContain("On conflict");
    expect(JSON.stringify(projected)).toContain("File changed on disk");
    expect(tail.toolResult.content).toBe("File changed on disk");
    tail.toolResult.recovery = "execution_unknown";
    expect(projectAgentHistory(history, undefined, 2)).toEqual(history);
    expect(JSON.stringify(projectAgentHistory(exchange("other", "ok", "bash"), undefined, 2))).not
      .toContain("Run budget");
  });
  it("keeps small exact content in view and only nudges after an unchanged fresh read", () => {
    const history = [
      ...exchange("1", "price 12"),
      ...exchange("2", "price 12"),
      ...exchange("3", "price 15"),
    ];
    const result = projectAgentHistory(history);
    expect(JSON.stringify(result[3])).toContain("Fresh read unchanged");
    expect(JSON.stringify(result[3])).toContain("price 12");
    expect(result[5]).toEqual(history[5]);
    expect(JSON.stringify(history)).not.toContain("Fresh read");
  });
  it("reuses complete symbol evidence only while the workspace is unchanged", () => {
    for (const tool of ["search_symbols", "find_symbol_references"]) {
      const history = [
        ...exchange("a", text, tool),
        ...exchange("b", text, tool),
        ...exchange("c", "ok", "apply_patch"),
        ...exchange("d", text, tool),
      ];
      const projected = projectAgentHistory(history);
      expect(JSON.stringify(projected[3])).toContain("Fresh read");
      expect(projected[7]).toEqual(history[7]);
    }
  });
  it("projects duplicates without changing the prefix, original results or tool IDs", () => {
    const history = [
      ...exchange("1"),
      ...exchange("2"),
      ...exchange("3", text + "\n\n[Loop guard] stop"),
    ];
    const saved = structuredClone(history);
    const projected = projectAgentHistory(history);
    expect(history).toEqual(saved);
    expect(projected.slice(0, 2)).toEqual(history.slice(0, 2));
    expect(JSON.stringify(projected).length).toBeLessThan(JSON.stringify(history).length / 2);
    expect(projected[3].content[0]).toMatchObject({
      toolResult: { toolCallId: "2", content: expect.stringContaining("Fresh read") },
    });
    expect(JSON.stringify(projected[5])).toContain("[Loop guard] stop");
    expect(projectAgentHistory(history.slice(2))[1]).toEqual(history[3]);
  });

  it("never substitutes changed, failed, recovered or differently scoped results", () => {
    const failed = exchange("5");
    const block = failed[1].content[0];
    if (block.type === "tool_result") block.toolResult.isError = true;
    const recovered = exchange("7");
    const result = recovered[1].content[0];
    if (result.type === "tool_result") result.toolResult.recovery = "execution_unknown";
    for (const variant of [
      exchange("2", text + " changed"),
      exchange("3", text, "read_file", '{"path":"b"}'),
      [...exchange("4", "ok", "edit_file"), ...exchange("6")],
      failed,
      recovered,
      [
        { id: "new", role: "user" as const, content: [], createdAt: new Date().toISOString() },
        ...exchange("8"),
      ],
    ]) {
      const history = [...exchange("1"), ...variant];
      expect(projectAgentHistory(history)).toEqual(history);
    }
  });

  it("counts complete batches, recognizes alternating probes, and resets at mutations", () => {
    const guard = new ReadCycleGuard();
    const batch = (key: string) => {
      guard.begin([call, call]);
      guard.observe(key, text);
      return guard.observe("b", text);
    };
    for (let i = 0; i < 14; i++) batch(i % 2 ? "a" : "b");
    expect(guard.pauseReason).toBeUndefined();
    batch("b");
    batch("a");
    expect(guard.pauseReason).toContain("Paused");
    guard.begin([{ ...call, name: "write_file" }]);
    expect(guard.pauseReason).toBeUndefined();
    for (let i = 0; i < 60; i++) batch(String(i));
    expect(guard.pauseReason).toBeUndefined();
  });
});

it("uses only matched successful reads in this task, even with reused IDs and steering", () => {
  const user: CoBunMessage = { id: "new", role: "user", content: [], createdAt: "" };
  const read = (path: string) => exchange("same", "body", "read_file", JSON.stringify({ path }));
  const failed = read("failed");
  const recovered = read("recovered");
  const error = failed[1].content[0];
  if (error.type === "tool_result") error.toolResult.isError = true;
  const unknown = recovered[1].content[0];
  if (unknown.type === "tool_result") unknown.toolResult.recovery = "execution_unknown";
  const history = [
    ...read("previous"),
    user,
    ...read("current"),
    ...read("current"),
    { ...user, id: "steer", metadata: { kind: "mid_turn_interjection" } },
    ...failed,
    ...recovered,
    ...read("../outside"),
    ...read("skill://abc/file"),
    ...exchange("same", "body", "read_file", "{"),
    read("unmatched")[0],
    exchange("other")[1],
    ...read("later"),
  ];
  expect(recentReadPaths(history, process.cwd())).toEqual(["later", "current"]);
  expect(recentReadPaths([...history, user], process.cwd())).toEqual([]);
  const many = Array.from({ length: 12 }, (_, i) => read("file" + i)).flat();
  expect(recentReadPaths(many, process.cwd())).toEqual([
    "file11",
    "file10",
    "file9",
    "file8",
    "file7",
    "file6",
    "file5",
    "file4",
  ]);
});

it("changing a preference keeps earlier tasks intact and never makes it a new instruction", () => {
  const task: CoBunMessage = {
    id: "task",
    role: "user",
    createdAt: "",
    content: [{ type: "text", text: "fix" }],
  };
  const steer = { ...task, id: "correct", metadata: { kind: "mid_turn_interjection" } };
  const history = [{ ...task, id: "previous" }, ...exchange("read"), task, steer];
  const projected = projectAgentHistory(history, "current rule");
  expect(projected.slice(0, 3)).toEqual(history.slice(0, 3));
  expect(projected[3].content).toEqual([{ type: "text", text: "current rule" }, ...task.content]);
  expect(projected[4]).toEqual(steer);
  expect(JSON.stringify(history)).not.toContain("current rule");
  expect(JSON.stringify(projectAgentHistory(exchange("call"), "unused"))).not.toContain("unused");
});

it("reuses equivalent search results despite argument order without masking scope changes", () => {
  for (
    const [name, args] of [
      ["grep", { pattern: "foo", path: "src" }],
      ["list_files", { depth: 2, path: "src" }],
      ["glob", { pattern: "*.ts", path: "src" }],
    ] as const
  ) {
    const history = [
      ...exchange("1", text, name, JSON.stringify(args)),
      ...exchange(
        "2",
        text,
        name,
        JSON.stringify(Object.fromEntries(Object.entries(args).reverse())),
      ),
      ...exchange("3", text, name, JSON.stringify({ ...args, path: "lib" })),
    ];
    const view = projectAgentHistory(history);
    expect(view.slice(0, 2)).toEqual(history.slice(0, 2));
    expect(JSON.stringify(view[3])).toContain("Fresh read returned");
    expect(view[5]).toEqual(history[5]);
    expect(JSON.stringify(history[3])).toContain(text);
  }
});

it("recognizes trimmed symbol queries only with the same complete output", () => {
  for (const [name, field] of [["search_symbols", "query"], ["find_symbol_references", "symbol"]]) {
    const history = [" Name ", "Name", "Other"].flatMap((value, i) =>
      exchange(String(i), text, name, JSON.stringify({ [field]: value }))
    );
    const view = projectAgentHistory(history);
    expect(JSON.stringify(view[3])).toContain("Fresh read returned");
    expect(view[5]).toEqual(history[5]);
  }
});

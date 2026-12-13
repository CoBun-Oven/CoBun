import { it } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import type { CoBunMessage } from "@cobun-oven/model-providers";
import {
  ApplyPatchTool,
  BashTool,
  EditFileTool,
  WriteFileTool,
  type CoBunTool,
} from "@cobun-oven/tools";
import { join, resolve } from "node:path";
import { createInterruptedToolReplayGuard, preserveToolRecovery } from "./InterruptedToolReplay.js";
import { projectInterruptedReplies } from "./MessageBuilder.js";

const tool: CoBunTool = {
  name: "bash",
  description: "fixture",
  risk: "execute",
  inputSchema: z.object({ command: z.string(), mode: z.literal("local").default("local") }),
  async execute() {
    return { ok: true };
  },
};
const current = { command: "append", mode: "local" };
const prompt: CoBunMessage = {
  role: "user",
  id: "user-1",
  createdAt: new Date().toISOString(),
  content: [{ type: "text", text: "test" }],
};
const call = { id: "call-1", name: tool.name, arguments: '{"command":"append"}' };
const assistant: CoBunMessage = {
  ...prompt,
  role: "assistant",
  id: "assistant",
  content: [{ type: "tool_call", toolCall: call }],
};
const result: CoBunMessage = {
  ...prompt,
  role: "tool",
  id: "result",
  content: [{
    type: "tool_result",
    toolResult: {
      toolCallId: call.id,
      name: call.name,
      content: "unknown",
      isError: true,
      recovery: "execution_unknown",
    },
  }],
};
for (const available of [false, true])
  it(
    "restores equivalent tool arguments after repeated compaction, schema initially available: "
      + available,
    () => {
      const small = [structuredClone(prompt)];
      preserveToolRecovery(
        [prompt, assistant, result],
        small,
        0,
        available ? () => tool : undefined,
      );
      const again = structuredClone(small);
      preserveToolRecovery(small, again, 0);
      assert.deepEqual(again, small);
      assert.equal(JSON.stringify(small).includes("append"), !available);
      assert.equal(
        JSON.stringify(projectInterruptedReplies(small)).includes("toolRecovery"),
        false,
      );
      const guard = createInterruptedToolReplayGuard(again, prompt.id);
      assert.match(guard.check(tool, current, current)!, /already attempted/);
      assert.equal(
        guard.check(tool, { command: "another" }, { command: "another", mode: "local" }),
        undefined,
      );
      assert.equal(
        createInterruptedToolReplayGuard([...again, { ...prompt, id: "user-2" }], "user-2").check(
          tool,
          current,
          current,
        ),
        undefined,
      );
    },
  );

it("moves legacy steering receipts to the task root without crossing into another task", () => {
  const steering: CoBunMessage = {
    ...prompt,
    id: "steer",
    metadata: { kind: "mid_turn_interjection" },
  };
  const legacy = [structuredClone(steering)];
  preserveToolRecovery([steering, assistant, result], legacy, 0, () => tool);
  const source = [prompt, ...legacy];
  const check = (history: CoBunMessage[], id = prompt.id) =>
    createInterruptedToolReplayGuard(history, id).check(tool, current, current);
  assert.match(check(source)!, /already attempted/);
  const compact = structuredClone(source);
  preserveToolRecovery(source, compact, 0);
  assert.ok(source[1].metadata?.toolRecovery);
  assert.deepEqual(compact[0].metadata?.toolRecovery, source[1].metadata?.toolRecovery);
  assert.equal(compact[1].metadata?.toolRecovery, undefined);
  assert.match(check(compact)!, /already attempted/);
  const next = { ...prompt, id: "user-2" };
  assert.equal(check([...compact, next], next.id), undefined);
  assert.equal(check([prompt, next, ...legacy]), undefined);
  assert.match(check([prompt, steering, assistant, result])!, /already attempted/);
});

it("discharges an archived background launch only when its recorded task has a known outcome", () => {
  const running: CoBunMessage = {
    ...result,
    content: [{
      type: "tool_result",
      toolResult: {
        toolCallId: call.id,
        name: call.name,
        content: JSON.stringify({ status: "running", taskId: "bg-one" }),
      },
    }],
  };
  const compact = [structuredClone(prompt)];
  preserveToolRecovery([prompt, assistant, running], compact, 0, () => tool);
  assert.match(
    createInterruptedToolReplayGuard(compact, prompt.id).check(tool, current, current)!,
    /already attempted/,
  );
  const otherLaunch = structuredClone(running);
  for (const block of otherLaunch.content) {
    if (block.type === "tool_result")
      block.toolResult.content = JSON.stringify({ status: "running", taskId: "bg-two" });
  }
  const both = [structuredClone(prompt)];
  preserveToolRecovery([...compact, assistant, otherLaunch], both, 0, () => tool);
  for (const finished of ["bg-one", "bg-two"]) {
    const guard = createInterruptedToolReplayGuard(both, prompt.id, new Set([finished]));
    assert.match(guard.check(tool, current, current)!, /already attempted/);
  }
  assert.match(
    createInterruptedToolReplayGuard(compact, prompt.id, new Set()).check(tool, current, current)!,
    /already attempted/,
  );
  assert.equal(
    createInterruptedToolReplayGuard(compact, prompt.id, new Set(["bg-one"])).check(
      tool,
      current,
      current,
    ),
    undefined,
  );
});

it("permits a pure read retry and protects a read that can launch another hook", () => {
  const guard = createInterruptedToolReplayGuard([prompt, assistant, result], prompt.id);
  const readTool = { ...tool, risk: "read" as const };
  assert.equal(guard.check(readTool, current, current), undefined);
  assert.match(guard.check(readTool, current, current, () => true)!, /already attempted/);
});

it("does not attribute a later instruction's interrupted tool to an earlier user", () => {
  const history = [prompt, { ...prompt, id: "user-2" }, assistant, result];
  assert.equal(
    createInterruptedToolReplayGuard(history, prompt.id).check(tool, current, current),
    undefined,
  );
});

const workspaceRoot = resolve("recovery-workspace");
it("combines legacy and live evidence for the same command across compaction and late discovery", () => {
  const shell = new BashTool();
  const legacy = [structuredClone(prompt)];
  preserveToolRecovery([prompt, assistant, result], legacy, 0, () => tool);
  const candidate = { command: "append", timeoutMs: 5000 };
  const live = [...legacy, assistant, result];
  const restored = createInterruptedToolReplayGuard(live, prompt.id, undefined, workspaceRoot);
  assert.match(restored.check(shell, candidate, candidate)!, /already attempted/);

  const remembered = createInterruptedToolReplayGuard(legacy, prompt.id, undefined, workspaceRoot);
  assert.equal(remembered.check(shell, candidate, candidate), undefined);
  remembered.remember(call);
  assert.match(remembered.check(shell, candidate, candidate)!, /already attempted/);

  const rich = [structuredClone(prompt)];
  preserveToolRecovery([prompt, assistant, result], rich, 0, () => shell, workspaceRoot);
  const compact = [structuredClone(prompt)];
  preserveToolRecovery([...rich, assistant, result], compact, 0);
  assert.deepEqual(compact, rich);
});

const patch = (path: string, to: string, suffix: string) =>
  [
    "*** Begin Patch",
    "*** Update File: " + path,
    "*** Move to: " + to,
    "@@",
    "-old",
    "+" + suffix,
    "*** End Patch",
  ].join("\n");
const operations: Array<{
  tool: CoBunTool;
  original: Record<string, unknown>;
  equivalent: Record<string, unknown>;
  distinct: Record<string, unknown>[];
}> = [
  {
    tool: new BashTool(),
    original: { command: "node work.cjs", background: true },
    equivalent: { command: "node work.cjs", timeoutMs: 1500, background: false },
    distinct: [{ command: "node inspect.cjs" }],
  },
  {
    tool: new WriteFileTool(),
    original: { path: "./example", content: "a\r\n", expectedHash: "AB".repeat(32) },
    equivalent: {
      path: join(workspaceRoot, "example"),
      content: "a\r\n",
      expectedHash: "ab".repeat(32),
      intent: "upsert",
    },
    distinct: [
      { path: "other" },
      { content: "a\n" },
      { expectedHash: "00".repeat(32) },
      { intent: "create" },
    ],
  },
  {
    tool: new EditFileTool(),
    original: { path: "src/./example", oldText: "a\r\nb", newText: "c\r\nd" },
    equivalent: {
      path: join(workspaceRoot, "src", "example"),
      oldText: "a\nb",
      newText: "c\nd",
      replaceAll: false,
    },
    distinct: [{ path: "other" }, { oldText: "A" }, { newText: "C" }, { replaceAll: true }],
  },
  {
    tool: new ApplyPatchTool(),
    original: { patch: patch("./one", "./two", "new") },
    equivalent: { patch: patch(join(workspaceRoot, "one"), "two", "new").replaceAll("\n", "\r\n") },
    distinct: [
      { patch: patch("other", "two", "new") },
      { patch: patch("one", "other", "new") },
      { patch: patch("one", "two", "newer") },
    ],
  },
];
for (const { tool: testedTool, original, equivalent, distinct } of operations) {
  it("restores " + testedTool.name + " identity from live history and compacted sessions", () => {
    const proposal: CoBunMessage = {
      ...assistant,
      content: [{
        type: "tool_call",
        toolCall: {
          id: call.id,
          name: testedTool.name,
          arguments: JSON.stringify(original),
        },
      }],
    };
    const interrupted: CoBunMessage = {
      ...result,
      content: [{
        type: "tool_result",
        toolResult: {
          toolCallId: call.id,
          name: testedTool.name,
          content: "unknown",
          recovery: "execution_unknown",
          isError: true,
        },
      }],
    };
    const live = [prompt, proposal, interrupted];
    const archived = [structuredClone(prompt)];
    preserveToolRecovery(live, archived, 0, () => testedTool, workspaceRoot);
    assert.match(JSON.stringify(archived[0].metadata?.toolRecovery), /"effect":"[a-f0-9]{64}"/);
    assert.doesNotMatch(JSON.stringify(archived[0].metadata?.toolRecovery), /"arguments"/);
    const offline = [structuredClone(prompt)];
    preserveToolRecovery(live, offline, 0);
    for (const history of [live, archived, offline]) {
      const guard = createInterruptedToolReplayGuard(history, prompt.id, undefined, workspaceRoot);
      assert.match(
        guard.check(testedTool, equivalent, testedTool.inputSchema.parse(equivalent))!,
        /already attempted/,
      );
      for (const change of distinct) {
        const candidate = { ...equivalent, ...change };
        assert.equal(
          guard.check(testedTool, candidate, testedTool.inputSchema.parse(candidate)),
          undefined,
        );
      }
    }
  });
}

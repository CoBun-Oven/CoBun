import { createAgentLoopFixture } from "../test-support/AgentLoopFixture.js";
import {
  afterEach,
  describe,
  expect,
  it,
  mockTools as vi,
} from "../../../../scripts/testing/support.mjs";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { DEFAULT_CONFIG, ManagedPolicySchema } from "@cobun-oven/config";
import type {
  ModelProvider,
  ModelEvent,
  ModelChatInput,
  CoBunToolCall,
} from "@cobun-oven/model-providers";
import { ApplyPatchTool, ToolRegistry } from "@cobun-oven/tools";
import { SessionManager, SessionStore } from "@cobun-oven/session";
import { TASK_STATE_DELTA_MESSAGE_KIND } from "./MessageBuilder.js";
import { eventBus } from "../events/EventBus.js";
import type { StepRunner } from "./StepRunner.js";
import { createInterruptedToolReplayGuard } from "./InterruptedToolReplay.js";

const workspaces: string[] = [];
const agentLoops = createAgentLoopFixture();

afterEach(async () => {
  await agentLoops.dispose();
  for (const cwd of workspaces.splice(0))
    rmSync(cwd, { recursive: true, force: true });
});

function fixture(
  calls: CoBunToolCall[],
  registry: ToolRegistry,
  budgetLimit = 10,
  stageOutputs?: readonly string[],
) {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-durability-"));
  workspaces.push(cwd);
  const config = structuredClone(DEFAULT_CONFIG);
  config.tools.mcp.enabled = false;
  config.mcpServers = {};
  config.hooks = {};
  config.context.autoCompact = false;
  config.budgetLimit = budgetLimit;
  config.pricing = {};
  let requestCount = 0;
  const chat = vi.fn(async function*(_input: ModelChatInput): AsyncIterable<ModelEvent> {
    if (++requestCount > 1 || !calls.length) {
      yield { type: "text_delta", text: "Finished inspection." };
      yield { type: "done" };
      return;
    }
    for (const toolCall of calls) yield { type: "tool_call", toolCall };
    yield { type: "done" };
  });
  const provider: ModelProvider = {
    id: "fixture",
    type: "openai-compatible",
    capabilities: {
      streaming: true,
      toolCalls: true,
      jsonMode: false,
      thinking: false,
      vision: false,
      promptCaching: false,
    },
    chat,
  };
  const interaction = {
    askApproval: vi.fn(async () => true),
    showText: vi.fn(),
    showDiff: vi.fn(),
  };
  const loop = agentLoops.initialize(
    cwd,
    config,
    provider,
    "inspect the project",
    interaction,
    { toolRegistry: registry, disableMcp: true, stageOutputs },
  );
  return { cwd, config, loop, chat, interaction };
}

describe("agent durable tool boundary", () => {
  it("keeps a model's same-turn extra writes behind the stage boundary", async () => {
    const registry = new ToolRegistry();
    const written: string[] = [];
    const schema = z.object({ path: z.string(), content: z.string() });
    registry.register({
      name: "write_file",
      risk: "write",
      description: "write",
      inputSchema: schema,
      execute: async args => {
        written.push(schema.parse(args).path);
        return { ok: true };
      },
    });
    const { loop, interaction } = fixture(
      ["ledger.json", "totals.json"].map((path, i) => ({
        id: "w" + i,
        name: "write_file",
        arguments: JSON.stringify({ path, content: "[]" }),
      })),
      registry,
      10,
      ["ledger.json"],
    );
    loop.setUserInteraction({
      ...interaction,
      reviewFileChange: async () => true,
      askToolApproval: async () => true,
    });
    try {
      await loop.run();
      expect(written).toEqual(["ledger.json"]);
    } finally {
      await loop.dispose();
    }
  });

  it("carries revocation through the AgentLoop parallel dispatch adapter", async () => {
    const registry = new ToolRegistry();
    const execute = vi.fn(async () => ({ ok: true, data: "ok" }));
    registry.register({
      name: "read_file",
      description: "read fixture",
      risk: "read",
      inputSchema: z.object({ path: z.string() }),
      execution: {
        version: 2,
        readOnly: true,
        idempotent: true,
        cancellation: "cooperative",
        concurrency: "parallel",
        outputSchema: z.string(),
      },
      execute,
    });
    const { loop, config } = fixture(
      ["one", "two"].map(id => ({
        id,
        name: "read_file",
        arguments: JSON.stringify({ path: id }),
      })),
      registry,
    );
    config.permissions.mode = "normal";
    const revoke = () => {
      config.permissions.allowRead = false;
    };
    eventBus.once("tool_proposal", revoke);
    try {
      await loop.run();
      expect(execute).not.toHaveBeenCalled();
      expect(JSON.stringify(loop.getHistory())).toContain("Permission changed");
    } finally {
      eventBus.off("tool_proposal", revoke);
    }
  });

  it("rechecks the policy after approval before running a write", async () => {
    const registry = new ToolRegistry();
    const execute = vi.fn(async () => ({ ok: true }));
    registry.register({
      name: "fixture_write",
      description: "Fixture",
      risk: "write",
      inputSchema: z.object({}),
      execute,
    });
    const { loop, config, interaction, chat } = fixture([{
      id: "w",
      name: "fixture_write",
      arguments: "{}",
    }], registry);
    config.permissions.mode = "normal";
    const approve = vi.fn(async () => {
      config.permissions.mode = "plan";
      return true;
    });
    loop.setUserInteraction({ ...interaction, askToolApproval: approve });
    await loop.run();
    expect(approve).toHaveBeenCalledOnce();
    expect(execute).not.toHaveBeenCalled();
    expect(JSON.stringify(chat.mock.calls[1]?.[0].messages)).toContain("Permission changed");
  });

  it.each([true, false])(
    "binds task grants to a single tool and distinguishes per-call approvals (task=%s)",
    async task => {
      const registry = new ToolRegistry();
      const execute = vi.fn(async () => ({ ok: true, data: "fixture" }));
      for (const name of ["web_search", "web_fetch"])
        registry.register({
          name,
          description: "Fixture",
          risk: "network",
          inputSchema: z.object({}),
          execute,
        });
      const { loop, config, interaction } = fixture(
        ["web_search", "web_search", "web_fetch"].map((name, index) => ({
          name,
          id: String(index),
          arguments: JSON.stringify({ query: String(index) }),
        })),
        registry,
      );
      config.permissions.mode = "normal";
      config.tools.webSearch.enabled = true;
      const approve = vi.fn(async () => true);
      loop.setUserInteraction({
        ...interaction,
        ...(task ? { askApproval: approve } : { askToolApproval: approve }),
      });
      await loop.run();
      expect(execute).toHaveBeenCalledTimes(3);
      expect(approve).toHaveBeenCalledTimes(task ? 2 : 3);
    },
  );
  it("sends and persists a task clear after the tool exchange without changing the first request", async () => {
    const registry = new ToolRegistry();
    let clearTaskState = () => {};
    registry.register({
      name: "read_file",
      description: "Read a fixture value and clear the task state",
      risk: "read",
      inputSchema: z.object({}),
      execute: async () => {
        clearTaskState();
        return { ok: true, data: "The fixture value." };
      },
    });
    const { cwd, loop, chat } = fixture([{
      id: "clear-task-state",
      name: "read_file",
      arguments: "{}",
    }], registry);
    clearTaskState = () => {
      loop.setGoal(undefined);
      loop.clearTaskPlan();
    };
    loop.setGoal("Temporary goal");
    loop.addTaskPlanItem("Temporary plan item");
    expect((await loop.run()).status).toBe("completed");
    expect(chat).toHaveBeenCalledTimes(2);

    const [[first], [second]] = chat.mock.calls;
    expect(second.messages.slice(0, first.messages.length)).toEqual(first.messages);
    expect(second.messages.at(-2)).toMatchObject({
      role: "tool",
      content: [{ type: "tool_result", toolResult: { toolCallId: "clear-task-state" } }],
    });
    const clear = second.messages.at(-1)!;
    expect(clear.metadata?.kind).toBe(TASK_STATE_DELTA_MESSAGE_KIND);
    expect(clear.content[0]).toMatchObject({
      type: "text",
      text: expect.stringContaining("No active session goal."),
    });
    expect(clear.content[0]).toMatchObject({
      text: expect.stringContaining("No active task plan."),
    });

    const sessionId = loop.getSessionId();
    await loop.dispose();
    const reloaded = new SessionStore(cwd);
    expect(reloaded.getSession(sessionId)?.goal).toBeUndefined();
    expect(reloaded.getTaskPlan(sessionId)?.items).toEqual([]);
    expect(
      reloaded.getHistory(sessionId).filter(message =>
        message.metadata?.kind === TASK_STATE_DELTA_MESSAGE_KIND
      ),
    ).toEqual([clear]);
  });

  it("rewinds a completed multi-file patch as one group through the task entry point", async () => {
    const registry = new ToolRegistry();
    registry.register(new ApplyPatchTool());
    const patch = [
      "*** Begin Patch",
      "*** Delete File: obsolete",
      "*** Add File: replacement",
      "+new",
      "*** End Patch",
    ].join("\n");
    const { cwd, loop, interaction } = fixture([{
      id: "group",
      name: "apply_patch",
      arguments: JSON.stringify({ patch }),
    }], registry);
    writeFileSync(join(cwd, "obsolete"), "original");
    loop.setUserInteraction({ ...interaction, askToolApproval: async () => true });
    await loop.run();
    expect(existsSync(join(cwd, "obsolete"))).toBe(false);
    expect(readFileSync(join(cwd, "replacement"), "utf8")).toBe("new\n");
    expect(loop.getCheckpoints().flatMap(item => item.files).sort()).toEqual([
      "obsolete",
      "replacement",
    ]);
    writeFileSync(join(cwd, "replacement"), "user saved");
    expect(await loop.rollbackLastCheckpoint()).toBe(false);
    expect(existsSync(join(cwd, "obsolete"))).toBe(false);
    expect(readFileSync(join(cwd, "replacement"), "utf8")).toBe("user saved");
    writeFileSync(join(cwd, "replacement"), "new\n");
    expect(await loop.rollbackLastCheckpoint()).toBe(true);
    expect(readFileSync(join(cwd, "obsolete"), "utf8")).toBe("original");
    expect(existsSync(join(cwd, "replacement"))).toBe(false);
    expect(loop.getCheckpoints()).toEqual([]);
  });

  it("reports failure when the completed run journal cannot be committed", async () => {
    const { loop } = fixture([], new ToolRegistry());
    const save = SessionManager.prototype.setRunState;
    const writer = vi.spyOn(SessionManager.prototype, "setRunState").mockImplementation(
      function(this: SessionManager, ...args: Parameters<SessionManager["setRunState"]>) {
        if (args[0] === "completed") throw Error("fixture journal unavailable");
        return save.apply(this, args);
      },
    );
    const terminal = vi.fn();
    eventBus.on("agent_completed", terminal);
    try {
      const outcome = await loop.run();
      expect(outcome).toMatchObject({
        status: "failed",
        error: {
          code: "execution_error",
          message: expect.stringContaining("fixture journal unavailable"),
        },
      });
      expect(terminal).toHaveBeenCalledWith(
        expect.objectContaining({ success: false, result: outcome }),
      );
    } finally {
      writer.mockRestore();
      eventBus.off("agent_completed", terminal);
    }
  });

  it("applies session budget admission to approved MCP nested sampling", async () => {
    const { loop, config, chat } = fixture([], new ToolRegistry());
    config.budgetLimit = 0;
    const host = loop as unknown as {
      createMcpInteractionHandlers(): import("@cobun-oven/mcp").MCPInteractionHandlers;
    };
    await expect(
      host.createMcpInteractionHandlers().onSampling!(
        {
          method: "sampling/createMessage",
          params: {
            messages: [
              { role: "user", content: { type: "text", text: "hello" } },
            ],
          },
        },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "budget_exceeded" });
    expect(chat).not.toHaveBeenCalled();
  });

  it("blocks stop hooks, session switches and rollback until an interrupted tool settles", async () => {
    const registry = new ToolRegistry();
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const call = { id: "slow", name: "read_file", arguments: "{}" };
    const { loop, config, cwd } = fixture([call], registry);
    config.hooks = {
      lifecycle: {
        stop: [
          {
            command: `node -e "require('node:fs').writeFileSync('late-hook.txt','unsafe')"`,
            timeoutMs: 1000,
            onFailure: "block",
          },
        ],
      },
    };
    registry.register({
      name: "read_file",
      description: "uncooperative fixture",
      risk: "read",
      inputSchema: z.object({}),
      execute: async () => {
        loop.abort("immediate");
        await pending;
        return { ok: true };
      },
    });
    try {
      expect((await loop.run()).status).toBe("aborted");
      expect(existsSync(join(cwd, "late-hook.txt"))).toBe(false);
      expect(() => loop.startNewSession("fixture", "fixture")).toThrow(
        "still executing",
      );
      expect(() => loop.resumeSession(loop.getSessionId())).toThrow(
        "still executing",
      );
      await expect(loop.rollbackLastCheckpoint()).rejects.toThrow(
        "still executing",
      );
      await expect(loop.run()).rejects.toThrow("still executing");
      finish();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(() => loop.startNewSession("fixture", "fixture")).not.toThrow();
    } finally {
      finish();
      await loop.dispose();
    }
  });

  it.each(["success", "failure", "unknown"])(
    "reconciles a write that returns after cancellation (%s) before releasing the session",
    async status => {
      const registry = new ToolRegistry();
      const args = { path: "late.txt", content: "written once" };
      const call = { id: "slow", name: "write_file", arguments: JSON.stringify(args) };
      const { loop, cwd, config, interaction } = fixture(
        [call, { ...call, id: "queued" }],
        registry,
      );
      config.permissions.mode = "normal";
      loop.setUserInteraction({ ...interaction, askToolApproval: async () => true });
      execFileSync("git", ["init", "-q"], { cwd });
      const file = join(cwd, args.path);
      writeFileSync(file, "original");
      // Start clean so the delayed write reaches cancellation instead of the dirty-file guard.
      execFileSync("git", ["add", "--", args.path], { cwd });
      execFileSync("git", [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "commit",
        "--no-verify",
        "--no-gpg-sign",
        "-qm",
        "original",
      ], { cwd });
      let finish!: () => void;
      const pending = new Promise<void>(resolve => {
        finish = resolve;
      });
      registry.register({
        name: call.name,
        description: "Write after cancellation",
        risk: "write",
        inputSchema: z.object({ path: z.string(), content: z.string() }),
        execute: async () => {
          loop.abort("immediate");
          await pending;
          writeFileSync(file, args.content);
          if (status === "unknown")
            return {
              ok: false,
              failure: { code: "outcome_unknown", message: "No receipt", retryable: false },
            };
          return status === "success"
            ? { ok: true, data: "private late payload" }
            : { ok: false, error: "private late payload" };
        },
      });
      const runner = (loop as unknown as { stepRunner: StepRunner }).stepRunner;
      try {
        const outcome = await loop.run();
        expect(outcome.status).toBe("aborted");
        const id = outcome.sessionId;
        const store = new SessionStore(cwd);
        const results = () =>
          store.getHistory(id).flatMap(m => m.content)
            .filter(b => b.type === "tool_result").map(b => b.toolResult);
        expect(results().map(r => r.recovery)).toEqual(["execution_unknown", "not_started"]);
        expect(() => loop.clearHistoryPublic()).toThrow("still executing");
        await expect(loop.compactHistoryPublic()).rejects.toThrow("still executing");
        expect(readFileSync(file, "utf8")).toBe("original");
        await loop.dispose();
        finish();
        await runner.whenIdle();
        const saved = results();
        const recovery = status === "unknown"
          ? "execution_unknown"
          : status === "success"
          ? "returned_success"
          : "returned_error";
        expect(saved.map(r => r.recovery)).toEqual([recovery, "not_started"]);
        expect(saved[0].isError).toBe(true);
        expect(saved[0].content).not.toContain("private late payload");
        expect(store.getRunJournal(id)?.state).toBe("aborted");
        expect(store.exportTrace(id).toolCalls).toMatchObject([{ id: call.id, status: "failed" }]);
        expect(store.getEvents(id).filter(e => e.type === "tool_settled_after_interruption"))
          .toMatchObject([{ payload: { toolCallId: call.id, outcome: status } }]);
        const instructionId = store.getRunJournal(id)!.instructionId!;
        expect(store.instructionChanges(id).read(instructionId)).toEqual([args.path]);
        const guard = createInterruptedToolReplayGuard(store.getHistory(id), instructionId);
        expect(guard.check(registry.get(call.name)!, args, args)).toContain("already attempted");
        expect(readFileSync(file, "utf8")).toBe(args.content);
        if (status === "success") {
          expect(loop.resumeSession(id)).toBe(true);
          expect(await loop.rollbackLastCheckpoint()).toBe(true);
          expect(readFileSync(file, "utf8")).toBe("original");
        }
      } finally {
        finish();
        await runner.whenIdle();
        await loop.dispose();
      }
    },
  );

  it("rejects an unaffordable priced request before calling the provider", async () => {
    const { loop, config, chat } = fixture([], new ToolRegistry(), 0.000001);
    for (const model of Object.values(config.models))
      config.pricing[model] = { inputCostPer1M: 100, outputCostPer1M: 100 };
    try {
      expect(await loop.run()).toMatchObject({
        status: "failed",
        error: { code: "budget_exceeded" },
      });
      expect(chat).not.toHaveBeenCalled();
    } finally {
      await loop.dispose();
    }
  });

  it.each([1, 2])(
    "rejects implementation replacement after model output for %s calls",
    async (count) => {
      const registry = new ToolRegistry();
      const execute = vi.fn(async () => ({ ok: true }));
      const original = {
        name: "read_file",
        description: "admitted fixture",
        risk: "read" as const,
        inputSchema: z.object({}),
        execution: {
          version: 2 as const,
          readOnly: true,
          idempotent: true,
          cancellation: "cooperative" as const,
          concurrency: "parallel" as const,
        },
        execute,
      };
      registry.register(original);
      const calls = Array.from({ length: count }, (_, i) => ({
        id: `replace-${i}`,
        name: "read_file",
        arguments: "{}",
      }));
      const { loop, chat, interaction } = fixture(calls, registry);
      const replacement = vi.fn(async () => ({ ok: true }));
      interaction.showText.mockImplementation((...args: unknown[]) => {
        if (String(args[0]).includes("replace-after-admission"))
          registry.register(
            { ...original, execute: replacement },
            { replace: true },
          );
      });
      let generation = 0;
      chat.mockImplementation(async function*(): AsyncIterable<ModelEvent> {
        if (++generation === 1) {
          yield { type: "text_delta", text: "replace-after-admission" };
          for (const toolCall of calls) yield { type: "tool_call", toolCall };
        } else yield { type: "text_delta", text: "Finished." };
        yield { type: "done" };
      });
      expect((await loop.run()).status).toBe("completed");
      expect(execute).not.toHaveBeenCalled();
      expect(replacement).not.toHaveBeenCalled();
      expect(JSON.stringify(loop.getHistory())).toContain(
        "changed after approval",
      );
      await loop.dispose();
    },
  );
  it.each([1, 2])(
    "rejects %s disabled tool calls before either execution path",
    async (count) => {
      const registry = new ToolRegistry();
      const execute = vi.fn(async () => ({
        ok: true,
        data: "must not execute",
      }));
      registry.register({
        name: "web_search",
        description: "disabled fixture",
        risk: "read",
        inputSchema: z.object({}),
        execution: {
          version: 2,
          readOnly: true,
          idempotent: true,
          cancellation: "cooperative",
          concurrency: "parallel",
        },
        execute,
      });
      const { loop } = fixture(
        Array.from({ length: count }, (_, index) => ({
          id: `denied-${index}`,
          name: "web_search",
          arguments: "{}",
        })),
        registry,
      );
      loop.getConfig().tools.webSearch.enabled = false;
      expect((await loop.run()).status).toBe("completed");
      expect(execute).not.toHaveBeenCalled();
      expect(JSON.stringify(loop.getHistory())).toContain(
        "not enabled for this request",
      );
      await loop.dispose();
    },
  );
  it.each([false, true])(
    "preserves completed results and closes cancelled calls (parallel=%s)",
    async (parallel) => {
      const registry = new ToolRegistry();
      let finishFirst!: () => void;
      const firstFinished = new Promise<void>((resolve) => {
        finishFirst = resolve;
      });
      const calls = ["first", "second", "third"].map((id) => ({
        id,
        name: `read_${id}`,
        arguments: "{}",
      }));
      for (const call of calls)
        registry.register({
          name: call.name,
          description: "fixture read",
          risk: "read",
          inputSchema: z.object({}),
          ...(parallel
            ? {
              execution: {
                version: 2 as const,
                readOnly: true,
                idempotent: true,
                cancellation: "cooperative" as const,
                concurrency: "parallel" as const,
              },
            }
            : {}),
          execute: async () => {
            if (call.id === "first") {
              finishFirst();
              return { ok: true, data: "completed before cancellation" };
            }
            await firstFinished;
            // Let the first boundary persist before the other call cancels the batch.
            await new Promise<void>((resolve) => setImmediate(resolve));
            if (call.id === "second") loop.abort("immediate");
            return { ok: true, data: "late success" };
          },
        });
      const setup = fixture(calls, registry);
      const loop = setup.loop;
      const outcome = await loop.run();
      // Cancellation can return before the other in-process tool settles.
      // Drain it before disposal so the workspace is safe to remove on Windows.
      await (loop as unknown as { stepRunner: StepRunner }).stepRunner.whenIdle();
      expect(outcome.status).toBe("aborted");
      await loop.dispose();
      const saved = new SessionManager(setup.cwd, setup.config.session.path).getSessionStore();
      const results = saved
        .getHistory(outcome.sessionId)
        .flatMap((message) => message.content)
        .filter((block) => block.type === "tool_result");
      expect(results).toHaveLength(3);
      expect(results[0]).toMatchObject({
        toolResult: {
          toolCallId: "first",
          content: expect.stringContaining("completed before cancellation"),
          isError: false,
        },
      });
      expect(results[1]).toMatchObject({
        toolResult: { toolCallId: "second", isError: true },
      });
      expect(saved.getRunJournal(outcome.sessionId)?.state).toBe("aborted");
      expect(saved.getEvents(outcome.sessionId).some((event) => event.type === "session_resume"))
        .toBe(false);
    },
  );

  it("persists a mixed parallel batch in call order and stops announcing work on cancellation", async () => {
    const registry = new ToolRegistry(), started: string[] = [];
    const input = z.object({ path: z.string() });
    registry.register({
      name: "read_file",
      description: "Read fixture",
      risk: "read",
      inputSchema: input,
      execution: {
        version: 2,
        readOnly: true,
        idempotent: true,
        concurrency: "parallel",
        cancellation: "cooperative",
      },
      execute: async (args, context) => {
        const { path } = input.parse(args);
        started.push(path);
        if (path === "read-1") return { ok: true, data: "saved success" };
        if (path === "read-2") return { ok: false, error: "saved failure" };
        if (path === "read-6") setImmediate(interrupt);
        await new Promise<void>(resolve =>
          context.abortSignal!.addEventListener("abort", () => resolve(), { once: true })
        );
        return { ok: false, error: "cancelled" };
      },
    });
    const ids = Array.from({ length: 7 }, (_, i) => "read-" + (i + 1));
    const setup = fixture(
      ids.map(id => ({ id, name: "read_file", arguments: JSON.stringify({ path: id }) })),
      registry,
    );
    const interrupt = () => setup.loop.abort("immediate");
    const proposals: string[] = [], results: string[] = [];
    const onProposal = (event: { toolCallId: string }) => {
      proposals.push(event.toolCallId);
    };
    const onResult = (event: { toolCallId: string }) => {
      results.push(event.toolCallId);
    };
    eventBus.on("tool_proposal", onProposal);
    eventBus.on("tool_result", onResult);
    const deadline = setTimeout(interrupt, 5000);
    try {
      const outcome = await setup.loop.run();
      expect(outcome.status).toBe("aborted");
      expect(setup.chat).toHaveBeenCalledOnce();
      expect(started).toEqual(ids.slice(0, 6));
      expect(proposals).toEqual(started);
      expect(results.sort()).toEqual(started);
      await setup.loop.dispose();
      const manager = new SessionManager(setup.cwd, setup.config.session.path);
      manager.resumeSession(outcome.sessionId);
      const blocks = manager.getHistory().flatMap(m => m.content).filter(b =>
        b.type === "tool_result"
      );
      expect(blocks.map(b => b.toolResult.toolCallId)).toEqual(ids);
      expect(blocks[0]?.toolResult).toMatchObject({ content: "saved success", isError: false });
      expect(blocks[1]?.toolResult).toMatchObject({ content: "saved failure", isError: true });
      expect(
        blocks.slice(2, 6).every(b =>
          b.toolResult.isError && /cancelled/i.test(b.toolResult.content)
        ),
      ).toBe(true);
      expect(blocks[6]?.toolResult.recovery).toBe("not_started");
      const store = manager.getSessionStore();
      expect(
        store.getEvents(outcome.sessionId).find(e => e.type === "parallel_tool_batch_interrupted")
          ?.payload,
      )
        .toMatchObject({ count: 6, requestedCount: 7, failedCount: 5, toolCallIds: started });
      expect(store.exportTrace(outcome.sessionId).toolCalls.map(c => c.id).sort()).toEqual(started);
    } finally {
      clearTimeout(deadline);
      eventBus.off("tool_proposal", onProposal);
      eventBus.off("tool_result", onResult);
    }
  });

  it("keeps the workspace reserved and the next read undispatched when a timed-out read still owns its slot", async () => {
    const registry = new ToolRegistry(), started: string[] = [];
    let releaseFirst!: () => void, releaseSiblings!: () => void;
    const first = new Promise<void>(resolve => {
      releaseFirst = resolve;
    });
    const siblings = new Promise<void>(resolve => {
      releaseSiblings = resolve;
    });
    const calls = Array.from({ length: 5 }, (_, i) => ({
      id: "call-" + i,
      name: "read_fixture_" + i,
      arguments: "{}",
    }));
    for (const [i, call] of calls.entries()) {
      registry.register({
        name: call.name,
        risk: "read",
        description: "Read fixture",
        inputSchema: z.object({}),
        execution: {
          version: 2,
          idempotent: true,
          readOnly: true,
          concurrency: "parallel",
          cancellation: "cooperative",
          timeoutMs: i === 0 ? 1000 : 10000,
        },
        execute: async () => {
          started.push(call.id);
          await (i === 0 ? first : siblings);
          return { ok: true, data: call.id };
        },
      });
    }
    const setup = fixture(calls, registry);
    const onResult = (event: { toolCallId: string }) => {
      if (event.toolCallId === calls[0]!.id) releaseSiblings();
    };
    eventBus.on("tool_result", onResult);
    try {
      const outcome = await setup.loop.run();
      expect(outcome.status).toBe("failed");
      expect(started).toEqual(calls.slice(0, 4).map(call => call.id));
      await expect(setup.loop.run()).rejects.toThrow("still executing");
      const results = setup.loop.getHistory().flatMap(m => m.content).filter(b =>
        b.type === "tool_result"
      );
      expect(results[0]?.toolResult.content).toContain("timed out");
      expect(results.slice(1, 4).every(b => !b.toolResult.isError)).toBe(true);
      expect(results[4]?.toolResult.recovery).toBe("not_started");
      releaseFirst();
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(() => setup.loop.startNewSession("fixture", "fixture")).not.toThrow();
    } finally {
      eventBus.off("tool_result", onResult);
      releaseFirst();
      releaseSiblings();
      await setup.loop.dispose();
    }
  });

  it.each(["draft.txt", "reference.txt"])(
    "applies current policy to approved edits targeting %s",
    async target => {
      const registry = new ToolRegistry();
      const executed: string[] = [];
      const schema = z.object({ path: z.string(), content: z.string() });
      registry.register({
        name: "write_file",
        description: "Fixture write",
        risk: "write",
        inputSchema: schema,
        execute: async args => {
          const { path, content } = schema.parse(args);
          writeFileSync(join(cwd, path), content);
          executed.push(path);
          return { ok: true };
        },
      });
      const args = (path: string) => JSON.stringify({ path, content: "draft" });
      const { loop, config, interaction, cwd } = fixture([
        { id: "edited", name: "write_file", arguments: args("original.txt") },
      ], registry);
      config.permissions.mode = "normal";
      loop.addReadOnlyFilePublic("reference.txt", "Reference material");
      const choices = ["edit", "json"];
      const askSelect = vi.fn(async () => choices.shift() ?? "deny");
      loop.setUserInteraction({
        ...interaction,
        reviewFileChange: async () => true,
        prompt: {
          askSelect,
          askText: async () => args(target),
          askMultiSelect: async () => null,
        },
      });
      const outcome = await loop.run();
      expect(askSelect).toHaveBeenCalledTimes(2);
      expect(executed).toEqual(target === "draft.txt" ? [target] : []);
      await loop.dispose();
      const history = new SessionManager(cwd, config.session.path).getSessionStore()
        .getHistory(outcome.sessionId).flatMap(message => message.content);
      const call = history.find(block => block.type === "tool_call");
      expect(call).toMatchObject({ toolCall: { id: "edited", arguments: args(target) } });
      const result = history.find(block => block.type === "tool_result");
      if (target === "reference.txt") {
        expect(result).toMatchObject({
          toolResult: { isError: true, content: expect.stringContaining("READ-ONLY") },
        });
      } else {
        expect(result?.type === "tool_result" && !result.toolResult.isError).toBe(true);
      }
    },
  );

  it("ends a turn cancelled while the approval host is still waiting and ignores late approval", async () => {
    const registry = new ToolRegistry();
    const execute = vi.fn(async () => ({ ok: true }));
    registry.register({
      name: "write_file",
      description: "fixture",
      risk: "write",
      inputSchema: z.object({ path: z.string(), content: z.string() }),
      execute,
    });
    const calls = ["first", "queued"].map(id => ({
      id,
      name: "write_file",
      arguments: JSON.stringify({ path: id, content: "x" }),
    }));
    const { loop, config, cwd, interaction } = fixture(calls, registry);
    config.permissions.mode = "normal";
    let ready!: () => void, answer!: (approved: boolean) => void;
    const visible = new Promise<void>(resolve => {
      ready = resolve;
    });
    const decision = new Promise<boolean>(resolve => {
      answer = resolve;
    });
    loop.setUserInteraction({
      ...interaction,
      askToolApproval: async () => {
        ready();
        return decision;
      },
    });
    const run = loop.run();
    try {
      await Promise.race([
        visible,
        run.then(() => {
          throw Error("Approval was never requested");
        }),
      ]);
      loop.abort("immediate");
      const outcome = await Promise.race([
        run,
        new Promise<never>((_, reject) => {
          const timer = setTimeout(
            () => reject(Error("Turn still waiting for cancelled approval")),
            1000,
          );
          timer.unref();
        }),
      ]);
      expect(outcome.status).toBe("aborted");
      answer(true);
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(execute).not.toHaveBeenCalled();
      await loop.dispose();
      const store = new SessionManager(cwd, config.session.path).getSessionStore();
      expect(
        store.getHistory(outcome.sessionId).flatMap(m => m.content).filter(b =>
          b.type === "tool_result"
        ).map(b => b.toolResult.recovery),
      ).toEqual(["not_started", "not_started"]);
      expect(store.exportTrace(outcome.sessionId).toolCalls).toHaveLength(0);
    } finally {
      answer(false);
      await run;
    }
  });

  it("rolls back an unaccepted real edit on cancellation and closes its queued sibling", async () => {
    const registry = new ToolRegistry();
    const schema = z.object({ path: z.string(), content: z.string() });
    registry.register({
      name: "write_file",
      description: "Write a draft",
      risk: "write",
      inputSchema: schema,
      execute: async args => {
        const { path, content } = schema.parse(args);
        writeFileSync(join(cwd, path), content);
        return { ok: true };
      },
    });
    const calls = ["first", "second"].map(id => ({
      id,
      name: "write_file",
      arguments: JSON.stringify({ path: id, content: "draft" }),
    }));
    const { loop, config, cwd, interaction } = fixture(calls, registry);
    config.permissions.mode = "normal";
    let open!: () => void, answer!: (keep: boolean) => void;
    const opened = new Promise<void>(resolve => {
      open = resolve;
    });
    const choice = new Promise<boolean>(resolve => {
      answer = resolve;
    });
    loop.setUserInteraction({
      ...interaction,
      askToolApproval: async () => true,
      reviewFileChange: async () => {
        open();
        return choice;
      },
    });
    const run = loop.run();
    try {
      await Promise.race([
        opened,
        run.then(() => {
          throw Error("Change review never opened");
        }),
      ]);
      expect(existsSync(join(cwd, "first"))).toBe(true);
      loop.abort("immediate");
      const outcome = await run;
      expect(outcome.status).toBe("aborted");
      answer(true);
      await loop.dispose();
      expect(existsSync(join(cwd, "first"))).toBe(false);
      expect(existsSync(join(cwd, "second"))).toBe(false);
      const results = new SessionManager(cwd, config.session.path).getSessionStore()
        .getHistory(outcome.sessionId).flatMap(message => message.content).filter(b =>
          b.type === "tool_result"
        );
      expect(results.map(b => b.toolResult)).toMatchObject([
        { toolCallId: "first", isError: true, content: expect.stringContaining("rolled back") },
        { toolCallId: "second", recovery: "not_started" },
      ]);
    } finally {
      answer(false);
      await run;
    }
  });

  it.each([false, true])(
    "keeps later known charges durable and enforces the budget after an unknown charge, managed %s",
    async (managed) => {
      const registry = new ToolRegistry();
      const calls = ["unknown", "known"].map((id) => ({
        id,
        name: "web_search",
        arguments: JSON.stringify({ query: id }),
      }));
      registry.register({
        name: "web_search",
        description: "fixture search",
        risk: "network",
        inputSchema: z.object({ query: z.string() }),
        execute: async (input) => ({
          ok: true,
          data: "search result",
          metadata: (input as { query: string }).query === "unknown"
            ? { externalUsageUnknown: true }
            : {
              externalUsage: {
                provider: "deepseek",
                operation: "search",
                successfulRequests: 1,
                estimatedCostUsd: 0.00075,
                pricingAsOf: "2026-11-16",
              },
            },
        }),
      });
      const { loop, chat, interaction, cwd, config } = fixture(
        calls,
        registry,
        0.00075,
      );
      let offeredIncrease = false;
      if (managed)
        config.managedPolicy = ManagedPolicySchema.parse({
          schemaVersion: 1,
          maxBudgetUsd: config.budgetLimit,
        });
      interaction.askApproval.mockImplementation(
        async (...args: unknown[]) => {
          if (!String(args[0]).includes("budget limit")) return true;
          offeredIncrease = true;
          return managed;
        },
      );
      const outcome = await loop.run();
      expect(outcome).toMatchObject({
        status: "failed",
        error: { code: "budget_exceeded" },
      });
      expect(chat).toHaveBeenCalledTimes(1);
      await loop.dispose();
      const saved = new SessionManager(cwd, config.session.path);
      expect(saved.resumeSession(outcome.sessionId)).toMatchObject({
        totalCostEstimate: 0.00075,
        costEstimateKnown: false,
      });
      expect(loop.getSessionCost()).toBe(0.00075);
      expect(offeredIncrease).toBe(!managed);
      expect(config.budgetLimit).toBe(0.00075);
    },
  );
});

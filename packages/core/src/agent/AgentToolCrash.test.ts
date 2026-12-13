import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_CONFIG } from "@cobun-oven/config";
import { SessionManager } from "@cobun-oven/session";
import { z } from "zod";
import type { ModelProvider } from "@cobun-oven/model-providers";
import { EditFileTool, ToolRegistry } from "@cobun-oven/tools";
import { AgentLoop } from "./AgentLoop.js";
import { isTaskInstructionMessage } from "./MessageBuilder.js";
import { expect, it } from "../../../../scripts/testing/support.mjs";

async function killWorkerAt(cwd: string, boundary: string) {
  const child = spawn(process.execPath, [
    "--import",
    new URL("../../../../scripts/testing/register.mjs", import.meta.url).href,
    fileURLToPath(new URL("../test-support/AgentToolCrashWorker.ts", import.meta.url)),
    cwd,
    boundary,
  ], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
  const exited = once(child, "exit");
  try {
    const [marker] = await Promise.race([
      once(child, "message", { signal: AbortSignal.timeout(12000) }),
      exited,
    ]);
    return z.object({ id: z.string().min(1), instructionId: z.string().min(1) }).parse(marker);
  } finally {
    child.kill("SIGKILL");
    await exited;
  }
}

function appendCompactionFixture(cwd: string, sessionId: string) {
  const manager = new SessionManager(cwd, DEFAULT_CONFIG.session.path);
  manager.resumeSession(sessionId);
  const filler = Array.from({ length: 20 }, (_, i) => ({
    id: "long-" + i,
    createdAt: new Date().toISOString(),
    role: "assistant" as const,
    content: [{ type: "text" as const, text: "history ".repeat(500) }],
  }));
  manager.saveHistory([...manager.getHistory(), ...filler]);
}

for (const boundary of [
  "batch ready",
  "awaiting approval",
  "checkpoint ready",
  "awaiting hook approval",
  "after permission hook",
  "parallel read",
  "partial parallel results",
  "inside tool",
  "inspection after uncertain write",
  "inspection after queued write",
  "after compaction",
  "after return",
  "published result",
]) {
  it("recovers a real process killed at " + boundary, async () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-tool-crash-"));
    try {
      const marker = await killWorkerAt(
        cwd,
        boundary === "inspection after queued write"
          ? "awaiting approval"
          : boundary === "after compaction" || boundary === "inspection after uncertain write"
          ? "inside tool"
          : boundary,
      );
      if (boundary.startsWith("inspection after ")) {
        const config = structuredClone(DEFAULT_CONFIG);
        config.context.autoRepair = false;
        config.tools.mcp.enabled = false;
        config.mcpServers = {};
        const registry = new ToolRegistry();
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
          async *chat() {
            yield { type: "text_delta", text: "Finished." };
            yield { type: "done" };
          },
        };
        const resumed = AgentLoop.initialize(
          cwd,
          config,
          provider,
          "",
          { askApproval: async () => true, showText() {}, showDiff() {} },
          {
            sessionId: marker.id,
            resumeInstructionId: marker.instructionId,
            continueSavedTask: true,
            nonInteractive: true,
            disableMcp: true,
            toolRegistry: registry,
          },
        );
        try {
          const outcome = await resumed.run();
          expect(outcome.receipt).toMatchObject({ verification: "not_run", modifiedFiles: [] });
          if (boundary === "inspection after uncertain write") {
            expect(outcome).toMatchObject({
              status: "failed",
              error: { code: "verification_failed" },
            });
            expect(readFileSync(join(cwd, "effect"), "utf8")).toBe("x");
          } else {
            expect(outcome.status).toBe("completed");
            expect(existsSync(join(cwd, "effect"))).toBe(false);
          }
          expect(existsSync(join(cwd, "later"))).toBe(false);
        } finally {
          await resumed.dispose();
        }
        return;
      }
      if (boundary === "partial parallel results") {
        for (let open = 0; open < 2; open++) {
          const manager = new SessionManager(cwd, DEFAULT_CONFIG.session.path);
          manager.resumeSession(marker.id);
          const results = manager.getHistory().flatMap(m => m.content).filter(b =>
            b.type === "tool_result"
          ).map(b => b.toolResult);
          expect(results.map(r => r.toolCallId)).toEqual(
            Array.from({ length: 7 }, (_, i) => "read-" + (i + 1)),
          );
          expect(results.map(r => r.recovery)).toEqual([
            "execution_unknown",
            undefined,
            undefined,
            "execution_unknown",
            "execution_unknown",
            "execution_unknown",
            "not_started",
          ]);
          expect(results[1]).toMatchObject({ content: "saved second result", isError: false });
          expect(results[2]).toMatchObject({ content: "saved third failure", isError: true });
          expect(manager.getSessionStore().exportTrace(marker.id).toolCalls.map(r => r.id).sort())
            .toEqual(["read-2", "read-3"]);
        }
        return;
      }
      if (boundary === "parallel read") {
        const manager = new SessionManager(cwd, DEFAULT_CONFIG.session.path);
        manager.resumeSession(marker.id);
        const results = manager.getHistory().flatMap(m => m.content).filter(b =>
          b.type === "tool_result"
        );
        expect(results.map(b => [b.toolResult.toolCallId, b.toolResult.recovery])).toEqual(
          Array.from(
            { length: 6 },
            (_, i) => ["read-" + (i + 1), i < 4 ? "execution_unknown" : "not_started"],
          ),
        );
        return;
      }
      const beforeReturn = ["inside tool", "after compaction", "after permission hook"].includes(
        boundary,
      );
      const queued = [
        "batch ready",
        "awaiting approval",
        "checkpoint ready",
        "awaiting hook approval",
      ].includes(boundary);
      for (let open = 0; open < 2; open++) {
        const manager = new SessionManager(cwd, DEFAULT_CONFIG.session.path);
        manager.resumeSession(marker.id);
        const results = manager.getHistory().flatMap(message => message.content)
          .filter(block => block.type === "tool_result");
        expect(results).toHaveLength(2);
        expect(results[1]!.toolResult).toMatchObject({
          toolCallId: "write-2",
          recovery: "not_started",
        });
        const result = results[0]!.toolResult;
        expect(result.toolCallId).toBe("write-1");
        if (boundary === "published result") {
          expect(result.content).toContain("fixture-exact-result");
          expect(result.isError).toBe(false);
          expect(result.recovery).toBeUndefined();
        } else if (queued) {
          expect(result).toMatchObject({ isError: true, recovery: "not_started" });
        } else {
          expect(result.isError).toBe(true);
          expect(result.recovery).toBe(
            beforeReturn ? "execution_unknown" : "returned_success",
          );
          expect(result.content).toContain(
            beforeReturn ? "may have had side effects" : "tool reported success",
          );
        }
        if (boundary === "after permission hook")
          expect(readFileSync(join(cwd, "hook-effect"), "utf8")).toBe("h");
        if (queued || boundary === "after permission hook")
          expect(existsSync(join(cwd, "effect"))).toBe(false);
        else expect(readFileSync(join(cwd, "effect"), "utf8")).toBe("x");
      }
      expect(marker.instructionId).toBeTruthy();
      const config = structuredClone(DEFAULT_CONFIG);
      config.tools.mcp.enabled = false;
      config.mcpServers = {};
      config.hooks = {};
      let requests = 0;
      let verifications = 0;
      const uncertain = !queued && boundary !== "published result";
      const writeInput = z.object({
        ending: z.literal("none").default("none"),
        path: z.enum(["effect", "later"]),
        content: z.enum(["x", "y"]),
      });
      const writes: string[] = [];
      const registry = new ToolRegistry();
      registry.register({
        name: "write_file",
        risk: "write",
        description: "Fixture write",
        inputSchema: writeInput,
        execute: async input => {
          const { path, content } = writeInput.parse(input);
          writes.push(path);
          appendFileSync(join(cwd, path), content);
          return { ok: true };
        },
      });
      registry.register({
        name: "run_tests",
        risk: "read",
        description: "Verify the fixture effect",
        inputSchema: z.object({}),
        execute: async () => {
          verifications++;
          return {
            ok: (boundary === "after permission hook"
              || readFileSync(join(cwd, "effect"), "utf8") === "x")
              && readFileSync(join(cwd, "later"), "utf8") === "y",
            metadata: { verificationEvidence: true },
          };
        },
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
        async *chat(input) {
          if (
            boundary === "after compaction" && input.tools?.length === 0
            && input.messages.length === 1
          ) {
            yield { type: "text_delta", text: "Recovered local task." };
            yield { type: "done" };
            return;
          }
          requests++;
          expect(input.messages.filter(isTaskInstructionMessage).map(message => message.id))
            .toEqual([marker.instructionId]);
          if (boundary === "after compaction")
            expect(input.messages.every(m => m.metadata?.toolRecovery === undefined)).toBe(true);
          if (boundary !== "after compaction" || requests > 1)
            expect(
              input.messages.some(message =>
                message.content.some(block => block.type === "tool_result")
              ),
            ).toBe(true);
          if (uncertain && requests === 2)
            expect(JSON.stringify(input.messages)).toContain("final result is unresolved");
          if ((queued || uncertain) && requests === 1)
            yield {
              type: "tool_call",
              toolCall: {
                id: "new-provider-id",
                name: "write_file",
                arguments: '{"ending":"none","content":"x","path":"effect"}',
              },
            };
          if (requests === 1)
            yield {
              type: "tool_call",
              toolCall: {
                id: "retry-later",
                name: "write_file",
                arguments: '{"path":"later","content":"y"}',
              },
            };
          else if (requests === 2)
            yield {
              type: "tool_call",
              toolCall: { id: "verify", name: "run_tests", arguments: '{"command":"node --test"}' },
            };
          else yield { type: "text_delta", text: "Recovered" };
          yield { type: "done" };
        },
      };
      const openLoop = (id: string) =>
        AgentLoop.initialize(
          cwd,
          config,
          provider,
          "",
          { askApproval: async () => true, showText() {}, showDiff() {} },
          {
            sessionId: marker.id,
            requireSession: true,
            continueSavedTask: true,
            resumeInstructionId: id,
            disableMcp: true,
            toolRegistry: registry,
            nonInteractive: true,
          },
        );
      expect(() => openLoop("other-instruction")).toThrow(/no longer matches/);
      if (boundary === "after compaction") {
        appendCompactionFixture(cwd, marker.id);
        const recovered = openLoop(marker.instructionId);
        try {
          expect((await recovered.compactHistoryPublic()).changed).toBe(true);
          expect(recovered.getHistory().flatMap(m => m.content).some(b => b.type === "tool_result"))
            .toBe(false);
          const receipt = recovered.getHistory().find(m => m.id === marker.instructionId)?.metadata
            ?.toolRecovery;
          expect(receipt).toEqual([
            expect.objectContaining({
              name: "write_file",
              raw: expect.stringMatching(/^[a-f0-9]{64}$/),
              admitted: expect.stringMatching(/^[a-f0-9]{64}$/),
            }),
          ]);
          expect(JSON.stringify(receipt)).not.toContain("effect");
        } finally {
          await recovered.dispose();
        }
      }
      for (let index = 0; index < 2; index++) {
        const recovered = openLoop(marker.instructionId);
        try {
          const outcome = await recovered.run();
          if (outcome.status !== "completed") throw Error(JSON.stringify(outcome));
          expect(requests).toBe(3);
          expect(writes).toEqual(queued ? ["effect", "later"] : ["later"]);
          expect(verifications).toBe(1);
          if (index === 1) recovered.prepareUserTurn("Append one byte");
        } finally {
          await recovered.dispose();
        }
      }
      expect(() => openLoop(marker.instructionId)).toThrow(/no longer matches/);
      if (boundary === "after permission hook") expect(existsSync(join(cwd, "effect"))).toBe(false);
      else expect(readFileSync(join(cwd, "effect"), "utf8")).toBe("x");
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
}

for (const mode of ["live", "compacted", "steered", "steered and compacted"])
  it("recovers the same file edit without repeating it, " + mode, async () => {
    const compact = mode.includes("compacted");
    const cwd = mkdtempSync(join(tmpdir(), "cobun-edit-crash-"));
    const file = join(cwd, "effect.txt");
    writeFileSync(file, "x");
    let loop: AgentLoop | undefined;
    try {
      const marker = await killWorkerAt(cwd, "inside file edit");
      expect(readFileSync(file, "utf8")).toBe("x!");
      if (mode.startsWith("steered")) {
        const manager = new SessionManager(cwd, DEFAULT_CONFIG.session.path);
        manager.resumeSession(marker.id);
        manager.saveHistory([...manager.getHistory(), {
          id: "msg_user_steer_inspect",
          createdAt: new Date().toISOString(),
          role: "user",
          content: [{ type: "text", text: "Check the result." }],
          metadata: { kind: "mid_turn_interjection" },
        }]);
      }
      if (compact) appendCompactionFixture(cwd, marker.id);
      const config = structuredClone(DEFAULT_CONFIG);
      config.tools.mcp.enabled = false;
      const registry = new ToolRegistry();
      registry.register(new EditFileTool());
      let requests = 0;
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
        async *chat(input) {
          if (compact && input.tools?.length === 0 && input.messages.length === 1) {
            yield { type: "text_delta", text: "Recovered edit" };
            yield { type: "done" };
            return;
          }
          if (++requests === 1)
            yield {
              type: "tool_call",
              toolCall: {
                id: "edit-retry",
                name: "edit_file",
                arguments: JSON.stringify({
                  path: file,
                  oldText: "x",
                  newText: "x!",
                  replaceAll: false,
                }),
              },
            };
          else yield { type: "text_delta", text: "Inspect the interrupted edit." };
          yield { type: "done" };
        },
      };
      loop = AgentLoop.initialize(
        cwd,
        config,
        provider,
        "",
        { askApproval: async () => true, showText() {}, showDiff() {} },
        {
          sessionId: marker.id,
          resumeInstructionId: marker.instructionId,
          continueSavedTask: true,
          disableMcp: true,
          nonInteractive: true,
          toolRegistry: registry,
        },
      );
      if (compact) {
        expect((await loop.compactHistoryPublic()).changed).toBe(true);
        const archive = loop.getHistory().find(m => m.id === marker.instructionId)?.metadata
          ?.toolRecovery;
        expect(archive).toEqual([
          expect.objectContaining({
            name: "edit_file",
            effect: expect.stringMatching(/^[a-f0-9]{64}$/),
          }),
        ]);
      }
      const outcome = await loop.run();
      expect(outcome).toMatchObject({ status: "failed", error: { code: "verification_failed" } });
      const results = loop.getHistory().flatMap(m => m.content).filter(b =>
        b.type === "tool_result"
      )
        .map(b => b.toolResult);
      if (!compact)
        expect(results.find(r => r.toolCallId === "edit-original")?.recovery).toBe(
          "execution_unknown",
        );
      expect(results.find(r => r.toolCallId === "edit-retry")?.content).toContain(
        "already attempted",
      );
      expect(readFileSync(file, "utf8")).toBe("x!");
    } finally {
      await loop?.dispose();
      rmSync(cwd, { recursive: true, force: true });
    }
  });

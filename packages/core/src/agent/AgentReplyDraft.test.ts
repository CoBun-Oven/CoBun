import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_CONFIG } from "@cobun-oven/config";
import type { ModelProvider, CoBunMessage } from "@cobun-oven/model-providers";
import { SessionManager, SessionStore } from "@cobun-oven/session";
import { ToolRegistry } from "@cobun-oven/tools";
import { expect, it } from "../../../../scripts/testing/support.mjs";
import { AgentReplyDraft } from "./AgentReplyDraft.js";
import { AgentLoop } from "./AgentLoop.js";
import { isTaskInstructionMessage } from "./MessageBuilder.js";

for (const boundary of ["thinking", "text", "after tool"]) {
  it("restores published Agent deltas after SIGKILL at " + boundary, async () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-agent-reply-"));
    const child = spawn(process.execPath, [
      "--import",
      new URL("../../../../scripts/testing/register.mjs", import.meta.url).href,
      fileURLToPath(new URL("../test-support/AgentReplyCrashWorker.ts", import.meta.url)),
      cwd,
      boundary,
    ], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
    const exited = once(child, "exit");
    try {
      const [marker] = await Promise.race([
        once(child, "message", { signal: AbortSignal.timeout(15000) }),
        exited,
      ]);
      expect(marker?.instructionId).toBeTruthy();
      const store = new SessionStore(cwd);
      expect(store.getHistory(marker.id).some(m => m.metadata?.incomplete)).toBe(false);
      child.kill("SIGKILL");
      await exited;
      const history = store.getHistory(marker.id);
      const partial = history.at(-1)!;
      const hasText = boundary !== "thinking";
      expect(partial).toMatchObject({
        role: "assistant",
        metadata: { incomplete: true, completionStatus: "interrupted" },
      });
      expect(partial.content).toEqual([
        { type: "thinking", text: "思考", signature: "sig-tail" },
        ...(hasText ? [{ type: "text", text: "前半段🍞" }] : []),
      ]);
      expect(history.at(-2)?.role).toBe(boundary === "after tool" ? "tool" : "user");
      expect(JSON.stringify(history)).not.toContain("uncommitted");
      expect(store.getHistory(marker.id)).toEqual(history);
      let requests = 0;
      const provider: ModelProvider = {
        id: "fixture",
        type: "openai-compatible",
        capabilities: {
          streaming: true,
          toolCalls: true,
          thinking: false,
          jsonMode: false,
          vision: false,
          promptCaching: false,
        },
        async *chat(input) {
          requests++;
          expect(input.messages.at(-1)?.role).toBe("user");
          expect(
            input.messages.filter(isTaskInstructionMessage).map(m => m.id),
          ).toEqual([marker.instructionId]);
          const copies = input.messages.filter(m => m.id === partial.id);
          expect(copies).toHaveLength(hasText ? 1 : 0);
          if (hasText) expect(copies[0].content).toEqual([{ type: "text", text: "前半段🍞" }]);
          expect(JSON.stringify(input.messages)).not.toContain("sig-tail");
          yield { type: "text_delta", text: "17" };
          yield { type: "done" };
        },
      };
      const loop = AgentLoop.initialize(
        cwd,
        structuredClone(DEFAULT_CONFIG),
        provider,
        "",
        { askApproval: async () => false, showText() {}, showDiff() {} },
        {
          sessionId: marker.id,
          requireSession: true,
          continueSavedTask: true,
          resumeInstructionId: marker.instructionId,
          disableMcp: true,
          nonInteractive: true,
          toolRegistry: new ToolRegistry(),
        },
      );
      try {
        const result = await loop.run();
        if (result.status !== "completed") throw Error(JSON.stringify(result));
      } finally {
        await loop.dispose();
      }
      expect(requests).toBe(1);
      const persisted = store.getHistory(marker.id);
      expect(persisted.filter(m => m.id === partial.id)).toEqual([partial]);
      expect(persisted.at(-1)?.content).toEqual([{ type: "text", text: "17" }]);
      const effect = join(cwd, "effect");
      if (boundary === "after tool") expect(readFileSync(effect, "utf8")).toBe("x");
      else expect(existsSync(effect)).toBe(false);
    } finally {
      child.kill("SIGKILL");
      await exited;
      rmSync(cwd, { recursive: true, force: true });
    }
  });
}

it("retains published deltas if committing history fails and repairs them once on resume", () => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-agent-reply-commit-"));
  const manager = new SessionManager(cwd, ".cobun/sessions", true);
  try {
    const session = manager.startNewSession("fixture", "fixture");
    const history: CoBunMessage[] = [{
      id: "parent",
      role: "user",
      createdAt: new Date().toISOString(),
      content: [{ type: "text", text: "go" }],
    }];
    manager.saveHistory(history);
    const draft = AgentReplyDraft.begin(manager, session.id, "fixture", history[0]);
    draft.append({ type: "text_delta", text: "saved" });
    draft.close();
    manager.saveHistory = () => {
      throw Error("write failed");
    };
    expect(() => draft.commit(history, {})).toThrow("write failed");
    expect(history).toHaveLength(1);
    manager.releaseOwnership();
    const store = new SessionStore(cwd);
    for (let attempt = 0; attempt < 2; attempt++) {
      const recovered = store.getHistory(session.id);
      expect(recovered).toHaveLength(2);
      expect(recovered[1]).toMatchObject({
        content: [{ type: "text", text: "saved" }],
        metadata: { incomplete: true },
      });
    }
  } finally {
    manager.releaseOwnership();
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("keeps indexed signatures and text separate through commit and interrupted recovery", () => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-agent-indexed-reply-"));
  const manager = new SessionManager(cwd, ".cobun/sessions", true);
  try {
    const session = manager.startNewSession("fixture", "fixture");
    const history: CoBunMessage[] = [{
      id: "parent",
      role: "user",
      createdAt: new Date().toISOString(),
      content: [{ type: "text", text: "go" }],
    }];
    manager.saveHistory(history);
    const blocks = [
      { type: "thinking", text: "first", signature: "sig-one" },
      { type: "thinking", text: "second", signature: "sig-two" },
      { type: "text", text: "answer" },
    ];
    const encrypted = { type: "redacted_thinking", data: "opaque-fixture" } as const;
    const toolCall = { id: "lookup-1", name: "lookup", arguments: "{}" };
    const append = (draft: AgentReplyDraft) => {
      draft.append({ type: "thinking_delta", text: "first", blockIndex: 0 });
      draft.append({ type: "thinking_delta", text: "second", blockIndex: 2 });
      draft.append({ type: "thinking_delta", text: "", signature: "sig-one", blockIndex: 0 });
      draft.append({ type: "thinking_delta", text: "", signature: "sig-two", blockIndex: 2 });
      draft.noteRedactedThinking({ ...encrypted, blockIndex: 1 });
      draft.noteTool({ type: "tool_call", toolCall, blockIndex: 3 });
      draft.append({ type: "text_delta", text: "answer", blockIndex: 4 });
      draft.close();
    };

    const committed = AgentReplyDraft.begin(manager, session.id, "fixture", history[0]);
    append(committed);
    expect(committed.commit(history, {}, [toolCall]).content).toEqual([
      blocks[0],
      encrypted,
      blocks[1],
      { type: "tool_call", toolCall },
      blocks[2],
    ]);
    const interrupted = AgentReplyDraft.begin(manager, session.id, "fixture", history.at(-1));
    append(interrupted);
    manager.releaseOwnership();
    const persisted = new SessionStore(cwd).getHistory(session.id);
    expect(persisted.at(-2)?.content[1]).toEqual(encrypted);
    expect(persisted.at(-1)).toMatchObject({
      id: interrupted.messageId,
      content: blocks,
      metadata: { incomplete: true, completionStatus: "interrupted" },
    });
  } finally {
    manager.releaseOwnership();
    rmSync(cwd, { recursive: true, force: true });
  }
});

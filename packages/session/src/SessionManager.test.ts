import { queueTextRevision } from "./runs/SessionInputQueue.js";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it } from "../../../scripts/testing/support.mjs";
import { z } from "zod";
import { SessionManager } from "./SessionManager.js";
import { ToolCallRecordSchema } from "./types.js";

const StoredToolInputSchema = z.object({
  id: z.string(),
  arguments: z.string(),
  authorization: z.string(),
  self: z.string(),
});

const StoredToolOutputSchema = z.object({
  password: z.string(),
  apiKey: z.string(),
  outputTokens: z.number(),
  rawKey: z.string(),
});

describe("SessionManager audit persistence", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "cobun-session-manager-test-"));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("isolates model choices across drafts and restores explicit clearing on disk", () => {
    const manager = new SessionManager(tempDir, ".cobun/sessions", true);
    const { id } = manager.startDraft("ollama", "initial");
    const imageModel = { provider: "studio", model: "image-a" };
    const videoModel = { provider: "studio", model: "video-b" };
    expect(manager.setSessionMedia(id, "imageModel", imageModel)).toBe(true);
    manager.setRuntime("ollama", "initial", true);
    expect(manager.getSessionStore().listSessions()).toHaveLength(0);
    manager.publishDraft();
    expect(manager.setSessionMedia(id, "videoModel", videoModel)).toBe(true);
    manager.startDraft("ollama", "other");
    expect(manager.getSessionModels().imageModel).toBeUndefined();
    expect(manager.setSessionMedia(id, "imageModel", undefined)).toBe(false);
    manager.resumeSession(id);
    expect(manager.getSessionModels()).toMatchObject({ imageModel, videoModel, autoModel: true });
    expect(manager.setSessionMedia(id, "imageModel", undefined)).toBe(true);
    manager.releaseOwnership();
    const restored = new SessionManager(tempDir, ".cobun/sessions", true);
    try {
      expect(restored.resumeSession(id)?.id).toBe(id);
      expect(restored.getSessionModels().imageModel).toBeUndefined();
      expect(restored.getSessionModels().videoModel).toEqual(videoModel);
    } finally {
      restored.releaseOwnership();
    }
  });

  it("defers all storage until the first turn while retaining one composer identity", () => {
    const manager = new SessionManager(tempDir, ".cobun/sessions", true);
    const store = manager.getSessionStore();
    const { id } = manager.startDraft("ollama", "initial");
    expect(manager.startDraft("ollama", "initial").id).toBe(id);
    manager.setRuntime("ollama", "selected");
    manager.logEvent("test", {});
    manager.saveHistory([]);
    expect(manager.getActiveSession()).toBeUndefined();
    expect(store.listSessions()).toHaveLength(0);
    expect(existsSync(join(tempDir, ".cobun", "sessions", id))).toBe(false);
    manager.publishDraft();
    manager.publishDraft();
    expect(store.listSessions()).toMatchObject([{ id, model: "selected" }]);
    expect(store.ownership.ownsSession(id)).toBe(true);
    const next = manager.startDraft("ollama", "other");
    expect(store.ownership.ownsSession(id)).toBe(false);
    expect(manager.resumeSession(id)?.id).toBe(id);
    expect(manager.isDraft()).toBe(false);
    manager.publishDraft();
    expect(store.getSession(next.id)).toBeUndefined();
    manager.releaseOwnership();
  });

  it("persists the chat goal and title across resume", () => {
    const manager = new SessionManager(tempDir);
    const session = manager.startNewSession("deepseek", "deepseek-flash");

    manager.setGoal("Prepare the commercial release");
    manager.setTitle("Release readiness");

    const resumed = new SessionManager(tempDir);
    expect(resumed.resumeSession(session.id)).toMatchObject({
      goal: "Prepare the commercial release",
      title: "Release readiness",
    });
  });

  it("merges metadata from idle hosts and keeps failed writes out of the active cache", () => {
    const first = new SessionManager(tempDir);
    const active = first.startNewSession("fixture", "fixture-model");
    const other = new SessionManager(tempDir);
    other.resumeSession(active.id);
    first.setTitle("Title from first");
    other.setGoal("Goal from second");
    expect(other.getActiveSession()).toMatchObject({
      title: "Title from first",
      goal: "Goal from second",
    });
    const store = other.getSessionStore();
    store.ownership.claimSession(active.id);
    try {
      expect(() => first.setTitle("Uncommitted")).toThrow("already open");
      expect(() => first.saveHistory([])).toThrow("already open");
      expect(first.getActiveSession()?.title).toBe("Title from first");
    } finally {
      store.ownership.releaseSession(active.id);
    }
    first.setStatus("completed");
    expect(store.getSession(active.id)).toMatchObject({
      title: "Title from first",
      goal: "Goal from second",
      status: "completed",
    });
  });

  it("does not report the previous active session when resume fails", () => {
    const manager = new SessionManager(tempDir);
    const active = manager.startNewSession("deepseek", "deepseek-flash");

    expect(manager.resumeSession("sess_missing-session-123")).toBeUndefined();
    expect(manager.getActiveSession()).toEqual(active);
  });

  it("forks the active session into an independent branch with preserved history and goal", () => {
    const owner = new SessionManager(tempDir, ".cobun/sessions", true);
    try {
      const source = owner.startNewSession("deepseek", "deepseek-flash");
      owner.setTitle("Auth refactor");
      owner.setGoal("Keep tokens short-lived");
      owner.saveHistory([
        {
          id: "msg-1",
          createdAt: "2026-12-07T00:00:00.000Z",
          role: "user",
          content: [{ type: "text", text: "Inspect login flow" }],
        },
      ]);

      const forked = owner.forkCurrentSession("Auth refactor · Redis");
      expect(forked).toBeDefined();
      expect(forked!.id).not.toBe(source.id);
      expect(forked!.title).toBe("Auth refactor · Redis");
      expect(forked!.goal).toBe("Keep tokens short-lived");
      expect(owner.getHistory()).toHaveLength(1);

      owner.saveHistory([
        {
          id: "msg-1",
          createdAt: "2026-12-07T00:00:00.000Z",
          role: "user",
          content: [{ type: "text", text: "Inspect login flow" }],
        },
        {
          id: "msg-2",
          createdAt: "2026-12-07T00:00:01.000Z",
          role: "assistant",
          content: [{ type: "text", text: "Branched answer" }],
        },
      ]);
      expect(owner.getSessionStore().getHistory(source.id)).toHaveLength(1);

      // Message-level slice fork + forking another session by ID preserves forkedFrom provenance.
      const sliceFork = owner.forkSessionById(forked!.id, undefined, { upToMessageIndex: 0 });
      expect(sliceFork).toBeDefined();
      expect(sliceFork!.forkedFrom).toEqual({
        sessionId: forked!.id,
        title: "Auth refactor · Redis",
        messageIndex: 0,
      });
      expect(owner.getHistory()).toHaveLength(1);
    } finally {
      owner.releaseOwnership();
    }
  });

  it("serializes writable session ownership and leaves a live run journal intact", () => {
    const owner = new SessionManager(tempDir, ".cobun/sessions", true);
    const contender = new SessionManager(tempDir, ".cobun/sessions", true);
    try {
      const session = owner.startNewSession("deepseek", "deepseek-flash");
      owner.setRunState("running", "tool:web_search");
      const journal = owner.getRunJournal();
      expect(() => contender.resumeSession(session.id)).toThrow("already open");
      expect(() => contender.getSessionStore().deleteSession(session.id)).toThrow("already open");
      expect(owner.getRunJournal()).toEqual(journal);
      const lockFile = join(tempDir, ".cobun", "sessions", ".ownership", `${session.id}.sqlite`);
      const external = spawnSync(process.execPath, [
        "--input-type=module",
        "-e",
        `
        import { DatabaseSync } from "node:sqlite";
        const db = new DatabaseSync(process.argv[1]);
        try { db.exec("BEGIN IMMEDIATE"); }
        catch (error) { process.exitCode = error.errcode === 5 ? 73 : 1; }
        finally { db.close(); }
      `,
        lockFile,
      ], { timeout: 5_000 });
      expect(external.status).toBe(73);

      owner.startNewSession("deepseek", "deepseek-flash");
      expect(contender.resumeSession(session.id)?.id).toBe(session.id);
      expect(contender.getRunJournal()?.state).toBe("interrupted");
    } finally {
      contender.releaseOwnership();
      owner.releaseOwnership();
    }
  });

  it("marks an unfinished run as interrupted when the session resumes", () => {
    const manager = new SessionManager(tempDir);
    const session = manager.startNewSession("deepseek", "deepseek-v4-pro");
    const startedAt = new Date().toISOString();
    manager.saveHistory([
      {
        id: "msg-user-recovery",
        role: "user",
        createdAt: startedAt,
        content: [{ type: "text", text: "edit the project" }],
      },
      {
        id: "msg-assistant-recovery",
        role: "assistant",
        createdAt: startedAt,
        content: [
          {
            type: "tool_call",
            toolCall: {
              id: "tc-shell",
              name: "bash",
              arguments: '{"command":"build"}',
            },
          },
        ],
      },
    ]);
    manager.saveTaskPlan([
      {
        id: "step_running",
        text: "Run the build",
        status: "in_progress",
        createdAt: startedAt,
        updatedAt: startedAt,
      },
    ]);
    manager.setRunState("awaiting_approval", "tool:bash", {
      attempt: 3,
      activeToolCallId: "tc-shell",
    });

    const resumed = new SessionManager(tempDir);
    resumed.resumeSession(session.id);

    expect(resumed.getRunJournal()).toMatchObject({
      state: "interrupted",
      attempt: 3,
      recoveryCount: 1,
    });
    expect(resumed.getRunJournal()?.activeToolCallId).toBeUndefined();
    expect(resumed.getRunJournal()?.phase).toContain("tool:bash");
    expect(resumed.getRecoveryReport()).toMatchObject({
      previousState: "awaiting_approval",
      previousPhase: "tool:bash",
      repairedToolCalls: 1,
      resetPlanItems: 1,
    });
    expect(resumed.getTaskPlan()?.items[0]?.status).toBe("pending");
    const recoveryMessage = resumed.getHistory().at(-1);
    expect(recoveryMessage).toMatchObject({
      role: "tool",
      metadata: { kind: "crash_recovery" },
    });
    expect(recoveryMessage?.content[0]).toMatchObject({
      type: "tool_result",
      toolResult: {
        toolCallId: "tc-shell",
        name: "bash",
        isError: true,
      },
    });
  });

  it("repairs tool calls left by older gracefully aborted sessions", () => {
    const manager = new SessionManager(tempDir);
    const session = manager.startNewSession("deepseek", "deepseek-flash");
    manager.saveHistory([
      {
        id: "unfinished",
        role: "assistant",
        createdAt: new Date().toISOString(),
        content: [
          {
            type: "tool_call",
            toolCall: { id: "old-call", name: "bash", arguments: "{}" },
          },
        ],
      },
    ]);
    manager.setRunState("aborted", "terminated");
    manager.setStatus("aborted");
    const resumed = new SessionManager(tempDir);
    resumed.resumeSession(session.id);
    expect(resumed.getRecoveryReport()).toMatchObject({
      previousState: "aborted",
      repairedToolCalls: 1,
    });
    expect(resumed.getHistory().at(-1)?.content[0]).toMatchObject({
      toolResult: { toolCallId: "old-call", isError: true },
    });
    resumed.resumeSession(session.id);
    expect(resumed.getHistory()).toHaveLength(2);
  });

  it("keeps a newer edit on restart after a history commit with a lost acknowledgement", () => {
    const manager = new SessionManager(tempDir);
    const session = manager.startNewSession("deepseek", "deepseek-flash");
    const createdAt = new Date().toISOString();
    const accepted = manager.enqueueAgentInput({
      id: "input_edited",
      text: "original",
      mode: "steer",
      source: "web",
      attachments: [],
      createdAt,
    });
    manager.saveHistory([{
      id: "msg1",
      role: "user",
      createdAt,
      content: [{ type: "text", text: "original" }],
      metadata: {
        kind: "mid_turn_interjection",
        queueId: accepted.id,
        queueRevision: queueTextRevision(accepted.text),
      },
    }]);
    manager.updateAgentInput(accepted.id, { text: "updated" });
    manager.setRunState("running", "processing");
    const resumed = new SessionManager(tempDir);
    resumed.resumeSession(session.id);
    expect(resumed.getAgentInputQueue()?.items.map(item => item.text)).toEqual(["updated"]);
  });

  it("removes only queue entries already persisted as user turns after a crash", () => {
    const manager = new SessionManager(tempDir);
    const session = manager.startNewSession("deepseek", "deepseek-flash");
    const createdAt = new Date().toISOString();
    const enqueue = (id: string) => manager.enqueueAgentInput({
      id,
      text: id,
      mode: "follow_up",
      source: "terminal",
      attachments: [],
      createdAt,
    });
    const accepted = enqueue("input_accepted");
    const waiting = enqueue("input_waiting");
    manager.saveHistory([{
      id: "msg-accepted",
      role: "user",
      createdAt,
      content: [{ type: "text", text: accepted.text }],
      metadata: { kind: "queued_follow_up", queueId: accepted.id },
    }]);
    manager.setRunState("running", "x".repeat(200));

    const resumed = new SessionManager(tempDir);
    resumed.resumeSession(session.id);

    expect(resumed.getAgentInputQueue()?.items.map(item => item.id)).toEqual([waiting.id]);
    expect(resumed.getHistory()).toHaveLength(1);
    expect(resumed.getRecoveryReport()?.previousPhase).toBe("x".repeat(200));
  });

  it("does not duplicate completed tool results during recovery", () => {
    const manager = new SessionManager(tempDir);
    const session = manager.startNewSession("deepseek", "deepseek-v4-pro");
    const createdAt = new Date().toISOString();
    manager.saveHistory([
      {
        id: "msg-assistant-complete",
        role: "assistant",
        createdAt,
        content: [
          {
            type: "tool_call",
            toolCall: { id: "tc-read", name: "read_file", arguments: "{}" },
          },
        ],
      },
      {
        id: "msg-tool-complete",
        role: "tool",
        createdAt,
        content: [
          {
            type: "tool_result",
            toolResult: {
              toolCallId: "tc-read",
              name: "read_file",
              content: "done",
            },
          },
        ],
      },
    ]);
    manager.setRunState("running", "model_request", { attempt: 2 });

    const resumed = new SessionManager(tempDir);
    resumed.resumeSession(session.id);

    expect(resumed.getRecoveryReport()?.repairedToolCalls).toBe(0);
    expect(resumed.getHistory()).toHaveLength(2);
  });

  it("keeps each chat task plan isolated and recoverable", () => {
    const manager = new SessionManager(tempDir);
    const first = manager.startNewSession("deepseek", "deepseek-flash");
    const now = new Date().toISOString();
    manager.saveTaskPlan([
      {
        id: "step_verify",
        text: "Verify the release",
        status: "in_progress",
        createdAt: now,
        updatedAt: now,
      },
    ]);
    const second = manager.startNewSession("deepseek", "deepseek-flash");
    expect(manager.getTaskPlan()).toBeUndefined();

    const resumed = new SessionManager(tempDir);
    resumed.resumeSession(first.id);
    expect(resumed.getTaskPlan()?.items[0]).toMatchObject({
      id: "step_verify",
      status: "in_progress",
    });
    resumed.resumeSession(second.id);
    expect(resumed.getTaskPlan()).toBeUndefined();
  });

  it("updates runtime metadata without replacing the session history", () => {
    const manager = new SessionManager(tempDir);
    const session = manager.startNewSession("tokendance", "deepseek-v4-pro");
    const history = [
      {
        id: "msg-1",
        role: "user",
        createdAt: new Date().toISOString(),
        content: [{ type: "text", text: "keep this context" }],
      },
    ];
    manager.saveHistory(history);

    manager.setRuntime("ollama", "qwen2.5-coder:7b");

    expect(manager.getActiveSession()).toMatchObject({
      id: session.id,
      provider: "ollama",
      model: "qwen2.5-coder:7b",
    });
    expect(manager.getHistory()).toEqual(history);
    expect(manager.getSessionStore().getSession(session.id)).toMatchObject({
      provider: "ollama",
      model: "qwen2.5-coder:7b",
    });
  });

  it("redacts structured, nested, and free-form credentials", () => {
    const manager = new SessionManager(tempDir);
    const session = manager.startNewSession("deepseek", "deepseek-flash");
    const standardKey = `sk-${"a".repeat(32)}`;
    const input: Record<string, unknown> = {
      id: "tc_safe",
      arguments: JSON.stringify({
        apiKey: "plain-nested-key",
        maxTokens: 64,
      }),
      authorization: "Bearer top-secret-token",
    };
    input.self = input;

    manager.recordToolExecution(
      "shell",
      input,
      {
        password: "plain-password",
        apiKey: "plain-api-key",
        outputTokens: 42,
        rawKey: standardKey,
      },
      "write",
      "allow",
      "success",
      {
        startedAt: "2026-07-22T00:00:00.000Z",
        endedAt: "2026-07-22T00:00:01.250Z",
      },
    );
    manager.recordFileModification(
      "src/config.ts",
      `+ API_KEY=plain-file-key\n+ key=${standardKey}`,
    );
    manager.logEvent("credential_test", {
      password: "plain-event-password",
      inputTokens: 12,
    });

    const sessionDir = join(tempDir, ".cobun", "sessions", session.id);
    const toolLog = readFileSync(join(sessionDir, "tool_calls.jsonl"), "utf8");
    expect(toolLog).not.toContain("plain-nested-key");
    expect(toolLog).not.toContain("top-secret-token");
    expect(toolLog).not.toContain("plain-password");
    expect(toolLog).not.toContain("plain-api-key");
    expect(toolLog).not.toContain(standardKey);

    const record = ToolCallRecordSchema.parse(
      JSON.parse(toolLog.trim()) as unknown,
    );
    expect(record.id).toBe("tc_safe");
    expect(record.startedAt).toBe("2026-07-22T00:00:00.000Z");
    expect(record.endedAt).toBe("2026-07-22T00:00:01.250Z");
    const storedInput = StoredToolInputSchema.parse(
      JSON.parse(record.inputJson) as unknown,
    );
    expect(storedInput.authorization).toBe("[REDACTED]");
    expect(storedInput.self).toBe("[Circular]");
    expect(
      z
        .object({ apiKey: z.string(), maxTokens: z.number() })
        .parse(JSON.parse(storedInput.arguments) as unknown),
    ).toEqual({ apiKey: "[REDACTED]", maxTokens: 64 });

    const storedOutput = StoredToolOutputSchema.parse(
      JSON.parse(record.outputJson ?? "null") as unknown,
    );
    expect(storedOutput).toEqual({
      password: "[REDACTED]",
      apiKey: "[REDACTED]",
      outputTokens: 42,
      rawKey: "sk-***REDACTED***",
    });

    const fileLog = readFileSync(
      join(sessionDir, "file_changes.jsonl"),
      "utf8",
    );
    expect(fileLog).not.toContain("plain-file-key");
    expect(fileLog).not.toContain(standardKey);
    expect(fileLog).toContain("[REDACTED]");

    const credentialEvent = manager
      .getSessionStore()
      .getEvents(session.id)
      .find((event) => event.type === "credential_test");
    expect(credentialEvent?.payload).toEqual({
      password: "[REDACTED]",
      inputTokens: 12,
    });
  });

  it("handles hostile tool inputs without losing the audit record", () => {
    const manager = new SessionManager(tempDir);
    const session = manager.startNewSession("deepseek", "deepseek-flash");
    const hostileInput = new Proxy(
      {},
      {
        has: () => {
          throw new Error("hostile proxy");
        },
        ownKeys: () => {
          throw new Error("hostile proxy");
        },
      },
    );

    expect(() =>
      manager.recordToolExecution(
        "shell",
        hostileInput,
        undefined,
        "read",
        "allow",
        "success",
      )
    ).not.toThrow();

    const toolLog = readFileSync(
      join(tempDir, ".cobun", "sessions", session.id, "tool_calls.jsonl"),
      "utf8",
    );
    const record = ToolCallRecordSchema.parse(
      JSON.parse(toolLog.trim()) as unknown,
    );
    expect(record.id).toBe("tc_unknown");
    expect(JSON.parse(record.inputJson) as unknown).toBe(
      "[Unserializable object]",
    );
    expect(JSON.parse(record.outputJson ?? "null") as unknown).toBe(
      "[Undefined]",
    );
  });

  it("persists terminal status and reactivates a resumed session", () => {
    const manager = new SessionManager(tempDir);
    const session = manager.startNewSession("deepseek", "deepseek-flash");

    manager.setStatus("completed");
    expect(manager.getSessionStore().getSession(session.id)?.status).toBe(
      "completed",
    );

    const resumedManager = new SessionManager(tempDir);
    expect(resumedManager.resumeSession(session.id)?.status).toBe("active");
    expect(
      resumedManager.getSessionStore().getSession(session.id)?.status,
    ).toBe("active");
  });

  it("queues, edits, reorders, consumes, removes, and clears user inputs durably", () => {
    const manager = new SessionManager(tempDir);
    const session = manager.startNewSession("deepseek", "deepseek-flash");
    const createdAt = new Date().toISOString();
    manager.enqueueAgentInput({
      id: "input_steer_1",
      mode: "steer",
      source: "terminal",
      text: "Do not change the public API.",
      attachments: [],
      createdAt,
    });
    manager.enqueueAgentInput({
      id: "input_follow_up_1",
      mode: "follow_up",
      source: "web",
      text: "Run the whole test suite.",
      attachments: [],
      createdAt,
    });

    const resumed = new SessionManager(tempDir);
    resumed.resumeSession(session.id);
    expect(resumed.getAgentInputQueue()?.items).toHaveLength(2);
    expect(
      resumed.updateAgentInput("input_follow_up_1", {
        text: "Run focused tests first.",
        mode: "steer",
      }),
    ).toMatchObject({
      text: "Run focused tests first.",
      mode: "steer",
      source: "web",
    });
    expect(resumed.moveAgentInput("input_follow_up_1", "up")).toMatchObject({
      fromIndex: 1,
      toIndex: 0,
    });
    expect(resumed.getAgentInputQueue()?.items.map((item) => item.id)).toEqual([
      "input_follow_up_1",
      "input_steer_1",
    ]);
    expect(resumed.moveAgentInput("input_follow_up_1", "up")).toBeUndefined();
    expect(() => resumed.updateAgentInput("input_follow_up_1", { text: "   " })).toThrow();
    expect(resumed.takeAgentInput("steer")?.id).toBe("input_follow_up_1");
    expect(resumed.removeAgentInput("input_steer_1")).toBe(true);
    expect(resumed.clearAgentInputQueue()).toBe(0);
    expect(resumed.getAgentInputQueue()?.items).toEqual([]);
  });

  it("honors a workspace-safe custom session root", () => {
    const manager = new SessionManager(tempDir, ".cobun/custom-sessions");
    const session = manager.startNewSession("deepseek", "deepseek-flash");

    expect(
      existsSync(
        join(tempDir, ".cobun", "custom-sessions", session.id, "session.json"),
      ),
    ).toBe(true);
  });
});

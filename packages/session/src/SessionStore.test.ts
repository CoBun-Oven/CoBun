import { describe, it, expect, beforeEach, afterEach } from "../../../scripts/testing/support.mjs";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  utimesSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { SessionStore } from "./SessionStore.js";

describe("SessionStore file logging", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "cobun-session-test-"));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("should create session and append events", () => {
    const store = new SessionStore(tempDir);
    const session = store.createSession("deepseek", "v4-pro");

    expect(session.provider).toBe("deepseek");
    expect(session.model).toBe("v4-pro");

    store.appendEvent(session.id, "user_message", { text: "hello" });
    store.appendEvent(session.id, "assistant_message", { text: "hi" });

    const events = store.getEvents(session.id);
    expect(events.length).toBe(2);
    expect(events[0].type).toBe("user_message");
    expect(events[0].payload).toMatchObject({ text: "hello" });
  });

  it("returns isolated event payloads and invalidates the journal cache on append", () => {
    const store = new SessionStore(tempDir);
    const session = store.createSession("deepseek", "v4-pro");
    store.appendEvent(session.id, "state", { nested: { value: 1 } });

    const firstRead = store.getEvents(session.id);
    (firstRead[0].payload as { nested: { value: number } }).nested.value = 99;
    expect(store.getEvents(session.id)[0].payload).toEqual({
      nested: { value: 1 },
    });

    store.appendEvent(session.id, "state", { nested: { value: 2 } });
    expect(store.getEvents(session.id)).toHaveLength(2);
  });

  it("observes an external journal replacement with the same length and modification time", () => {
    const store = new SessionStore(tempDir);
    const session = store.createSession("fixture", "model");
    store.appendEvent(session.id, "state", { value: "old" });
    const path = join(tempDir, ".cobun", "sessions", session.id, "events.jsonl");
    const stamp = new Date("2026-01-01T12:00:00Z");
    utimesSync(path, stamp, stamp);
    expect(store.getEvents(session.id)[0].payload).toEqual({ value: "old" });
    const replacement = path + ".next";
    writeFileSync(replacement, readFileSync(path, "utf8").replace('"old"', '"new"'));
    utimesSync(replacement, stamp, stamp);
    renameSync(replacement, path);
    expect(store.getEvents(session.id)[0].payload).toEqual({ value: "new" });
  });

  it("does not touch the filesystem in its constructor", () => {
    const workspace = join(tempDir, "nested-workspace");
    mkdirSync(workspace);

    new SessionStore(workspace);

    expect(existsSync(join(workspace, ".cobun"))).toBe(false);
  });

  it("should create, list, and delete sessions", () => {
    const store = new SessionStore(tempDir);
    expect(() => store.deleteSession("sess_friendly-panda-123")).not.toThrow();
    const session = store.createSession("deepseek", "v4-pro");
    expect(store.listSessions().length).toBe(1);

    store.deleteSession(session.id);
    expect(store.listSessions().length).toBe(0);
  });

  it("persists recoverable task plans and derives local metrics", () => {
    const store = new SessionStore(tempDir);
    const session = store.createSession("deepseek", "deepseek-flash");
    const now = new Date().toISOString();
    store.saveTaskPlan(session.id, {
      sessionId: session.id,
      items: [
        {
          id: "step_inspect",
          text: "Inspect the project",
          status: "in_progress",
          createdAt: now,
          updatedAt: now,
        },
      ],
      updatedAt: now,
    });
    expect(store.getTaskPlan(session.id)?.items[0].text).toBe(
      "Inspect the project",
    );

    store.appendEvent(session.id, "tool_execution", { status: "failed" });
    store.appendEvent(session.id, "file_modified", { path: "src/a.ts" });
    expect(store.getMetrics(session.id)).toMatchObject({
      toolRuns: 1,
      toolFailures: 1,
      filesChanged: 1,
    });
  });

  it("persists a bounded session-owned agent input queue", () => {
    const store = new SessionStore(tempDir);
    const session = store.createSession("deepseek", "deepseek-flash");
    const createdAt = new Date().toISOString();

    store.saveAgentInputQueue(session.id, {
      sessionId: session.id,
      items: [
        {
          id: "input_follow_up_1",
          sessionId: session.id,
          mode: "follow_up",
          source: "web",
          text: "Run the focused tests next.",
          attachments: [],
          createdAt,
        },
      ],
      updatedAt: createdAt,
    });

    expect(store.getAgentInputQueue(session.id)?.items).toEqual([
      expect.objectContaining({
        id: "input_follow_up_1",
        text: "Run the focused tests next.",
      }),
    ]);
  });

  it("exports a redacted trace and a crash-recovery journal", () => {
    const store = new SessionStore(tempDir);
    const session = store.createSession("deepseek", "deepseek-v4-pro");
    const now = new Date().toISOString();
    store.saveRunJournal(session.id, {
      schemaVersion: 1,
      sessionId: session.id,
      state: "running",
      phase: `editing ${join(tempDir, "src", "main.ts")}`,
      attempt: 2,
      activeToolCallId: "tc-edit",
      startedAt: now,
      updatedAt: now,
      recoveryCount: 0,
    });
    store.recordToolCall({
      id: "tc-edit",
      sessionId: session.id,
      toolName: "write_file",
      inputJson: JSON.stringify({
        path: join(tempDir, "src", "main.ts"),
        apiKey: "sk-test-secret-value",
      }),
      risk: "write",
      permissionDecision: "allow",
      status: "success",
    });
    store.recordFileChange({
      sessionId: session.id,
      path: join(tempDir, "src", "main.ts"),
      diff: `--- ${join(tempDir, "src", "main.ts")}\n+token=sk-test-secret-value`,
    });
    store.saveHistory(session.id, [
      {
        id: "msg-secret",
        role: "user",
        createdAt: now,
        content: [
          {
            type: "text",
            text: `Inspect ${tempDir}; api_key=sk-test-secret-value`,
          },
        ],
      },
    ]);

    const trace = store.exportTrace(session.id, { includeHistory: true });
    const serialized = JSON.stringify(trace);
    expect(trace.workspace.path).toBe("<workspace>");
    expect(trace.fileChanges[0].path).toBe("src/main.ts");
    expect(trace.journal).toMatchObject({
      state: "running",
      attempt: 2,
      activeToolCallId: "tc-edit",
    });
    expect(serialized).not.toContain(tempDir);
    expect(serialized).not.toContain("sk-test-secret-value");
    expect(serialized).toContain("[REDACTED]");
  });

  it("persists and clears an archived session timestamp", () => {
    const store = new SessionStore(tempDir);
    const session = store.createSession("deepseek", "v4-pro");
    const archivedAt = "2026-07-17T10:00:00.000Z";

    store.updateSession({ ...session, archivedAt });
    expect(store.getSession(session.id)?.archivedAt).toBe(archivedAt);

    const archived = store.getSession(session.id);
    expect(archived).toBeDefined();
    if (!archived) throw new Error("Expected archived session to exist.");
    store.updateSession({ ...archived, archivedAt: undefined });
    expect(store.getSession(session.id)?.archivedAt).toBeUndefined();
  });

  it("validates and round-trips persisted model history", () => {
    const store = new SessionStore(tempDir);
    const session = store.createSession("deepseek", "deepseek-flash");
    const history = [
      {
        id: "msg-context",
        role: "user" as const,
        createdAt: "2026-07-13T00:00:00.000Z",
        content: [{ type: "text" as const, text: "context" }],
        metadata: {
          kind: "cobun_volatile_context",
          forMessageId: "msg-user",
        },
      },
      {
        id: "msg-user",
        role: "user" as const,
        createdAt: "2026-07-13T00:00:01.000Z",
        content: [
          { type: "text" as const, text: "hello" },
          {
            type: "image" as const,
            mediaType: "image/png" as const,
            name: "screen.png",
            data: "aW1hZ2U=",
          },
        ],
      },
    ];

    store.saveHistory(session.id, history);

    expect(store.getHistory(session.id)).toEqual(history);
    expect(
      store.exportTrace(session.id, { includeHistory: true }).history?.[1],
    ).toMatchObject({
      content: [
        expect.anything(),
        {
          type: "image",
          name: "screen.png",
          data: "[IMAGE OMITTED: screen.png]",
        },
      ],
    });
    const updatedHistory = [
      ...history,
      {
        id: "msg-assistant",
        role: "assistant" as const,
        createdAt: "2026-07-13T00:00:02.000Z",
        content: [{ type: "text" as const, text: "hi" }],
      },
    ];
    store.saveHistory(session.id, updatedHistory);
    expect(store.getHistory(session.id)).toEqual(updatedHistory);
    expect(() => store.saveHistory(session.id, [{ role: "user", content: [] }])).toThrow();
    expect(store.getHistory(session.id)).toEqual(updatedHistory);
    expect(
      readdirSync(join(tempDir, ".cobun", "sessions", session.id)).filter(
        (file) => file.endsWith(".tmp"),
      ),
    ).toEqual([]);
  });

  it("recovers session metadata and history from the last known-good backup", () => {
    const store = new SessionStore(tempDir);
    const session = store.createSession("deepseek", "deepseek-flash");
    const firstHistory = [
      {
        id: "msg-first",
        role: "user" as const,
        createdAt: "2026-07-13T00:00:00.000Z",
        content: [{ type: "text" as const, text: "recover me" }],
      },
    ];
    store.saveHistory(session.id, firstHistory);
    store.saveHistory(session.id, [
      ...firstHistory,
      {
        id: "msg-second",
        role: "assistant" as const,
        createdAt: "2026-07-13T00:00:01.000Z",
        content: [{ type: "text" as const, text: "latest" }],
      },
    ]);
    store.updateSession({ ...session, title: "Backed up" });

    const directory = join(tempDir, ".cobun", "sessions", session.id);
    writeFileSync(join(directory, "history.json"), "{broken", "utf8");
    writeFileSync(join(directory, "session.json"), "{broken", "utf8");

    expect(store.getHistory(session.id)).toEqual(firstHistory);
    expect(store.getSession(session.id)).toEqual(session);

    store.saveHistory(session.id, [
      ...firstHistory,
      {
        id: "msg-recovered",
        role: "assistant",
        createdAt: "2026-07-13T00:00:02.000Z",
        content: [{ type: "text", text: "recovered" }],
      },
    ]);
    store.updateSession({ ...session, title: "Recovered" });

    expect(
      JSON.parse(readFileSync(join(directory, "history.json.bak"), "utf8")),
    ).toEqual(firstHistory);
    expect(
      JSON.parse(readFileSync(join(directory, "session.json.bak"), "utf8")),
    ).toEqual(session);
  });

  it("journals tail updates after stable snapshots and recovers a partial final record", () => {
    const store = new SessionStore(tempDir);
    const session = store.createSession("deepseek", "deepseek-flash");
    const message = (id: string, text: string) => ({
      id,
      role: "assistant" as const,
      createdAt: "2026-07-13T00:00:00.000Z",
      content: [{ type: "text" as const, text }],
    });
    store.saveHistory(session.id, [message("one", "one")]);
    store.saveHistory(session.id, [
      message("one", "one"),
      message("two", "two"),
    ]);
    const latest = [
      message("one", "one"),
      message("two", "two updated"),
      message("three", "three"),
    ];
    store.saveHistory(session.id, latest);

    const journalPath = join(
      tempDir,
      ".cobun",
      "sessions",
      session.id,
      "history.jsonl",
    );
    expect(existsSync(journalPath)).toBe(true);
    expect(store.getHistory(session.id)).toEqual(latest);
    writeFileSync(
      journalPath,
      `${readFileSync(journalPath, "utf8")}{partial`,
      "utf8",
    );
    expect(store.getHistory(session.id)).toEqual(latest);
  });

  it("keeps a cold writer's history atomic across checkpoint and journal replacement", () => {
    const store = new SessionStore(tempDir);
    const id = store.createSession("fixture", "fixture").id;
    const message = (text: string) => ({
      id: text,
      role: "user" as const,
      createdAt: "2026-07-13T00:00:00.000Z",
      content: [{ type: "text" as const, text }],
    });
    const previous = ["A", "B", "C"].map(message);
    const next = ["Z", "B", "C", "D"].map(message);
    for (let length = 1; length <= previous.length; length++)
      store.saveHistory(id, previous.slice(0, length));
    const file = join(tempDir, ".cobun", "sessions", id, "history.jsonl");
    appendFileSync(file, "{partial");
    const oldJournal = readFileSync(file);
    new SessionStore(tempDir).saveHistory(id, next);
    const newJournal = readFileSync(file);
    expect(new SessionStore(tempDir).getHistory(id)).toEqual(next);

    // The durable state immediately after replacing the snapshot, before replacing the journal.
    writeFileSync(file, oldJournal);
    expect(new SessionStore(tempDir).getHistory(id)).toEqual(previous);
    writeFileSync(file, newJournal);
    expect(new SessionStore(tempDir).getHistory(id)).toEqual(next);
    const again = [...next, message("E")];
    new SessionStore(tempDir).saveHistory(id, again);
    expect(new SessionStore(tempDir).getHistory(id)).toEqual(again);
  });

  it("ignores malformed history files at the external boundary", () => {
    const store = new SessionStore(tempDir);
    const session = store.createSession("deepseek", "deepseek-flash");
    const historyFile = join(
      tempDir,
      ".cobun",
      "sessions",
      session.id,
      "history.json",
    );
    writeFileSync(historyFile, JSON.stringify([{ role: "assistant" }]), "utf8");

    expect(store.getHistory(session.id)).toEqual([]);
  });

  it("rejects unsafe or non-JSON history metadata without replacing history", () => {
    const store = new SessionStore(tempDir);
    const session = store.createSession("deepseek", "deepseek-flash");
    const validHistory = [
      {
        id: "msg-user",
        role: "user",
        createdAt: "2026-07-13T00:00:00.000Z",
        content: [{ type: "text", text: "hello" }],
      },
    ];
    store.saveHistory(session.id, validHistory);

    const unsafeMetadata: unknown = JSON.parse(
      '{"__proto__":{"polluted":true}}',
    );
    expect(() =>
      store.saveHistory(session.id, [
        {
          ...validHistory[0],
          metadata: unsafeMetadata,
        },
      ])
    ).toThrow();
    expect(() =>
      store.saveHistory(session.id, [
        {
          ...validHistory[0],
          metadata: { invalid: BigInt(1) },
        },
      ])
    ).toThrow();
    expect(() =>
      store.saveHistory(session.id, [
        {
          id: "msg-tool-call",
          role: "assistant",
          createdAt: "2026-07-13T00:00:01.000Z",
          content: [
            {
              type: "tool_call",
              toolCall: {
                id: "tc-invalid",
                name: "shell",
                arguments: "{invalid-json",
              },
            },
          ],
        },
      ])
    ).toThrow();
    expect(store.getHistory(session.id)).toEqual(validHistory);
  });

  it("skips corrupt and cross-session event log lines", () => {
    const store = new SessionStore(tempDir);
    const session = store.createSession("deepseek", "deepseek-flash");
    const otherSession = store.createSession("deepseek", "deepseek-flash");
    store.appendEvent(session.id, "valid_event", { ok: true });
    const eventFile = join(
      tempDir,
      ".cobun",
      "sessions",
      session.id,
      "events.jsonl",
    );
    appendFileSync(
      eventFile,
      [
        "not-json",
        JSON.stringify({
          id: "evt_cross_session",
          sessionId: otherSession.id,
          type: "foreign_event",
          payload: null,
          createdAt: "2026-07-13T00:00:00.000Z",
        }),
        JSON.stringify({
          id: "evt_invalid_date",
          sessionId: session.id,
          type: "invalid_event",
          payload: null,
          createdAt: "yesterday",
        }),
        "",
      ].join("\n"),
      "utf8",
    );

    expect(store.getEvents(session.id).map((event) => event.type)).toEqual([
      "valid_event",
    ]);
  });

  it("rejects traversal session ids before deleting anything", () => {
    const store = new SessionStore(tempDir);
    const outside = join(tempDir, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "keep.txt"), "keep", "utf8");

    expect(() => store.deleteSession("../../outside")).toThrow(
      /Invalid CoBun session id/,
    );
    expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("keep");
  });

  it("ignores a session file whose id does not match its directory", () => {
    const store = new SessionStore(tempDir);
    const session = store.createSession("deepseek", "v4-pro");
    const sessionFile = join(
      tempDir,
      ".cobun",
      "sessions",
      session.id,
      "session.json",
    );
    writeFileSync(
      sessionFile,
      JSON.stringify({ ...session, id: "sess_friendly-panda-123" }),
      "utf8",
    );

    expect(store.getSession(session.id)).toBeUndefined();
    expect(store.listSessions()).toEqual([]);
  });

  it("fails closed instead of overwriting a future session snapshot", () => {
    const store = new SessionStore(tempDir);
    const session = store.createSession("deepseek", "v4-pro");
    const sessionFile = join(
      tempDir,
      ".cobun",
      "sessions",
      session.id,
      "session.json",
    );
    const future = { ...session, schemaVersion: 2, futureField: "preserve" };
    writeFileSync(sessionFile, JSON.stringify(future), "utf8");

    expect(() => store.getSession(session.id)).toThrow(
      /unsupported schema version 2/,
    );
    expect(JSON.parse(readFileSync(sessionFile, "utf8"))).toEqual(future);
  });

  it("refuses to recursively delete a symbolic-link session directory", () => {
    const store = new SessionStore(tempDir);
    const root = join(tempDir, ".cobun", "sessions");
    const outside = join(tempDir, "outside-session");
    const id = "sess_friendly-panda-123";
    mkdirSync(root, { recursive: true });
    mkdirSync(outside);
    writeFileSync(join(outside, "keep.txt"), "keep", "utf8");

    try {
      symlinkSync(
        outside,
        join(root, id),
        process.platform === "win32" ? "junction" : "dir",
      );
    } catch {
      return;
    }

    expect(() => store.deleteSession(id)).toThrow();
    expect(existsSync(join(outside, "keep.txt"))).toBe(true);
  });

  it("rejects a session root redirected outside the workspace", () => {
    const cobunDir = join(tempDir, ".cobun");
    const outside = join(tempDir, "..", `outside-${Date.now()}`);
    mkdirSync(cobunDir);
    mkdirSync(outside);

    try {
      symlinkSync(
        outside,
        join(cobunDir, "sessions"),
        process.platform === "win32" ? "junction" : "dir",
      );
    } catch {
      rmSync(outside, { recursive: true, force: true });
      return;
    }

    try {
      const store = new SessionStore(tempDir);
      expect(() => store.createSession("deepseek", "deepseek-flash")).toThrow(
        /outside workspace boundary|real directory/,
      );
      expect(store.listSessions()).toEqual([]);
      expect(readdirSync(outside)).toEqual([]);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("validates creation and updates before replacing session metadata", () => {
    const store = new SessionStore(tempDir);
    expect(() => store.createSession("", "deepseek-flash")).toThrow();
    expect(existsSync(join(tempDir, ".cobun"))).toBe(false);

    const session = store.createSession("deepseek", "deepseek-flash");
    expect(() => store.updateSession({ ...session, totalInputTokens: -1 })).toThrow();
    expect(store.getSession(session.id)).toEqual(session);
    store.updateSession({ ...session, totalInputTokens: 2 });
    expect(store.getSession(session.id)?.totalInputTokens).toBe(2);
    expect(
      readdirSync(join(tempDir, ".cobun", "sessions", session.id)).filter(
        (file) => file.endsWith(".tmp"),
      ),
    ).toEqual([]);
  });
});

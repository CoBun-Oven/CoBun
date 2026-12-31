import { describe, it, expect } from "../../../../scripts/testing/support.mjs";
import {
  appendToolVisualObservation,
  collectToolVisualAttachments,
  type ToolVisualAttachment,
  formatVerificationDetail,
  isTaskInstructionMessage,
  isVolatileContextMessage,
  MessageBuilder,
  sanitizeVisualObservationsForModel,
  TASK_STATE_DELTA_MESSAGE_KIND,
  TOOL_VISUAL_OBSERVATION_MESSAGE_KIND,
} from "./MessageBuilder.js";
import { createInitialState } from "./AgentState.js";
import type { ContextPack } from "@cobun-oven/context-engine";
import type { CoBunMessage } from "@cobun-oven/model-providers";

function createProjectIndex(): ContextPack["projectIndex"] {
  return {
    root: "/workspace",
    detectedLanguages: ["typescript"],
    frameworks: ["vitest"],
    entrypoints: [],
    packageManager: "pnpm",
    testCommands: [],
    lintCommands: [],
    buildCommands: [],
    importantFiles: [],
    ignoredFiles: [],
    generatedAt: "2026-06-29T00:00:00.000Z",
  };
}

function textAt(message: CoBunMessage, blockIndex = 0): string {
  const block = message.content[blockIndex];
  if (!block || block.type !== "text") {
    throw new Error(`Expected text content block at index ${blockIndex}.`);
  }
  return block.text;
}

describe("MessageBuilder prompt caching", () => {
  it("attributes files only to the exact request block and never copies excerpts into diagnostics", () => {
    const state = createInitialState("s", "hello");
    const user = MessageBuilder.userTurn("hello", []);
    state.history = [user];
    const { messages } = MessageBuilder.build("System", state, {
      projectIndex: createProjectIndex(),
      projectInstructions: "",
      relevantFiles: [{
        path: "app.ts",
        reason: "Mentioned with @file",
        excerpt: "private contents",
      }],
      recentChanges: "",
      currentDiff: "",
      previousErrors: "",
      tokenBudget: { max: 2000, usedEstimate: 20 },
    });
    expect(MessageBuilder.requestSources(messages, user.id)).toEqual([{
      path: "app.ts",
      readOnly: false,
      mentioned: true,
      excerpt: true,
    }]);
    expect(MessageBuilder.requestSources(structuredClone(messages), user.id)).toBeUndefined();
    expect(MessageBuilder.requestSources([user], user.id)).toBeUndefined();
  });
  it("builds a persisted user turn without embedding browser routing in visible text", () => {
    const message = MessageBuilder.userTurn("Inspect this page", [], {
      browserAttached: true,
    });
    expect(message.role).toBe("user");
    expect(textAt(message)).toBe("Inspect this page");
    expect(message.metadata).toEqual({ browserAttached: true });
  });
  it("reads historical browser attachment metadata without advertising a retired tool", () => {
    const state = createInitialState(
      "session-browser",
      "What is on this page?",
    );
    state.history = [
      {
        id: "browser-request",
        role: "user",
        createdAt: new Date().toISOString(),
        content: [{ type: "text", text: "What is on this page?" }],
        metadata: { browserAttached: true },
      },
    ];
    const context: ContextPack = {
      projectIndex: createProjectIndex(),
      projectInstructions: "",
      relevantFiles: [],
      recentChanges: "",
      currentDiff: "",
      previousErrors: "",
      tokenBudget: { max: 2000, usedEstimate: 100 },
    };
    const built = MessageBuilder.build("System", state, context);
    expect(textAt(built.messages[0])).not.toContain("Attached Browser Page");
    expect(textAt(built.messages[0])).not.toContain("browser_preview");
    expect(built.messages[0].metadata?.kind).toBe("cobun_volatile_context");
    expect(textAt(built.messages[1])).toBe("What is on this page?");
    expect(built.messages[1].metadata?.browserAttached).toBe(true);
    state.history = built.messages;
    expect(MessageBuilder.build("System", state, context).messages).toEqual(
      built.messages,
    );
  });
  it("places a full-read requirement outside a truncated Skill excerpt", () => {
    const state = createInitialState("skill-test", "$review");
    state.history = [
      {
        id: "skill-request",
        role: "user",
        createdAt: new Date().toISOString(),
        content: [{ type: "text", text: "$review" }],
      },
    ];
    const context: ContextPack = {
      projectIndex: createProjectIndex(),
      projectInstructions: "",
      relevantFiles: [],
      recentChanges: "",
      currentDiff: "",
      previousErrors: "",
      tokenBudget: { max: 2000, usedEstimate: 100 },
      activeSkills: [
        {
          name: "review",
          description: "Review",
          path: "/review/SKILL.md",
          rootDir: "/review",
          content: "Partial procedure",
          activation: "explicit",
          loadedBytes: 17,
          truncated: true,
        },
      ],
    };
    const result = MessageBuilder.build("System", state, context);
    const text = result.messages
      .map((message) =>
        message.content
          .filter((block) => block.type === "text")
          .map((block) => block.text)
          .join("\n")
      )
      .join("\n");
    expect(text).toContain(
      "INCOMPLETE SKILL: Read skill://review/SKILL.md completely",
    );
    expect(text.indexOf("INCOMPLETE SKILL")).toBeLessThan(
      text.indexOf("Partial procedure"),
    );
  });
  it("keeps the system stable and inserts volatile context before the current user request", () => {
    const state = createInitialState("session-123", "杭州今天天气");
    state.history = [
      {
        id: "msg-1",
        role: "user",
        createdAt: new Date().toISOString(),
        content: [{ type: "text", text: "杭州今天天气" }],
      },
    ];

    const context: ContextPack = {
      projectIndex: createProjectIndex(),
      projectInstructions: "Use spaces.",
      relevantFiles: [
        {
          path: "src/index.ts",
          reason: "entrypoint",
          summary: "entry point file",
          excerpt: "console.log('hello');",
        },
      ],
      recentChanges: "",
      currentDiff: "",
      previousErrors: "",
      codebaseContext: "RAG context A",
      tokenBudget: { max: 128000, usedEstimate: 100 },
    };

    const build = MessageBuilder.build("System Prompt Base", state, context, {
      now: new Date(2026, 5, 29, 10, 30, 5),
      repoMapText: "src/index.ts -> main",
    });

    expect(build.system).toBe("System Prompt Base");
    expect(build.system).not.toContain("RAG context A");
    expect(build.messages).toHaveLength(2);

    const contextMessage = build.messages[0];
    const contextText = textAt(contextMessage);
    expect(contextMessage.metadata).toMatchObject({
      kind: "cobun_volatile_context",
      forMessageId: "msg-1",
    });
    expect(contextText).toContain("### Runtime Context");
    expect(contextText).toContain("Current local date: 2026-06-29");
    expect(contextText).toContain("Current local time: 10:30:05");
    expect(contextText).toContain(
      "Resolve relative dates such as today, tomorrow, yesterday",
    );
    expect(contextText).toContain(
      "trust live results over model training memory",
    );
    expect(contextText).toContain(
      "If every lookup fails or reports low confidence",
    );
    expect(contextText).toContain(
      "never infer that nothing happened, that sources have not updated",
    );
    expect(contextText).toContain("RAG context A");
    expect(contextText).toContain("### Repository Map");
    expect(contextText).toContain("src/index.ts -> main");
    expect(contextText).toContain("console.log('hello');");
    expect(contextText).not.toContain("Use spaces.");
    expect(contextText.indexOf("### Runtime Context")).toBeGreaterThan(
      contextText.indexOf("### Relevant Files Excerpts"),
    );
    expect(contextText.indexOf("File: src/index.ts")).toBeLessThan(
      contextText.indexOf("### Codebase Context"),
    );

    const lastMsgText = textAt(build.messages[1]);
    expect(lastMsgText).toBe("杭州今天天气");
    expect(build.contextChanged).toBe(true);
  });

  it("keeps non-time-sensitive volatile context date-only for cache reuse", () => {
    const state = createInitialState("session-123", "fix the bug");
    state.history = [
      {
        id: "msg-fix",
        role: "user",
        createdAt: new Date().toISOString(),
        content: [{ type: "text", text: "fix the bug" }],
      },
    ];
    const context: ContextPack = {
      projectIndex: createProjectIndex(),
      projectInstructions: "",
      relevantFiles: [],
      recentChanges: "",
      currentDiff: "",
      previousErrors: "",
      codebaseContext: "",
      tokenBudget: { max: 128000, usedEstimate: 100 },
    };

    const build = MessageBuilder.build("System Prompt Base", state, context, {
      now: new Date(2026, 5, 29, 10, 30, 5),
    });

    const contextText = textAt(build.messages[0]);
    expect(build.system).toBe("System Prompt Base");
    expect(contextText).toContain("Current local date: 2026-06-29");
    expect(contextText).not.toContain("Current local time:");
    expect(contextText).not.toContain("Current ISO time:");
  });

  it("refreshes the current task state without rebuilding compacted excerpts", () => {
    const state = createInitialState("session-123", "Deliver original task");
    const user = MessageBuilder.userTurn(state.task, []);
    const context: ContextPack = {
      projectIndex: createProjectIndex(),
      projectInstructions: "",
      relevantFiles: [],
      recentChanges: "",
      currentDiff: "",
      previousErrors: "",
      codebaseContext: "Full repository excerpts",
      tokenBudget: { max: 2000, usedEstimate: 100 },
    };
    state.history = [user];
    const first = MessageBuilder.build("System", state, context, {
      sessionGoal: "Old goal",
      taskPlan: ["[pending] Verify CLI"],
    });
    const compacted = {
      ...first.messages[0],
      content: [{ type: "text" as const, text: "Bounded excerpts" }, first.messages[0].content[1]],
    };
    const notice: CoBunMessage = {
      ...MessageBuilder.userTurn("Background task finished", []),
      metadata: { kind: "background_task_notification" },
    };
    state.history = [compacted, user, notice];

    const second = MessageBuilder.build("System", state, context, {
      sessionGoal: "Updated goal",
      taskPlan: ["[completed] Verify CLI"],
    });

    expect(second.contextChanged).toBe(true);
    expect(second.messages).toHaveLength(3);
    expect(textAt(second.messages[0])).toBe("Bounded excerpts");
    expect(textAt(second.messages[0], 1)).toContain("Updated goal");
    expect(textAt(second.messages[0], 1)).toContain("[completed] Verify CLI");
    expect(textAt(second.messages[0], 1)).not.toContain("[pending]");
    expect(second.messages[1]).toEqual(user);
    expect(second.messages[2]).toEqual(notice);
  });

  it("should keep messages stable across multiple turns and steps", () => {
    const state = createInitialState("session-123", "run tests");
    state.history = [
      {
        id: "msg-1",
        role: "user",
        createdAt: new Date().toISOString(),
        content: [{ type: "text", text: "decorated user message from Turn 1" }],
      },
      {
        id: "msg-2",
        role: "assistant",
        createdAt: new Date().toISOString(),
        content: [{ type: "text", text: "done" }],
      },
      {
        id: "msg-3",
        role: "user",
        createdAt: new Date().toISOString(),
        content: [{ type: "text", text: "run tests" }],
      },
    ];

    const context: ContextPack = {
      projectIndex: createProjectIndex(),
      projectInstructions: "",
      relevantFiles: [],
      recentChanges: "",
      currentDiff: "",
      previousErrors: "",
      codebaseContext: "RAG context B",
      tokenBudget: { max: 128000, usedEstimate: 100 },
    };

    const build = MessageBuilder.build("System Prompt Base", state, context);

    expect(build.system).toBe("System Prompt Base");
    expect(build.system).not.toContain("RAG context B");
    expect(build.messages.length).toBe(4);
    expect(textAt(build.messages[0])).toBe(
      "decorated user message from Turn 1",
    );
    expect(textAt(build.messages[1])).toBe("done");
    expect(textAt(build.messages[2])).toContain("RAG context B");
    expect(textAt(build.messages[3])).toBe("run tests");

    state.history = build.messages;
    const repeated = MessageBuilder.build("System Prompt Base", state, context);
    expect(repeated.messages).toHaveLength(4);
    expect(repeated.contextChanged).toBe(false);
    expect(repeated.messages).toEqual(build.messages);
  });

  it("appends mid-turn task state deltas at the tail after tool turns so the KV prefix stays byte-identical", () => {
    const state = createInitialState("session-kv", "Implement caching");
    const user = MessageBuilder.userTurn(state.task, []);
    const context: ContextPack = {
      projectIndex: createProjectIndex(),
      projectInstructions: "",
      relevantFiles: [],
      recentChanges: "",
      currentDiff: "",
      previousErrors: "",
      codebaseContext: "Stable repo excerpts",
      tokenBudget: { max: 2000, usedEstimate: 100 },
    };
    state.history = [user];
    const initial = MessageBuilder.build("System", state, context, {
      now: new Date(2026, 5, 29, 10, 0, 0),
      sessionGoal: "Keep cache hit rate high",
      taskPlan: ["[in_progress] Audit cache"],
    });
    const assistant: CoBunMessage = {
      id: "assistant-1",
      role: "assistant",
      createdAt: new Date().toISOString(),
      content: [{ type: "text", text: "Running tool." }],
    };
    state.history = [...initial.messages, assistant];

    const updated = MessageBuilder.build("System", state, context, {
      now: new Date(2026, 5, 29, 10, 1, 0),
      sessionGoal: "Keep cache hit rate high",
      taskPlan: ["[completed] Audit cache", "[in_progress] Add tests"],
    });

    expect(updated.contextChanged).toBe(true);
    expect(updated.messages).toHaveLength(initial.messages.length + 2);
    // Prefix before the tail delta must remain byte-identical!
    expect(updated.messages.slice(0, initial.messages.length)).toEqual(initial.messages);
    const delta = updated.messages.at(-1)!;
    expect(delta.metadata?.kind).toBe(TASK_STATE_DELTA_MESSAGE_KIND);
    expect(isVolatileContextMessage(delta)).toBe(true);
    expect(textAt(delta)).toContain("[in_progress] Add tests");

    state.history = updated.messages;
    const repeated = MessageBuilder.build("System", state, context, {
      now: new Date(2026, 5, 29, 10, 2, 0),
      sessionGoal: "Keep cache hit rate high",
      taskPlan: ["[completed] Audit cache", "[in_progress] Add tests"],
    });
    expect(repeated.contextChanged).toBe(false);
    expect(repeated.messages).toEqual(updated.messages);
  });

  it("appends explicit goal and plan clears without rewriting a sent turn", () => {
    const state = createInitialState("session-state-clear", "Continue the current task");
    const user = MessageBuilder.userTurn(state.task, []);
    const context: ContextPack = {
      projectIndex: createProjectIndex(),
      projectInstructions: "",
      relevantFiles: [],
      recentChanges: "",
      currentDiff: "",
      previousErrors: "",
      tokenBudget: { max: 2000, usedEstimate: 100 },
    };
    state.history = [user];
    const initial = MessageBuilder.build("System", state, context, {
      sessionGoal: "Original goal",
      taskPlan: ["[in_progress] Original plan"],
    });
    state.history = [...initial.messages, {
      id: "signed-assistant",
      role: "assistant",
      createdAt: user.createdAt,
      content: [{ type: "thinking", text: "prior reasoning", signature: "fixture-sig" }],
    }];
    const preservePrefix = (
      options: Parameters<typeof MessageBuilder.build>[3],
      expected: string[],
    ) => {
      const before = state.history;
      const updated = MessageBuilder.build("System", state, context, options);
      expect(updated.contextChanged).toBe(true);
      expect(updated.messages.slice(0, -1)).toEqual(before);
      expect(updated.messages.at(-1)?.metadata?.kind).toBe(TASK_STATE_DELTA_MESSAGE_KIND);
      for (const text of expected) expect(textAt(updated.messages.at(-1)!)).toContain(text);
      state.history = JSON.parse(JSON.stringify(updated.messages));
      expect(MessageBuilder.build("System", state, context, options)).toMatchObject({
        contextChanged: false,
        messages: state.history,
      });
    };
    preservePrefix({ taskPlan: ["[in_progress] Original plan"] }, [
      "No active session goal.",
      "Original plan",
    ]);
    preservePrefix({ taskPlan: [] }, ["No active session goal.", "No active task plan."]);
    preservePrefix({ sessionGoal: "Replacement goal" }, [
      "Replacement goal",
      "No active task plan.",
    ]);
    expect(state.history.filter(isTaskInstructionMessage)).toEqual([user]);
  });

  it("appends freshly cleared state when a persisted turn has legacy or missing context", () => {
    const context: ContextPack = {
      projectIndex: createProjectIndex(),
      projectInstructions: "",
      relevantFiles: [],
      recentChanges: "",
      currentDiff: "",
      previousErrors: "",
      tokenBudget: { max: 2000, usedEstimate: 100 },
    };
    for (const hasLegacyContext of [true, false]) {
      const state = createInitialState("session-state-imported", "Continue the imported task");
      const user = MessageBuilder.userTurn(state.task, []);
      const legacy: CoBunMessage = {
        id: "msg_context_" + user.id,
        role: "user",
        createdAt: user.createdAt,
        content: [{ type: "text", text: "Imported context and a prior goal" }],
      };
      state.history = [...(hasLegacyContext ? [legacy] : []), user, {
        id: "old-assistant",
        role: "assistant",
        createdAt: user.createdAt,
        content: [{ type: "text", text: "Started." }],
      }];
      const migrated = MessageBuilder.build("System", state, context);
      expect(migrated.messages.slice(0, -1)).toEqual(state.history);
      const last = migrated.messages.at(-1)!;
      expect(last.content.map(block => block.type === "text" ? block.text : "").join(""))
        .toContain("No active task plan.");
      state.history = migrated.messages;
      expect(MessageBuilder.build("System", state, context).contextChanged).toBe(false);
    }
  });

  it("excludes tool visual observation messages from primary task instructions", () => {
    expect(
      isTaskInstructionMessage({
        id: "msg_tool_visual_1",
        role: "user",
        createdAt: "2026-06-29T00:00:00.000Z",
        content: [
          { type: "text", text: "Visual snapshot" },
          { type: "image", mediaType: "image/jpeg", data: "abc" },
        ],
        metadata: { kind: TOOL_VISUAL_OBSERVATION_MESSAGE_KIND },
      }),
    ).toBe(false);
  });

  it("omits image blocks for non-vision models and prunes older visual snapshots to keep only the latest 2", () => {
    const sample = [{
      toolName: "browser_screenshot",
      image: { type: "image" as const, mediaType: "image/jpeg" as const, data: "ZmFrZQ==" },
    }];
    const textHistory: CoBunMessage[] = [];
    appendToolVisualObservation(textHistory, "v-text", sample, false);
    expect(textHistory).toHaveLength(1);
    expect(textHistory[0]?.content.some((block) => block.type === "image")).toBe(false);

    const visionHistory: CoBunMessage[] = [];
    appendToolVisualObservation(visionHistory, "v1", sample, true);
    appendToolVisualObservation(visionHistory, "v2", sample, true);
    appendToolVisualObservation(visionHistory, "v3", sample, true);
    expect(visionHistory[0]?.content.some((block) => block.type === "image")).toBe(false);
    expect(visionHistory[1]?.content.some((block) => block.type === "image")).toBe(true);
    expect(visionHistory[2]?.content.some((block) => block.type === "image")).toBe(true);

    const state = createInitialState("s-vis", "Inspect page");
    state.history = [
      {
        id: "msg_user_1",
        role: "user",
        createdAt: "2026-06-29T00:00:00.000Z",
        content: [{ type: "text", text: "Inspect page" }],
      },
      ...visionHistory,
    ];
    const downgraded = sanitizeVisualObservationsForModel(state.history, false);
    const hasAnyImage = downgraded.some((m) => m.content.some((block) => block.type === "image"));
    expect(hasAnyImage).toBe(false);
    // Original history keeps retained images if the user switches back to a vision model.
    expect(visionHistory[2]?.content.some((block) => block.type === "image")).toBe(true);
  });

  it("formats verification_ended results when summary is absent", () => {
    const detail = formatVerificationDetail({
      results: {
        suite: "unit",
        error: "1 test failed",
        fileBoundsViolation: "outside.ts",
        missingRequiredFile: "dist/index.js",
        checks: [{ name: "lint", success: false, error: "unused var" }],
      },
    });
    expect(detail).toContain("suite: unit");
    expect(detail).toContain("1 test failed");
    expect(detail).toContain("file bounds: outside.ts");
    expect(detail).toContain("missing required file: dist/index.js");
    expect(detail).toContain("lint");
  });
});

it("retains the first four images by requested order under reverse completion", () => {
  const observations: ToolVisualAttachment[] = [];
  for (const index of [4, 3, 2, 1, 0]) {
    const visualAttachments = ["left", "right"].map(name => ({
      type: "image",
      mediaType: "image/png",
      data: "aW1hZ2U=",
      name: index + "-" + name,
    }));
    collectToolVisualAttachments(
      observations,
      "reader",
      { ok: true, metadata: { visualAttachments } },
      4,
      index,
    );
    expect(observations.length).toBeLessThanOrEqual(4);
  }
  expect(observations.map(entry => entry.image.name)).toEqual([
    "0-left",
    "0-right",
    "1-left",
    "1-right",
  ]);
});

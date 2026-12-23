import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CONFIG } from "@cobun-oven/config";
import { SessionStore } from "@cobun-oven/session";
import { expect, it } from "../../../../scripts/testing/support.mjs";
import { chatMediaRoot, chatMediaTools, generatedMedia } from "./GeneratedMedia.js";
import { WebUiApprovalBroker } from "./webui/WebUiApprovalBroker.js";
import { workbenchRequest } from "./webui/WorkbenchFiles.js";

it("requires an approval and ties generated media to its original reply and session", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-chat-media-"));
  const saved = process.env.COBUN_IMAGE_BASE_URL;
  process.env.COBUN_IMAGE_BASE_URL = "https://media.example.org/v1";
  try {
    const store = new SessionStore(cwd);
    const sessionId = store.createSession("local", "example").id;
    const approval = new WebUiApprovalBroker();
    const context = { cwd, sessionId, config: DEFAULT_CONFIG };
    const input = { path: "湖.png", prompt: "A lake" };
    let submitted = 0;
    const tools = chatMediaTools(context, store, "reply", {
      run: async (_tool, _value, ctx) => {
        ++submitted;
        expect(ctx.cwd).toBe(await chatMediaRoot(cwd, sessionId));
        return {
          ok: true,
          metadata: { imageSha256: "a".repeat(64) },
          data: { path: input.path, status: "saved" },
        };
      },
    }, approval);
    const tool = tools.find(tool => tool.definition.name === "generate_image")!;
    const signal = new AbortController().signal;
    const denied = tool.execute(input, signal);
    approval.respond({ id: approval.getPending()!.id, approved: false });
    await expect(denied).rejects.toThrow("declined");
    expect(submitted).toBe(0);
    const allowed = tool.execute(input, signal);
    approval.respond({ id: approval.getPending()!.id, approved: true });
    await allowed;
    expect(submitted).toBe(1);
    const record = store.getToolCalls(sessionId)[0]!;
    expect(JSON.parse(record.outputJson!).metadata.imageSha256).toBe("a".repeat(64));
    expect(generatedMedia(record)).toEqual({ media: input.path, messageId: "reply" });
    expect(generatedMedia({ ...record, status: "failed" })).toBeUndefined();
    expect(generatedMedia({ ...record, toolName: "generate_video" })).toBeUndefined();
    expect(
      generatedMedia({ ...record, outputJson: record.outputJson!.replace("湖.png", "../湖.png") }),
    ).toBeUndefined();
    expect(store.getToolCalls("unrelated")).toHaveLength(0);
    const alternate = await chatMediaRoot(cwd, "unrelated", true);
    expect(alternate).not.toBe(await chatMediaRoot(cwd, sessionId));
    let active = sessionId;
    const changed = workbenchRequest(
      {
        cwd,
        port: 0,
        open: false,
        config: DEFAULT_CONFIG,
        workspaceMode: "chat",
        loop: {
          getSessionId: () => active,
          getSessionReview: () => ({
            fileChanges: [],
            verification: [],
            checkpoints: [],
            toolCalls: [record],
          }),
        },
      },
      { action: "preview", path: input.path },
      async () => [],
      () => true,
    );
    active = "unrelated";
    await expect(changed).rejects.toThrow("Workspace changed");
  } finally {
    if (saved === undefined) delete process.env.COBUN_IMAGE_BASE_URL;
    else process.env.COBUN_IMAGE_BASE_URL = saved;
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("uses just one approval and one paid request per asynchronous Chat output", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-chat-poll-"));
  const previous = process.env;
  try {
    process.env = {
      ...previous,
      COBUN_MEDIA_PROVIDER: "runway",
      COBUN_MEDIA_BASE_URL: "https://example.test/v1",
    };
    for (const kind of ["IMAGE", "VIDEO"])
      for (const field of ["BASE_URL", "PROVIDER", "MODEL"])
        delete process.env["COBUN_" + kind + "_" + field];
    const store = new SessionStore(cwd);
    const sessionId = store.createSession("local", "example").id;
    const approval = new WebUiApprovalBroker();
    const context = { cwd, sessionId, config: DEFAULT_CONFIG };
    const job = "id." + "a".repeat(32);
    for (const [kind, path] of [["image", "lake.png"], ["video", "lake.mp4"]]) {
      const messageId = "reply-" + kind;
      const calls: unknown[] = [];
      const tools = chatMediaTools(context, store, messageId, {
        run: async (_tool, value) => {
          calls.push(value);
          return {
            ok: true,
            data: calls.length === 1 ? { status: "pending", job, path } : { status: "saved", path },
          };
        },
      }, approval);
      const tool = tools.find(tool => tool.definition.name === "generate_" + kind)!;
      const input = { path, prompt: "A lake" };
      const signal = new AbortController().signal;
      expect(tool.definition.inputSchema.safeParse({ path, job }).success).toBe(false);
      await expect(tool.execute({ path, job }, signal)).rejects.toThrow();
      await expect(tool.execute({ path }, signal)).rejects.toThrow("No pending job");
      await expect(tool.execute(input, AbortSignal.abort())).rejects.toThrow();
      expect(calls).toEqual([]);
      expect(approval.getPending()).toBeUndefined();
      const result = tool.execute(input, signal);
      approval.respond({ id: approval.getPending()!.id, approved: true });
      expect(JSON.parse(await result)).toEqual({ status: "saved", path });
      expect(calls).toEqual([input, { path, job }]);
      const records = store.getToolCalls(sessionId).filter(item =>
        item.toolName === tool.definition.name
      );
      expect(records).toHaveLength(1);
      expect(generatedMedia(records[0])).toEqual({ media: path, messageId });
    }
  } finally {
    process.env = previous;
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("recovers an interrupted paid job by path across Chat turns without a second submission", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-chat-resume-"));
  const previous = process.env;
  try {
    process.env = {
      ...previous,
      COBUN_VIDEO_PROVIDER: "xai",
      COBUN_VIDEO_BASE_URL: "https://example.test/v1",
    };
    const store = new SessionStore(cwd);
    const sessionId = store.createSession("local", "example").id;
    const approval = new WebUiApprovalBroker();
    const job = "video-42." + "b".repeat(32);
    const path = "clip.mp4";
    const input = { path, prompt: "A flying bird" };
    const calls: unknown[] = [];
    const turn = (id: string, session = sessionId) =>
      chatMediaTools(
        { cwd, sessionId: session, config: DEFAULT_CONFIG },
        new SessionStore(cwd),
        id,
        {
          run: async (_tool, value) => {
            calls.push(value);
            if (calls.length === 1) return { ok: true, data: { status: "pending", path, job } };
            if (calls.length === 2 || calls.length === 3)
              return { ok: false, metadata: { resume: true } };
            if (calls.length === 4)
              return { ok: true, data: { status: "saved", path: "other.mp4" } };
            if (calls.length === 5)
              return {
                ok: true,
                data: { status: "pending", path, job: "other." + "c".repeat(32) },
              };
            return { ok: true, data: { status: "saved", path } };
          },
        },
        approval,
      ).find(tool => tool.definition.name === "generate_video")!;
    const signal = new AbortController().signal;
    const first = turn("one").execute(input, signal);
    expect(approval.getPending()?.reason).toContain("Grok Imagine");
    approval.respond({ id: approval.getPending()!.id, approved: true });
    const response = await first;
    expect(JSON.parse(response).status).toBe("pending");
    expect(response).not.toContain(job);
    expect(store.getToolCalls(sessionId)).toHaveLength(0);
    expect(JSON.stringify(store.getEvents(sessionId))).not.toContain(input.prompt);
    expect(turn("other", store.createSession("local", "example").id).definition.description).not
      .toContain(path);
    const next = turn("two");
    expect(next.definition.description).toContain(path);
    expect(next.definition.description).not.toContain(job);
    await expect(next.execute(input, signal)).rejects.toThrow("Already submitted");
    await expect(next.execute({ path, job }, signal)).rejects.toThrow();
    expect(JSON.parse(await next.execute({ path }, signal)).status).toBe("pending");
    await expect(next.execute({ path }, signal)).rejects.toThrow("Unexpected media destination");
    await expect(next.execute({ path }, signal)).rejects.toThrow("Unexpected media job");
    expect(store.getToolCalls(sessionId)).toHaveLength(0);
    expect(JSON.parse(await next.execute({ path }, signal)).status).toBe("saved");
    expect(calls).toEqual([input, ...Array.from({ length: 5 }, () => ({ path, job }))]);
    expect(turn("three").definition.description).not.toContain(path);
    expect(generatedMedia(store.getToolCalls(sessionId)[0])).toEqual({
      media: path,
      messageId: "two",
    });
  } finally {
    process.env = previous;
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("discloses the actual Hearth model and original on an edit without exposing bytes", async () => {
  const { HEARTH_BASE_URL } = await import("@cobun-oven/config");
  const cwd = mkdtempSync(join(tmpdir(), "cb-chat-reference-"));
  try {
    const store = new SessionStore(cwd);
    const sessionId = store.createSession("local", "hearth").id;
    const config = structuredClone(DEFAULT_CONFIG);
    config.language = "zh";
    config.provider.default = "hearth";
    config.models.default = "gpt-fixture";
    config.providers.hearth = {
      type: "openai-compatible",
      baseUrl: HEARTH_BASE_URL,
      apiKey: "fixture",
      models: ["gpt-fixture"],
      hearthMedia: { image: ["gpt-fixture"], video: [] },
      modelCapabilities: { "gpt-fixture": { kind: "chat" } },
    };
    const approval = new WebUiApprovalBroker();
    const runtime = {
      run: async () => ({
        ok: true,
        data: { path: "cat.png", status: "saved" },
        metadata: { imageSha256: "a".repeat(64) },
      }),
    };
    const tool = (text: string) =>
      chatMediaTools({ config, cwd, sessionId }, store, "reply", runtime, approval, [{
        type: "text",
        text,
      }]).find(t => t.definition.name === "generate_image")!;
    const signal = new AbortController().signal;
    const first = tool("画一只猫").execute({ path: "cat.png", prompt: "A cat" }, signal);
    expect(approval.getPending()!.reason).toContain("Hearth · gpt-fixture");
    approval.respond({ id: approval.getPending()!.id, approved: true });
    await first;
    const next = tool("把围巾换成红色").execute({ path: "red.png", prompt: "Red scarf" }, signal);
    const request = approval.getPending()!;
    expect(request.reason).toContain("参考图 cat.png");
    expect(JSON.stringify(request)).not.toContain("a".repeat(64));
    approval.respond({ id: request.id, approved: false });
    await expect(next).rejects.toThrow("declined");
    expect(store.getToolCalls(sessionId)).toHaveLength(1);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

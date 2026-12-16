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
        return { ok: true, data: { path: input.path, status: "saved" } };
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

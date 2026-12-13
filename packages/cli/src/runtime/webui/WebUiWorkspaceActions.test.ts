import { once } from "node:events";
import { request } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigSchema } from "@cobun-oven/config";
import { expect, it, mockTools as vi } from "../../../../../scripts/testing/support.mjs";
import { defaultTaskDirectory } from "../ChatWorkspace.js";
import { CoBunWebUiRuntime } from "./WebUiRuntime.js";

it("keeps another page's mutations and new turns out of a pending session change", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-web-navigation-"));
  let session = "sess-navigation-a";
  let release!: () => void, entered!: () => void;
  const pending = new Promise<void>(resolve => {
    release = resolve;
  });
  const started = new Promise<void>(resolve => {
    entered = resolve;
  });
  const review = vi.fn(async () => ({ ok: true }));
  const submit = vi.fn(async () => ({ ok: true }));
  const runtime = new CoBunWebUiRuntime({
    cwd,
    port: 0,
    config: ConfigSchema.parse({}),
    loop: { getSessionId: () => session },
    workspaceMode: "task",
    maintainRuntime: async () => ({ ok: true, registeredTools: 2 }),
    submitPrompt: submit,
    startTask: submit,
    updateReview: review,
    async updateSession(action) {
      if (action.action !== "resume") throw Error("fixture error");
      entered();
      await pending;
      session = action.sessionId;
      return { ok: true };
    },
  });
  try {
    const url = new URL((await runtime.start()).url);
    const headers = {
      Authorization: "Bearer " + new URLSearchParams(url.hash.slice(1)).get("token"),
      "Content-Type": "application/json",
    };
    const post = (path: string, body: object, scope?: string) =>
      fetch(url.origin + "/api/" + path, {
        method: "POST",
        headers: { ...headers, ...(scope ? { "X-CoBun-Workspace-Scope": scope } : {}) },
        body: JSON.stringify(body),
      });
    const status =
      async () => (await (await fetch(url.origin + "/api/status", { headers })).json());
    const first = await status();
    const switching = post("session", { action: "resume", sessionId: "sess-navigation-b" });
    await started;
    try {
      for (
        const [path, body] of [
          ["chat", { prompt: "test", turnId: "admission_race" }],
          ["task", { action: "plan" }],
          ["session", { action: "new" }],
          ["review", { action: "rewind", checkpointId: "before-edit" }],
          ["runtime", {}],
          ["settings", {}],
          ["capability", {}],
          ["provider", {}],
          ["project", { action: "pick" }],
        ] as const
      ) expect((await post(path, body)).status).toBe(409);
      expect(submit).not.toHaveBeenCalled();
      expect(review).not.toHaveBeenCalled();
    } finally {
      release();
      await switching;
    }
    const b = await status();
    expect(b.session.activeId).toBe("sess-navigation-b");
    expect(typeof first.workspaceScope).toBe("string");
    expect(b.workspaceScope).not.toBe(first.workspaceScope);
    expect(
      (await post(
        "session",
        { action: "resume", sessionId: "sess-navigation-a" },
        b.workspaceScope,
      )).ok,
    ).toBe(true);
    const a = await status();
    expect(a.workspaceScope).not.toBe(first.workspaceScope);
    expect(
      (await post("chat", { prompt: "stale", sessionId: session }, first.workspaceScope)).status,
    ).toBe(409);
    expect(
      (await post("task", { action: "plan", sessionId: session }, first.workspaceScope)).status,
    ).toBe(409);
    expect(submit).not.toHaveBeenCalled();
    const refresh = { action: "refresh-mcp", server: "docs", sessionId: session };
    expect((await post("runtime", refresh, first.workspaceScope)).status).toBe(409);
    expect((await post("runtime", { ...refresh, sessionId: "other" })).status).toBe(409);
    expect((await post("runtime", { ...refresh, command: "unexpected" })).status).toBe(400);
    expect((await post("runtime", refresh, a.workspaceScope)).ok).toBe(true);
    const rollback = { action: "rollback-file", path: "sample.ts" };
    expect((await post("review", rollback, first.workspaceScope)).status).toBe(409);
    expect(review).not.toHaveBeenCalled();
    expect((await post("session", { action: "new" }, a.workspaceScope)).ok).toBe(false);
    expect((await post("review", rollback, a.workspaceScope)).ok).toBe(true);
    expect(review).toHaveBeenCalledOnce();
  } finally {
    release();
    await runtime.stop();
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("rechecks a partial review request when another tab switches sessions or starts a turn", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-web-review-scope-"));
  let session = "sess-partial-a", finish!: () => void;
  const running = new Promise<void>(resolve => {
    finish = resolve;
  });
  const review = vi.fn(async () => ({ ok: true }));
  const runtime = new CoBunWebUiRuntime({
    cwd,
    port: 0,
    config: ConfigSchema.parse({}),
    loop: { getSessionId: () => session },
    updateReview: review,
    async submitPrompt() {
      await running;
      return { ok: true };
    },
    async updateSession() {
      session = "sess-partial-b";
      return { ok: true };
    },
  });
  try {
    const url = new URL((await runtime.start()).url);
    const headers = {
      Authorization: "Bearer " + new URLSearchParams(url.hash.slice(1)).get("token"),
      "Content-Type": "application/json",
    };
    for (
      const [route, body] of [["session", { action: "new" }], ["chat", { prompt: "test" }]] as const
    ) {
      const slow = request(url.origin + "/api/review", {
        method: "POST",
        headers: { ...headers, Expect: "100-continue" },
      });
      const response = once(slow, "response");
      try {
        const ready = once(slow, "continue");
        slow.flushHeaders();
        await ready;
        slow.write('{"action":"rollback-file",');
        expect(
          (await fetch(url.origin + "/api/" + route, {
            method: "POST",
            headers,
            body: JSON.stringify(body),
          })).ok,
        ).toBe(true);
        slow.end('"path":"sample.ts"}');
        const [result] = await response;
        result.resume();
        expect(result.statusCode).toBe(409);
      } finally {
        slow.destroy();
      }
    }
    expect(review).not.toHaveBeenCalled();
  } finally {
    finish();
    await runtime.stop();
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("limits Chat moves to the current conversation and the private Task workspace", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-promotion-"));
  const openProject = vi.fn(async () => ({ ok: true }));
  const runtime = new CoBunWebUiRuntime({
    cwd,
    workspaceMode: "chat",
    config: ConfigSchema.parse({}),
    loop: { getSessionId: () => "current" },
    openProject,
    port: 0,
    open: false,
  });
  try {
    const url = new URL((await runtime.start()).url);
    const move = {
      action: "create",
      path: defaultTaskDirectory(),
      move: { sessionId: "current", draft: "Continue" },
    };
    const post = async (patch: object) =>
      (await fetch(url.origin + "/api/project", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + new URLSearchParams(url.hash.slice(1)).get("token"),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ ...move, ...patch }),
      })).status;
    for (const patch of [
      { action: "open" },
      { path: cwd },
      { move: { sessionId: "stale" } },
      { newSession: true },
      { sessionId: "other" },
    ]) {
      expect(await post(patch)).toBe(400);
    }
    expect(openProject).not.toHaveBeenCalled();
    expect(await post({})).toBe(202);
    expect(openProject).toHaveBeenCalledWith(move);
  } finally {
    await runtime.stop();
    rmSync(cwd, { recursive: true, force: true });
  }
});

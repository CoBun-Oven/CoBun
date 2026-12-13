import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CONFIG } from "@cobun-oven/config";
import { SessionManager } from "@cobun-oven/session";
import { expect, it } from "../../../../../scripts/testing/support.mjs";
import { CoBunWebUiRuntime } from "./WebUiRuntime.js";

it("returns the consumed admission after both the HTTP host and the session manager restart", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-queue-http-"));
  let sessions = new SessionManager(cwd);
  const session = sessions.startNewSession("fixture", "local");
  let writes = 0;
  function host() {
    const queue = sessions.getSessionStore().inputQueue(session.id);
    return new CoBunWebUiRuntime({
      cwd,
      config: DEFAULT_CONFIG,
      port: 0,
      loop: {
        getSessionId: () => session.id,
        getHistory: () => [],
        getQueuedInputReceipt: id => queue.lookup(id),
        settleQueuedInputRequest: identity => queue.settle(identity),
      },
      updateInputQueue: action => {
        if (action.action !== "enqueue") throw Error("Unexpected queue action.");
        writes++;
        sessions.admitAgentInput({
          id: "input_restart",
          mode: action.mode,
          source: "web",
          text: action.prompt,
          createdAt: new Date().toISOString(),
          attachments: [],
        }, action.admission);
        return { ok: true };
      },
    });
  }
  const body = {
    action: "enqueue",
    prompt: "continue",
    sessionId: session.id,
    requestId: "request_after_restart",
  };
  const post = (url: URL) => fetch(new URL("/api/input-queue", url), {
    method: "POST",
    headers: {
      authorization: "Bearer " + new URLSearchParams(url.hash.slice(1)).get("token"),
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
  let runtime = host();
  try {
    const url = new URL((await runtime.start()).url);
    const responses = await Promise.all([post(url), post(url)]);
    expect(responses.map(r => r.status)).toEqual([200, 200]);
    for (const response of responses)
      expect(await response.json()).toMatchObject({ inputId: "input_restart" });
    expect(sessions.takeAgentInput()?.text).toBe("continue");
    await runtime.stop();
    sessions.clearCurrentSession();
    sessions = new SessionManager(cwd);
    expect(sessions.resumeSession(session.id)?.id).toBe(session.id);
    runtime = host();
    const replay = await post(new URL((await runtime.start()).url));
    expect(await replay.json()).toMatchObject({
      requestId: body.requestId,
      inputId: "input_restart",
      replayed: true,
    });
    expect(writes).toBe(1);
    expect(sessions.getAgentInputCount()).toBe(0);
  } finally {
    await runtime.stop();
    sessions.clearCurrentSession();
    rmSync(cwd, { recursive: true, force: true });
  }
});

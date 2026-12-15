import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "../../../../scripts/testing/support.mjs";
import { collectWebUiMessages } from "./webui/WebUiData.js";
import { createLocalChatOptions } from "./LocalChat.js";
import { SessionStore, StoredHistorySchema, TurnReceiptStore } from "@cobun-oven/session";

it("recovers exactly the published SSE text on SIGKILL and uses it once in the next conversation", async () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-stream-crash-"));
  const originalRoot = process.env.COBUN_DESKTOP_CHAT_DIRECTORY;
  const originalFetch = globalThis.fetch;
  const chatOptions = {
    port: 0,
    allowProjects: false,
    overrides: {
      provider: { default: "deepseek" },
      models: { default: "deepseek-flash" },
      providers: {
        deepseek: {
          apiKey: "fixture",
          baseUrl: "https://api.deepseek.com",
          disablePreheat: true,
          maxRetries: 0,
          deepSeekApiFormat: "chat-completions",
        },
      },
      tools: { webSearch: { enabled: false } },
    },
  };
  const chunks = ["第一段\n", "CoBun 🍞", ' / "quote"', "\u0000end"];
  const code = `
    import {createLocalChatOptions} from ${
      JSON.stringify(new URL("./LocalChat.ts", import.meta.url).href)
    };
    import {startCoBunWebUi} from ${
      JSON.stringify(new URL("./webui/WebUiServer.ts", import.meta.url).href)
    };
    const runtime=createLocalChatOptions(${JSON.stringify(chatOptions)});
    const endpoint=new URL((await startCoBunWebUi(runtime)).url);
    globalThis.fetch=async () => new Response(new ReadableStream({ start(controller) {
      for (const text of ${JSON.stringify(chunks)}) {
        controller.enqueue(new TextEncoder().encode('data: '+JSON.stringify({choices:[{delta:{content:text}}]})+'\\n\\n'));
      }
    }}), {headers:{"Content-Type":"text/event-stream"}});
    process.send({url:endpoint.href,sessionId:runtime.loop.getSessionId()});
  `;
  const child = spawn(process.execPath, [
    "--import",
    new URL("../../../../scripts/testing/register.mjs", import.meta.url).href,
    "--input-type=module",
    "-e",
    code,
  ], {
    env: { ...process.env, COBUN_DESKTOP_CHAT_DIRECTORY: root },
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  const exited = once(child, "exit");
  const connection = new AbortController();
  try {
    const [ready] = await Promise.race([once(child, "message"), exited]);
    const url = new URL(ready.url);
    const headers = {
      Authorization: "Bearer " + new URLSearchParams(url.hash.slice(1)).get("token"),
    };
    const events = await fetch(url.origin + "/api/events", {
      headers,
      signal: AbortSignal.any([connection.signal, AbortSignal.timeout(12000)]),
    });
    const response = await fetch(url.origin + "/api/chat", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt: "Begin",
        turnId: "crash_receipt",
        sessionId: ready.sessionId,
      }),
    });
    expect(response.status).toBe(202);
    const reader = events.body!.pipeThrough(new TextDecoderStream()).getReader();
    let frames = "", published = "";
    while (published !== chunks.join("")) {
      const next = await reader.read();
      if (next.done) throw Error("SSE closed before all deltas");
      frames += next.value;
      let boundary;
      while ((boundary = frames.indexOf("\n\n")) >= 0) {
        const data = frames.slice(0, boundary).split("\n").find(line => line.startsWith("data: "));
        frames = frames.slice(boundary + 2);
        if (!data) continue;
        const event = JSON.parse(data.slice(6));
        if (event.type === "model_delta") published += event.payload.text;
      }
      expect(chunks.join("").startsWith(published)).toBe(true);
    }
    process.env.COBUN_DESKTOP_CHAT_DIRECTORY = root;
    const observer = createLocalChatOptions(chatOptions);
    expect(collectWebUiMessages(observer.loop).map(m => m.role)).toEqual(["user"]);
    child.kill("SIGKILL");
    await exited;
    connection.abort();
    const recovered = createLocalChatOptions(chatOptions);
    const receipt = new TurnReceiptStore(root, recovered.config.session.path, ready.sessionId);
    expect(receipt.lookup("crash_receipt")?.status).toBe("interrupted");
    const history = StoredHistorySchema.parse(recovered.loop!.getHistory!());
    expect(history).toHaveLength(2);
    expect(history[1]).toMatchObject({
      role: "assistant",
      content: [{ type: "text", text: published }],
      metadata: { turnId: "crash_receipt", completionStatus: "interrupted" },
    });
    expect(createLocalChatOptions(chatOptions).loop!.getHistory!()).toEqual(history);
    let calls = 0;
    globalThis.fetch = async (_url, init) => {
      calls++;
      const sent = JSON.parse(String(init?.body)).messages;
      expect(sent.filter((m: { role: string }) => m.role === "assistant")).toEqual([{
        role: "assistant",
        content: published,
      }]);
      return new Response(
        'data: {"choices":[{"delta":{"content":"Continued"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        { headers: { "Content-Type": "text/event-stream" } },
      );
    };
    expect(await recovered.submitPrompt!("Continue", [], "next_receipt")).toMatchObject({
      ok: true,
    });
    expect(calls).toBe(1);
    const final = StoredHistorySchema.parse(
      createLocalChatOptions(chatOptions).loop!.getHistory!(),
    );
    expect(final.map(m => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
    expect(final[1]).toEqual(history[1]);
  } finally {
    connection.abort();
    child.kill();
    await exited;
    globalThis.fetch = originalFetch;
    if (originalRoot === undefined) delete process.env.COBUN_DESKTOP_CHAT_DIRECTORY;
    else process.env.COBUN_DESKTOP_CHAT_DIRECTORY = originalRoot;
    rmSync(root, { recursive: true, force: true });
  }
});

it("returns conflicts for foreign-owned chat edits while allowing a copy of committed history", async () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-foreign-edit-"));
  const program = `
    import {createLocalChatOptions} from ${
      JSON.stringify(new URL("./LocalChat.ts", import.meta.url).href)
    };
    import {startCoBunWebUi} from ${
      JSON.stringify(new URL("./webui/WebUiServer.ts", import.meta.url).href)
    };
    const options = createLocalChatOptions({port:0, allowProjects:false});
    options.publishDraft();
    const host = await startCoBunWebUi(options);
    process.send({url:host.url,id:options.loop.getSessionId(),path:options.config.session.path});
  `;
  const child = spawn(process.execPath, [
    "--import",
    new URL("../../../../scripts/testing/register.mjs", import.meta.url).href,
    "--input-type=module",
    "-e",
    program,
  ], {
    env: { ...process.env, COBUN_DESKTOP_CHAT_DIRECTORY: root },
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  const exited = once(child, "exit");
  try {
    const [ready] = await Promise.race([
      once(child, "message", { signal: AbortSignal.timeout(15000) }),
      exited,
    ]);
    const url = new URL(ready.url);
    const headers = {
      Authorization: "Bearer " + new URLSearchParams(url.hash.slice(1)).get("token"),
      "Content-Type": "application/json",
    };
    const post = (action: string, fields = {}) => fetch(url.origin + "/api/session", {
      method: "POST",
      headers,
      body: JSON.stringify({ action, sessionId: ready.id, ...fields }),
    });
    const store = new SessionStore(root, ready.path);
    store.ownership.claimSession(ready.id);
    try {
      const original = store.getSession(ready.id)!;
      store.saveHistory(ready.id, [{
        id: "fixture-user",
        createdAt: new Date().toISOString(),
        role: "user",
        content: [{ type: "text", text: "Saved message" }],
      }]);
      for (const action of ["rename", "pin", "archive", "delete"]) {
        const response = await post(action, action === "rename" ? { title: "Lost update" } : {});
        expect(response.status).toBe(409);
        expect((await response.json()).message).toContain("another CoBun instance");
      }
      expect(store.getSession(ready.id)).toEqual(original);
      store.updateSession({
        ...original,
        totalInputTokens: 123,
        totalOutputTokens: 17,
        totalCostEstimate: 0.0123,
        costEstimateKnown: true,
        goal: "Keep this goal",
      });
      const status = await (await fetch(url.origin + "/api/status", { headers })).json();
      expect(status.session).toMatchObject({
        activeId: ready.id,
        inputTokens: 123,
        outputTokens: 17,
        cost: 0.0123,
        costKnown: true,
      });
      expect((await post("fork")).ok).toBe(true);
      const copy = store.listSessions().find(candidate => candidate.id !== ready.id)!;
      expect(copy.forkedFrom?.sessionId).toBe(ready.id);
      expect(store.getHistory(copy.id)).toEqual(store.getHistory(ready.id));
    } finally {
      store.ownership.releaseSession(ready.id);
    }
    expect((await post("rename", { title: "Committed title" })).ok).toBe(true);
    expect((await post("pin")).ok).toBe(true);
    expect(store.getSession(ready.id)).toMatchObject({
      title: "Committed title",
      pinnedAt: expect.any(String),
      totalInputTokens: 123,
      goal: "Keep this goal",
    });
  } finally {
    child.kill();
    await exited;
    rmSync(root, { recursive: true, force: true });
  }
});

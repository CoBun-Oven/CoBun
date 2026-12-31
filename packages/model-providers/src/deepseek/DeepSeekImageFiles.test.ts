import { z } from "zod";
import {
  afterEach,
  describe,
  expect,
  it,
  mockTools as vi,
} from "../../../../scripts/testing/support.mjs";
import { DeepSeekImageFiles, deepSeekImageFileId } from "./DeepSeekImageFiles.js";
import { DeepSeekProvider } from "./DeepSeekProvider.js";
import type { ModelChatInput } from "../types.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const input = (): ModelChatInput => ({
  model: "deepseek-flash",
  stream: false,
  messages: [
    {
      role: "user",
      id: "image",
      createdAt: "2026-10-21T00:00:00Z",
      content: [{ type: "image", mediaType: "image/png", data: "aW1hZ2U=" }],
    },
  ],
});
const upload = () => Response.json({ id: "file-api-fixture" });

describe("DeepSeek image reuse", () => {
  it.each(["chat-completions", "responses", "anthropic"] as const)(
    "rejects invalid %s history before uploading attachments",
    async (format) => {
      const fetch = vi.fn();
      vi.stubGlobal("fetch", fetch);
      const request = input();
      request.messages.push({
        id: "pending",
        role: "assistant",
        createdAt: "2026-11-17T00:00:00Z",
        content: [
          {
            type: "tool_call",
            toolCall: { id: "unresolved", name: "read_file", arguments: "{}" },
          },
        ],
      });
      const provider = new DeepSeekProvider(
        "fixture",
        "https://api.deepseek.com",
        {
          deepSeekFiles: true,
          deepSeekApiFormat: format,
          disablePreheat: true,
        },
      );
      const events = [];
      for await (const event of provider.chat(request)) events.push(event);
      expect(events).toMatchObject([{ type: "error" }]);
      expect(fetch).not.toHaveBeenCalled();
    },
  );
  it("reuses identical bytes, isolates credentials, expires entries and keeps references out of history", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn().mockImplementation(async () => upload());
    vi.stubGlobal("fetch", fetch);
    const files = new DeepSeekImageFiles();
    const original = input();
    const projected = await files.prepare(original, "first-key");
    expect(deepSeekImageFileId(projected.messages[0].content[0])).toBe(
      "file-api-fixture",
    );
    expect(
      deepSeekImageFileId(original.messages[0].content[0]),
    ).toBeUndefined();
    expect(JSON.stringify(projected)).toBe(JSON.stringify(original));
    await files.prepare(input(), "first-key");
    expect(fetch).toHaveBeenCalledTimes(1);
    const form = fetch.mock.calls[0][1].body as FormData;
    expect(form.get("expires_after[seconds]")).toBe("3600");
    await files.prepare(input(), "rotated-key");
    expect(fetch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(3600_000);
    await files.prepare(input(), "first-key");
    expect(fetch).toHaveBeenCalledTimes(3);
  });
  it.each(["chat-completions", "responses", "anthropic"] as const)(
    "projects %s file references and retries stale IDs only once inline",
    async (format) => {
      const fetch = vi
        .fn()
        .mockImplementation(async (url: string, init: RequestInit) => {
          if (url.endsWith("/files")) return upload();
          const body = String(init.body);
          if (body.includes("file-api-fixture"))
            return Response.json(
              { error: { message: "file-api-fixture expired" } },
              { status: 400 },
            );
          if (format === "anthropic")
            return Response.json({
              content: [{ type: "text", text: "ok" }],
              stop_reason: "end_turn",
            });
          if (format === "responses")
            return Response.json({
              id: "response",
              status: "completed",
              output: [
                {
                  type: "message",
                  role: "assistant",
                  content: [{ type: "output_text", text: "ok" }],
                },
              ],
            });
          return Response.json({
            choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
          });
        });
      vi.stubGlobal("fetch", fetch);
      const provider = new DeepSeekProvider("key", "https://api.deepseek.com", {
        deepSeekFiles: true,
        deepSeekApiFormat: format,
        maxRetries: 0,
        disablePreheat: true,
      });
      const events = [];
      for await (const event of provider.chat(input())) events.push(event);
      expect(events.some((event) => event.type === "text_delta")).toBe(true);
      expect(events.some((event) => event.type === "error")).toBe(false);
      expect(fetch).toHaveBeenCalledTimes(3);
      expect(String(fetch.mock.calls[1][1].body)).toContain("file-api-fixture");
      expect(String(fetch.mock.calls[2][1].body)).toContain("aW1hZ2U=");
      if (format === "anthropic")
        expect(fetch.mock.calls[1][1].headers).toMatchObject({
          "anthropic-beta": "files-api-2025-04-14",
        });
    },
  );
  it("falls back inline on upload failure and stops before model transport on cancellation", async () => {
    const fetch = vi.fn().mockImplementation(async (url: string) =>
      url.endsWith("/files")
        ? new Response("unavailable", { status: 503 })
        : Response.json({
          choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
        })
    );
    vi.stubGlobal("fetch", fetch);
    const provider = new DeepSeekProvider("key", "https://api.deepseek.com", {
      deepSeekFiles: true,
      disablePreheat: true,
      maxRetries: 0,
    });
    for await (const event of provider.chat(input())) void event;
    expect(fetch).toHaveBeenCalledTimes(2);
    const controller = new AbortController();
    controller.abort();
    for await (const event of provider.chat({
      ...input(),
      abortSignal: controller.signal,
    }))
      void event;
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

function batch(...values: string[]): ModelChatInput {
  const request = input();
  request.messages[0].content = values.map(value => ({
    type: "image",
    mediaType: "image/png",
    data: Buffer.from(value).toString("base64"),
  }));
  return request;
}

it("deduplicates pending uploads, bounds concurrency and projects original image order", async () => {
  let active = 0, peak = 0;
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    peak = Math.max(peak, ++active);
    const name = await ((init.body as FormData).get("file") as Blob).text();
    if (name === "a") await Promise.resolve();
    active--;
    return Response.json({ id: "file-api-" + name });
  });
  vi.stubGlobal("fetch", fetch);
  const files = new DeepSeekImageFiles();
  const projected = await files.prepare(batch("a", "a", "b", "c", "d", "e"), "key");
  expect(peak).toBe(3);
  expect(fetch).toHaveBeenCalledTimes(5);
  expect(projected.messages[0].content.map(deepSeekImageFileId)).toEqual(
    ["a", "a", "b", "c", "d", "e"].map(n => "file-api-" + n),
  );
});

it("invalidates a rejected file only and preserves other files during retry and later turns", async () => {
  const uploads: string[] = [];
  const bodies: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/files")) {
      const name = await ((init.body as FormData).get("file") as Blob).text();
      uploads.push(name);
      return Response.json({ id: "file-api-" + name });
    }
    bodies.push(String(init.body));
    if (bodies.length === 1)
      return Response.json({ error: { message: "file-api-a expired" } }, { status: 400 });
    return Response.json({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }] });
  });
  const provider = new DeepSeekProvider("key", "https://api.deepseek.com", {
    deepSeekFiles: true,
    disablePreheat: true,
    maxRetries: 0,
  });
  for (let i = 0; i < 2; i++)
    for await (const event of provider.chat(batch("a", "ab"))) expect(event.type).not.toBe("error");
  expect(bodies).toHaveLength(3);
  expect(bodies[1]).toContain("file-api-ab");
  expect(bodies[1]).toContain("base64,YQ==");
  expect(uploads.sort()).toEqual(["a", "a", "ab"]);
});

it.each(["chat-completions", "responses", "anthropic"] as const)(
  "keeps captions next to their images in %s, including when upload is disabled",
  async format => {
    const bodies: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url.endsWith("/files")) {
        const name = await ((init.body as FormData).get("file") as Blob).text();
        return Response.json({ id: "file-api-" + name });
      }
      bodies.push(String(init.body));
      return new Response("test stop", { status: 400 });
    });
    const request = batch("a", "b");
    request.messages[0].content.splice(1, 0, { type: "text", text: "captionA" });
    request.messages[0].content.push({ type: "text", text: "captionB" });
    for (const deepSeekFiles of [false, true]) {
      const provider = new DeepSeekProvider("key", "https://api.deepseek.com", {
        deepSeekFiles,
        deepSeekApiFormat: format,
        disablePreheat: true,
        maxRetries: 0,
      });
      for await (const event of provider.chat(request)) void event;
    }
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toMatch(/YQ==.*captionA.*Yg==.*captionB/);
    expect(bodies[1]).toMatch(/file-api-a.*captionA.*file-api-b.*captionB/);
  },
);

it("cancels sibling uploads on failure and never starts queued work", async () => {
  const signals: AbortSignal[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const signal = init.signal!;
    signals.push(signal);
    if (signals.length === 2) return new Response(null, { status: 503 });
    return new Promise<Response>((_, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason), { once: true })
    );
  });
  const files = new DeepSeekImageFiles();
  await expect(files.prepare(batch("a", "b", "c", "d"), "key")).rejects.toThrow(
    "upload unavailable",
  );
  expect(signals).toHaveLength(3);
  expect(signals.every(signal => signal.aborted)).toBe(true);
});

it("does not invalidate unrelated or refreshed references", async () => {
  let uploads = 0;
  vi.stubGlobal("fetch", async () => Response.json({ id: "file-api-" + ++uploads }));
  const files = new DeepSeekImageFiles();
  const first = await files.prepare(batch("a"), "key");
  await files.prepare(batch("b"), "key");
  expect(files.recover(first, "file-api-11 expired")).toBeUndefined();
  expect(files.recover(first, "invalid file format")).toBeUndefined();
  expect(files.recover(first, "tool read_file not found")).toBeUndefined();
  expect(files.recover(first, "file_id not found")?.messages[0].content.map(deepSeekImageFileId))
    .toEqual([undefined]);
  await files.prepare(batch("a"), "key");
  files.recover(first, "file-api-1 expired");
  await files.prepare(batch("a", "b"), "key");
  expect(uploads).toBe(3);
});

it("stops an invalid tool replay or oversized batch before uploading", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const malformed = input();
  malformed.messages.push(
    {
      ...malformed.messages[0],
      role: "assistant",
      id: "a",
      content: [{ type: "tool_call", toolCall: { id: "t", name: "shell", arguments: "[" } }],
    },
    {
      ...malformed.messages[0],
      role: "tool",
      id: "b",
      content: [{
        type: "tool_result",
        toolResult: { toolCallId: "t", name: "shell", content: "done" },
      }],
    },
  );
  const provider = new DeepSeekProvider("key", "https://api.deepseek.com", {
    deepSeekFiles: true,
    disablePreheat: true,
    maxRetries: 0,
  });
  for (const request of [malformed, batch(...Array.from({ length: 17 }, () => "img"))]) {
    const events = [];
    for await (const event of provider.chat(request)) events.push(event);
    expect(events).toMatchObject([{ type: "error" }]);
  }
  expect(fetch).not.toHaveBeenCalled();
});

it.each(["chat-completions", "responses", "anthropic"] as const)(
  "respects %s forced-tool policy before uploading images",
  async format => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(url);
      return url.endsWith("/files") ? upload() : new Response("test stop", { status: 400 });
    });
    const provider = new DeepSeekProvider("key", "https://api.deepseek.com", {
      deepSeekFiles: true,
      deepSeekApiFormat: format,
      disablePreheat: true,
      maxRetries: 0,
    });
    const request = input();
    request.tools = [{ name: "check", description: "check", inputSchema: z.object({}) }];
    request.toolChoice = "required";
    request.thinking = { enabled: true };
    for await (const event of provider.chat(request)) void event;
    expect(calls).toHaveLength(format === "chat-completions" ? 0 : 2);
  },
);

it("coalesces concurrent requests without transferring cancellation to a second reader", async () => {
  const files = new DeepSeekImageFiles();
  const first = new AbortController();
  let finish!: (response: Response) => void;
  const calls: AbortSignal[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    calls.push(init.signal!);
    return new Promise<Response>(resolve => {
      finish = resolve;
    });
  });
  const dropped = files.prepare({ ...input(), abortSignal: first.signal }, "key");
  const retained = files.prepare(input(), "key");
  first.abort(Error("first stopped"));
  await expect(dropped).rejects.toThrow("first stopped");
  expect(calls).toHaveLength(1);
  expect(calls[0].aborted).toBe(false);
  finish(upload());
  const response = await retained;
  expect(deepSeekImageFileId(response.messages[0].content[0])).toBe("file-api-fixture");
  await files.prepare(input(), "key");
  expect(calls).toHaveLength(1);
});

it("removes canceled queued uploads and leaves slots available for retries", async () => {
  const files = new DeepSeekImageFiles();
  const queued = new AbortController();
  let release!: () => void;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  let count = 0;
  vi.stubGlobal("fetch", async () => {
    const id = ++count;
    await gate;
    return Response.json({ id: "file-api-" + id });
  });
  const first = files.prepare(batch("a", "b", "c"), "key");
  const canceled = files.prepare({ ...batch("d"), abortSignal: queued.signal }, "key");
  const next = files.prepare(batch("e"), "key");
  queued.abort(Error("dropped"));
  await expect(canceled).rejects.toThrow("dropped");
  expect(count).toBe(3);
  release();
  await Promise.all([first, next]);
  expect(count).toBe(4);
  const retried = await files.prepare(batch("d"), "key");
  expect(deepSeekImageFileId(retried.messages[0].content[0])).toBe("file-api-5");
});

it("bounds uploads across batches and isolates simultaneous requests from distinct credentials", async () => {
  let active = 0, peak = 0, count = 0;
  const files = new DeepSeekImageFiles();
  vi.stubGlobal("fetch", async () => {
    const id = ++count;
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setTimeout(resolve, 5));
    active--;
    return Response.json({ id: "file-api-" + id });
  });
  const [one, two, other] = await Promise.all([
    files.prepare(batch("a", "b", "c", "d"), "one"),
    files.prepare(batch("b", "c", "d", "e"), "one"),
    files.prepare(batch("b", "c"), "two"),
  ]);
  expect(peak).toBe(3);
  expect(count).toBe(7);
  const ids = (request: ModelChatInput) =>
    request.messages.flatMap(m => m.content.map(deepSeekImageFileId).filter(Boolean));
  expect(ids(one).slice(1)).toEqual(ids(two).slice(0, 3));
  expect(ids(other).some(id => ids(one).includes(id))).toBe(false);
});

it("pins earlier cached images before new uploads can evict them from a full cache", async () => {
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    const name = await ((init.body as FormData).get("file") as Blob).text();
    return Response.json({ id: "file-api-" + name });
  });
  vi.stubGlobal("fetch", fetch);
  const files = new DeepSeekImageFiles();
  const names = Array.from({ length: 32 }, (_, i) => "image" + i);
  await files.prepare(batch(...names.slice(0, 16)), "key");
  await files.prepare(batch(...names.slice(16)), "key");
  const mixed = ["a", "b", "c", ...names.slice(0, 12)];
  const result = await files.prepare(batch(...mixed), "key");
  expect(result.messages[0].content.map(deepSeekImageFileId)).toEqual(
    mixed.map(n => "file-api-" + n),
  );
  expect(fetch).toHaveBeenCalledTimes(35);
});

it("keeps unchanged text history shared and refreshes handles approaching expiry", async () => {
  vi.useFakeTimers();
  const messages = input();
  const prefix = {
    id: "old",
    role: "user" as const,
    content: [{ type: "text" as const, text: "context" }],
    createdAt: "2026-10-21T00:00:00Z",
  };
  messages.messages.unshift(prefix);
  const fetch = vi.fn(async () =>
    Response.json({ id: "file-api-photo", expires_at: Math.floor(Date.now() / 1000) + 120 })
  );
  vi.stubGlobal("fetch", fetch);
  const files = new DeepSeekImageFiles();
  const prepared = await files.prepare(messages, "test-key");
  expect(prepared.messages[0] === prefix).toBe(true);
  expect(prepared.messages[1] === messages.messages[1]).toBe(false);
  await vi.advanceTimersByTimeAsync(35_000);
  await files.prepare(messages, "test-key");
  expect(fetch).toHaveBeenCalledTimes(2);
});

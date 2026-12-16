import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterEach,
  describe,
  it,
  expect,
  mockTools as vi,
} from "../../../../scripts/testing/support.mjs";
import { VideoGenerationTool, configuredVideoTool } from "./VideoGeneration.js";

describe("Video generation", () => {
  const roots: string[] = [];
  afterEach(() => {
    vi.unstubAllEnvs();
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });
  function setup(bad = false) {
    const cwd = mkdtempSync(join(tmpdir(), "cb-video-"));
    roots.push(cwd);
    const requests: { url: string; init: RequestInit }[] = [];
    const source = "https://cdn.example.test/lake.mp4?private=temporary";
    const bytes = Buffer.from("\0\0\0\x18ftypisom\0\0\0\0isomavc1", "latin1");
    const tool = new VideoGenerationTool(
      "https://example.test/api/v1",
      () => "fake",
      async (url, init, consume) => {
        requests.push({ url, init });
        return consume(
          url === source ? new Response(bad ? "not a video" : bytes) : Response.json({
            output: {
              task_id: "job-1",
              task_status: init.method === "POST" ? "PENDING" : "SUCCEEDED",
              video_url: source,
            },
          }),
        );
      },
    );
    return { ctx: { cwd, sessionId: "s1" }, tool, requests, bytes, source };
  }
  const input = { path: "暮色山湖.mp4", prompt: "A quiet lake", duration: 4 };
  it("submits once, resumes only in the right session, and never sends credentials to storage", async () => {
    const { tool, ctx, requests, bytes } = setup();
    const started = await tool.execute(input, ctx);
    expect(started.ok).toBe(true);
    const { job } = started.data as { job: string };
    expect(JSON.parse(String(requests[0].init.body)).parameters.duration).toBe(4);
    const resume = { path: input.path, job };
    expect((await tool.execute(resume, { ...ctx, sessionId: "other" })).ok).toBe(false);
    expect((await tool.execute({ ...resume, prompt: "duplicate" }, ctx)).ok).toBe(false);
    const saved = await tool.execute(resume, ctx);
    expect(saved.ok).toBe(true);
    expect(JSON.stringify([started, saved])).not.toContain("private=");
    expect(requests[1].url).toContain("/tasks/job-1");
    expect(requests[2].init.headers).toBeUndefined();
    expect(readFileSync(join(ctx.cwd, input.path))).toEqual(bytes);
    expect((await tool.execute(input, ctx)).ok).toBe(false);
    expect(requests.length).toBe(3);
  });
  it("rejects escapes, aborted actions, and invalid bytes without leaving partial files", async () => {
    const { tool, ctx, requests } = setup(true);
    expect((await tool.execute({ ...input, path: "../x.mp4" }, ctx)).ok).toBe(false);
    expect((await tool.execute(input, { ...ctx, abortSignal: AbortSignal.abort() })).ok).toBe(
      false,
    );
    expect(requests.length).toBe(0);
    const { job } = (await tool.execute(input, ctx)).data as { job: string };
    expect((await tool.execute({ job, path: input.path }, ctx)).ok).toBe(false);
    expect(readdirSync(ctx.cwd)).toEqual([]);
  });

  it("selects Wan by default and disables unrecognised or incomplete configurations", () => {
    vi.stubEnv("COBUN_VIDEO_BASE_URL", "https://example.test/v1/");
    vi.stubEnv("COBUN_VIDEO_PROVIDER", undefined);
    expect(configuredVideoTool()?.description).toContain("Wan 2.7");
    vi.stubEnv("COBUN_VIDEO_PROVIDER", "unknown");
    expect(configuredVideoTool()).toBeUndefined();
    vi.stubEnv("COBUN_VIDEO_PROVIDER", "runway");
    expect(configuredVideoTool()?.description).toContain("Runway Gen-4.5");
    vi.stubEnv("COBUN_VIDEO_BASE_URL", undefined);
    expect(configuredVideoTool()).toBeUndefined();
  });
  it("resumes Runway after an interrupted poll, with one submission and a separate CDN request", async () => {
    const { ctx, bytes, requests, source, tool: wan } = setup();
    const base = "https://example.test/api/v1";
    const tool = new VideoGenerationTool(base, () => "fake", async (url, init, consume) => {
      requests.push({ url, init });
      if (url === source) return consume(new Response(bytes));
      if (init.method === "POST") return consume(Response.json({ id: "job-1" }));
      if (requests.length === 2) throw Error("connection lost");
      return consume(Response.json({ id: "job-1", status: "SUCCEEDED", output: [source] }));
    }, "runway");
    const started = await tool.execute({ ...input, ratio: "9:16" }, ctx);
    const { job } = started.data as { job: string };
    const resume = { path: input.path, job };
    expect((await wan.execute(resume, ctx)).ok).toBe(false);
    expect((await tool.execute(resume, ctx)).ok).toBe(false);
    const saved = await tool.execute(resume, ctx);
    expect(saved.data).toEqual({ path: input.path, bytes: bytes.length, status: "saved" });
    expect(readFileSync(join(ctx.cwd, input.path))).toEqual(bytes);
    expect(JSON.stringify([started, saved])).not.toContain("private=");
    expect(requests.map(r => [r.init.method ?? "GET", r.url])).toEqual([
      ["POST", base + "/text_to_video"],
      ["GET", base + "/tasks/job-1"],
      ["GET", base + "/tasks/job-1"],
      ["GET", source],
    ]);
    expect(JSON.parse(String(requests[0].init.body))).toEqual({
      model: "gen4.5",
      promptText: input.prompt,
      ratio: "720:1280",
      duration: 4,
    });
    for (const { init } of requests.slice(0, 3)) {
      const headers = new Headers(init.headers);
      expect(headers.get("X-Runway-Version")).toBe("2024-11-06");
      expect(headers.get("Authorization")).toBe("Bearer fake");
      expect(headers.has("X-DashScope-Async")).toBe(false);
    }
    expect(requests[3].init.headers).toBeUndefined();
  });
  it("rejects unsupported Runway parameters locally and stops on cancelled jobs", async () => {
    const { ctx, requests } = setup();
    const tool = new VideoGenerationTool(
      "https://example.test/v1",
      () => "fake",
      async (url, init, consume) => {
        requests.push({ url, init });
        return consume(
          Response.json(
            init.method === "POST" ? { id: "job-2" } : { id: "job-2", status: "CANCELLED" },
          ),
        );
      },
      "runway",
    );
    for (
      const invalid of [
        { duration: 11 },
        { ratio: "1:1" },
        { resolution: "1080P" },
        { prompt: "湖".repeat(1001) },
      ] as const
    ) {
      expect((await tool.execute({ ...input, ...invalid }, ctx)).ok).toBe(false);
    }
    expect(requests.length).toBe(0);
    const { job } = (await tool.execute(input, ctx)).data as { job: string };
    const result = await tool.execute({ job, path: input.path }, ctx);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("CANCELLED");
    expect(requests.length).toBe(2);
    expect(readdirSync(ctx.cwd)).toEqual([]);
  });
});

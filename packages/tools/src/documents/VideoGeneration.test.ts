import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it, expect } from "../../../../scripts/testing/support.mjs";
import { VideoGenerationTool } from "./VideoGeneration.js";

describe("Video generation", () => {
  const roots: string[] = [];
  afterEach(() => {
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
    return { ctx: { cwd, sessionId: "s1" }, tool, requests, bytes };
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
});

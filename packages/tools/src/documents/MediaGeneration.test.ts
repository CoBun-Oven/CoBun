import { createServer } from "node:http";
import { once } from "node:events";
import { createHmac } from "node:crypto";
import { realpathSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterEach,
  describe,
  it,
  expect,
  mockTools as vi,
} from "../../../../scripts/testing/support.mjs";
import { ImageGenerationTool } from "./ImageGeneration.js";
import { configuredVideoTool, VideoGenerationTool } from "./VideoGeneration.js";
import { environmentMediaKinds, mediaService } from "./MediaGeneration.js";
import { MediaHttpError, type Transport } from "./MediaTransport.js";

const base = "https://example.test/v1";
const source = "https://cdn.example.test/out?secret=signed";
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
const video = Buffer.from("\0\0\0\x18ftypisom\0\0\0\0isomavc1", "latin1");
const key = () => "test-secret";
const prompt = "A quiet lake";
const path = "lake.mp4";
const roots: string[] = [];
function setup(...responses: (Response | Error)[]) {
  const requests: { url: string; init: RequestInit }[] = [];
  const send: Transport = async (url, init, consume) => {
    requests.push({ url, init });
    const next = responses.shift();
    if (!next || next instanceof Error) throw next || Error("unexpected request");
    return consume(next);
  };
  // Match fs.promises.realpath used to sign receipts, including Windows 8.3 paths.
  const cwd = realpathSync.native(mkdtempSync(join(tmpdir(), "cb-gen-")));
  roots.push(cwd);
  return { ctx: { cwd, sessionId: "a" }, send, requests };
}

describe("Shared media flow", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });
  it("uses OpenRouter media contracts without forwarding credentials to returned links", async () => {
    const base = "https://openrouter.ai/api/v1";
    const model = "studio/mixed";
    const { ctx, send, requests } = setup(
      Response.json({ data: [{ b64_json: png }] }),
      Response.json({ id: "clip", status: "pending" }),
      Response.json({
        id: "clip",
        status: "completed",
        unsigned_urls: ["https://other.invalid/file"],
      }),
      new Response(video),
    );
    const picture = new ImageGenerationTool({ provider: "openrouter", base, model }, key, send);
    expect((await picture.execute({ path: "lake.png", prompt }, ctx)).ok).toBe(true);
    const movie = new VideoGenerationTool(base, key, send, "openrouter", model);
    const { job } =
      (await movie.execute({ prompt, path, duration: 6, ratio: "9:16", resolution: "720P" }, ctx))
        .data as { job: string };
    expect((await movie.execute({ job, path }, ctx)).ok).toBe(true);
    expect(requests.map(r => r.url.slice(base.length))).toEqual([
      "/images",
      "/videos",
      "/videos/clip",
      "/videos/clip/content?index=0",
    ]);
    expect(JSON.parse(String(requests[1].init.body))).toEqual({
      model,
      prompt,
      duration: 6,
      aspect_ratio: "9:16",
      resolution: "720p",
    });
  });
  it("uses the Vertex project for image generation and excludes intermediate thoughts", async () => {
    const base =
      "https://us-central1-aiplatform.googleapis.com/v1/projects/example/locations/us-central1";
    const model = "gemini-3.1-flash-image";
    const inlineData = { mimeType: "image/png", data: png };
    const { ctx, send, requests } = setup(
      Response.json({
        candidates: [{
          content: {
            parts: [
              { thought: true, inlineData: { ...inlineData, data: "ignored" } },
              { inlineData },
            ],
          },
        }],
      }),
    );
    const tool = new ImageGenerationTool(
      { provider: "vertex", base, model },
      () => "AIza-test",
      send,
    );
    const file = "lake.png";
    expect((await tool.execute({ path: file, prompt }, ctx)).ok).toBe(true);
    expect(readFileSync(join(ctx.cwd, file)).toString("base64")).toBe(png);
    expect(requests[0].url).toBe(base + "/publishers/google/models/" + model + ":generateContent");
    expect(new Headers(requests[0].init.headers).get("x-goog-api-key")).toBe("AIza-test");
  });
  it("resumes only the signed Veo operation and never repeats a submission", async () => {
    const base =
      "https://us-central1-aiplatform.googleapis.com/v1/projects/example/locations/us-central1";
    const model = "veo-3.1-fast-generate-001";
    const name = "projects/example/locations/us-central1/publishers/google/models/" + model
      + "/operations/test-id";
    const response = {
      videos: [{ mimeType: "video/mp4", bytesBase64Encoded: video.toString("base64") }],
    };
    const { ctx, send, requests } = setup(
      Response.json({ name }),
      Response.json({ name: name + "2", done: true, response }),
      Response.json({ name, done: true, response }),
    );
    const tool = new VideoGenerationTool(base, key, send, "vertex", model);
    expect((await tool.execute({ path, prompt, duration: 5 }, ctx)).ok).toBe(false);
    const { job } = (await tool.execute({ path, prompt, duration: 4 }, ctx)).data as {
      job: string;
    };
    expect((await tool.execute({ path, job }, ctx)).ok).toBe(false);
    expect((await tool.execute({ path, job }, ctx)).ok).toBe(true);
    expect(readFileSync(join(ctx.cwd, path))).toEqual(video);
    expect(requests.map(req => req.url.split(":").at(-1))).toEqual([
      "predictLongRunning",
      "fetchPredictOperation",
      "fetchPredictOperation",
    ]);
    expect(JSON.parse(String(requests[1].init.body))).toEqual({ operationName: name });
    expect(new Headers(requests[0].init.headers).get("Authorization")).toBe("Bearer test-secret");
  });
  it("isolates explicit overrides from shared credentials and rejects ambiguous gateways", () => {
    for (const kind of ["IMAGE", "VIDEO"])
      for (const field of ["BASE_URL", "PROVIDER", "API_KEY", "MODEL"])
        vi.stubEnv("COBUN_" + kind + "_" + field, undefined);
    vi.stubEnv("COBUN_MEDIA_PROVIDER", "xai");
    vi.stubEnv("COBUN_MEDIA_BASE_URL", base + "/");
    vi.stubEnv("COBUN_MEDIA_API_KEY", "shared");
    for (const kind of ["image", "video"] as const) {
      expect(mediaService(kind)?.config).toEqual({ base, provider: "xai" });
      expect(mediaService(kind)?.key()).toBe("shared");
    }
    vi.stubEnv("COBUN_IMAGE_BASE_URL", "https://images.example.test");
    vi.stubEnv("COBUN_IMAGE_API_KEY", "dedicated");
    expect(mediaService("image")?.config.provider).toBe("openai");
    expect(mediaService("image")?.key()).toBe("dedicated");
    expect(environmentMediaKinds()).toEqual(["image", "video"]);
    vi.stubEnv("COBUN_IMAGE_API_KEY", "  ");
    expect(environmentMediaKinds()).toEqual(["video"]);
    vi.stubEnv("COBUN_IMAGE_BASE_URL", "http://example.test");
    expect(mediaService("image")).toBeUndefined();
    vi.stubEnv("COBUN_MEDIA_PROVIDER", "openai-compatible");
    expect(mediaService("video")).toBeUndefined();
    expect(environmentMediaKinds()).toEqual([]);
    vi.stubEnv("COBUN_VIDEO_MODEL", "relay-movie");
    expect(mediaService("video")?.config.model).toBe("relay-movie");
    vi.stubEnv("COBUN_MEDIA_BASE_URL", "https://api.openai.com/v1");
    expect(mediaService("video")).toBeUndefined();
  });

  it("allows direct loopback only for an explicitly configured gateway and never follows redirects", async () => {
    const routes: string[] = [];
    const server = createServer((req, res) => {
      routes.push(req.url!);
      if (req.headers.authorization !== "Bearer trial") return res.writeHead(401).end();
      if (routes.length === 1) return res.writeHead(402).end("private upstream details");
      return res.writeHead(307, { location: "/wrong" }).end();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const addr = server.address();
      if (!addr || typeof addr === "string") throw Error("No test port");
      const url = "http://127.0.0.1:" + addr.port + "/v1";
      vi.stubEnv("COBUN_VIDEO_API_KEY", "trial");
      vi.stubEnv("COBUN_VIDEO_MODEL", "hearth-video");
      vi.stubEnv("COBUN_VIDEO_PROVIDER", "openai-compatible");
      for (const bad of [
        "http://localhost:3000/v1",
        "http://10.0.0.2:3000/v1",
        url + "?key=secret",
        url + "/other",
      ]) {
        vi.stubEnv("COBUN_VIDEO_BASE_URL", bad);
        expect(configuredVideoTool()).toBeUndefined();
      }
      vi.stubEnv("COBUN_VIDEO_BASE_URL", url);
      const tool = configuredVideoTool()!;
      vi.stubEnv("COBUN_VIDEO_PROVIDER", "wan");
      expect(configuredVideoTool()).toBeUndefined();
      const { ctx } = setup();
      const failed = await tool.execute({ path, prompt }, ctx);
      expect(failed.error).toContain("Insufficient media credits");
      expect(failed.error).not.toContain("private");
      expect((await tool.execute({ path, prompt }, ctx)).ok).toBe(false);
      expect(routes).toEqual(["/v1/videos", "/v1/videos"]);
    } finally {
      server.close();
      server.closeAllConnections();
    }
  });

  it("uses a single Gemini interaction and extracts only the MP4 model output", async () => {
    const { ctx, send, requests } = setup(Response.json({
      steps: [
        { type: "thought", content: [{ type: "video", data: "ignored" }] },
        {
          type: "model_output",
          content: [{ type: "video", mime_type: "video/mp4", data: video.toString("base64") }],
        },
      ],
    }));
    const tool = new VideoGenerationTool(base, key, send, "gemini");
    expect((await tool.execute({ path, prompt, duration: 2 }, ctx)).ok).toBe(false);
    const saved = await tool.execute({
      path,
      prompt,
      duration: 6,
      resolution: "1080P",
      ratio: "9:16",
    }, ctx);
    expect(saved.data).toEqual({ status: "saved", path, bytes: video.length });
    expect(requests.length).toBe(1);
    expect(requests[0].url).toBe(base + "/interactions");
    expect(new Headers(requests[0].init.headers).get("x-goog-api-key")).toBe(key());
    expect(JSON.parse(String(requests[0].init.body)).response_format)
      .toEqual({ type: "video", aspect_ratio: "9:16", duration: "6s", resolution: "1080p" });
    expect(readFileSync(join(ctx.cwd, path))).toEqual(video);
  });

  it("resumes a Grok video by GET without forwarding bearer authorization to storage", async () => {
    const { ctx, send, requests } = setup(
      Response.json({ request_id: "grok-1" }),
      new MediaHttpError(402),
      new MediaHttpError(503),
      Response.json({ status: "done", video: { url: source, respect_moderation: true } }),
      new Response(video),
    );
    const tool = new VideoGenerationTool(base, key, send, "xai");
    const { job } = (await tool.execute({ path, prompt }, ctx)).data as { job: string };
    expect((await tool.execute({ path: "elsewhere.mp4", job }, ctx)).ok).toBe(false);
    const changed = new VideoGenerationTool(base, key, send, "xai", "different");
    expect((await changed.execute({ path, job }, ctx)).ok).toBe(false);
    const billing = await tool.execute({ path, job }, ctx);
    expect(billing.error).toContain("402");
    expect(billing.metadata?.resume).toBe(true);
    const interrupted = await tool.execute({ path, job }, ctx);
    expect(interrupted.error).toContain("503");
    expect(interrupted.metadata?.resume).toBe(true);
    const saved = await tool.execute({ path, job }, ctx);
    expect(saved.ok).toBe(true);
    expect(requests.map(r => r.url)).toEqual([
      base + "/videos/generations",
      base + "/videos/grok-1",
      base + "/videos/grok-1",
      base + "/videos/grok-1",
      source,
    ]);
    expect(requests[4].init.headers).toBeUndefined();
    expect(JSON.stringify(saved)).not.toContain("signed");
  });

  it("does not download an expired or moderated video", async () => {
    for (const reply of [
      { status: "expired" },
      { status: "done", video: { url: source, respect_moderation: false } },
    ]) {
      const { ctx, send, requests } = setup(
        Response.json({ request_id: "a" }),
        Response.json(reply),
      );
      const tool = new VideoGenerationTool(base, key, send, "xai");
      const { job } = (await tool.execute({ path, prompt }, ctx)).data as { job: string };
      const result = await tool.execute({ path, job }, ctx);
      expect(result.ok).toBe(false);
      expect(requests.length).toBe(2);
      expect(readdirSync(ctx.cwd)).toEqual([]);
    }
  });

  it("keeps gateway video content requests on the configured origin", async () => {
    const { ctx, send, requests } = setup(
      Response.json({ id: "v1", status: "queued" }),
      Response.json({ id: "v1", status: "completed", url: source }),
      new Response(video),
    );
    const tool = new VideoGenerationTool(base, key, send, "openai-compatible", "relay-movie");
    const { job } = (await tool.execute({ path, prompt, ratio: "9:16", duration: 8 }, ctx))
      .data as { job: string };
    expect((await tool.execute({ path, job }, ctx)).ok).toBe(true);
    expect(requests.map(r => r.url)).toEqual([
      base + "/videos",
      base + "/videos/v1",
      base + "/videos/v1/content",
    ]);
    expect(Object.fromEntries((requests[0].init.body as FormData).entries())).toEqual({
      model: "relay-movie",
      prompt,
      seconds: "8",
      size: "720x1280",
    });
    expect(new Headers(requests[2].init.headers).get("authorization")).toBe("Bearer " + key());
  });

  it("accepts previous Wan and Runway receipts only for video in the original conversation", async () => {
    for (const provider of ["wan", "runway"] as const) {
      const { ctx, send, requests } = setup(
        Response.json(
          provider === "wan"
            ? { output: { task_id: "id", task_status: "SUCCEEDED", video_url: source } }
            : { id: "id", status: "SUCCEEDED", output: [source] },
        ),
        new Response(video),
      );
      const scope = [base, ctx.cwd, ctx.sessionId, "id"];
      if (provider === "runway") scope.push(provider);
      const job = "id."
        + createHmac("sha256", key()).update(JSON.stringify(scope)).digest("hex").slice(0, 24);
      const tool = new VideoGenerationTool(base, key, send, provider);
      expect((await tool.execute({ path, job }, { ...ctx, sessionId: "other" })).ok).toBe(false);
      expect((await tool.execute({ path, job }, ctx)).ok).toBe(true);
      expect(requests.length).toBe(2);
    }
  });
  it("uses a signed Runway image job that cannot be replayed for a video", async () => {
    const { ctx, send, requests } = setup(
      Response.json({ id: "i1" }),
      Response.json({ id: "i1", status: "SUCCEEDED", output: [source] }),
      new Response(Buffer.from(png, "base64")),
    );
    const tool = new ImageGenerationTool({ base, provider: "runway" }, key, send);
    const { job } = (await tool.execute({ path: "a.png", prompt }, ctx)).data as { job: string };
    expect(
      (await new VideoGenerationTool(base, key, send, "runway").execute({ path, job }, ctx)).ok,
    ).toBe(false);
    expect((await tool.execute({ path: "a.png", job }, ctx)).ok).toBe(true);
    expect(requests.map(r => r.url)).toEqual([base + "/text_to_image", base + "/tasks/i1", source]);
    expect(requests[2].init.headers).toBeUndefined();
  });
  it("reports a published artifact even when clearing its reservation fails", async () => {
    const { ctx, send, requests } = setup(
      Response.json({ output: { choices: [{ message: { content: [{ image: source }] } }] } }),
      new Response(Buffer.from(png, "base64")),
    );
    const tool = new ImageGenerationTool({ base, provider: "wan" }, key, send);
    const result = await tool.execute(
      { path: "image.png", prompt },
      {
        ...ctx,
        mediaJobs: {
          reserve: () => "request",
          settle: () => {
            throw new Error("private database path");
          },
        },
      },
    );
    expect(result).toMatchObject({
      ok: true,
      data: { status: "saved", path: "image.png" },
      metadata: { reservationCleanupFailed: true },
    });
    expect(JSON.stringify(result)).not.toContain("private database");
    expect(readFileSync(join(ctx.cwd, "image.png")).toString("base64")).toBe(png);
    expect(requests.length).toBe(2);
  });

  it("releases a rejected submission but keeps the reservation after a download 402", async () => {
    for (const accepted of [true, false]) {
      const { ctx, send } = setup(
        ...(accepted
          ? [
            Response.json({ output: { choices: [{ message: { content: [{ image: source }] } }] } }),
          ]
          : []),
        new MediaHttpError(402),
      );
      const settle = vi.fn();
      const tool = new ImageGenerationTool({ base, provider: "wan" }, key, send);
      const result = await tool.execute(
        { path: "image.png", prompt },
        { ...ctx, mediaJobs: { reserve: () => "request", settle } },
      );
      expect(result.ok).toBe(false);
      expect(settle).toHaveBeenCalledTimes(accepted ? 0 : 1);
      expect(result.error).toContain(accepted ? "unconfirmed" : "Insufficient");
    }
  });

  it("recognizes Wan image output and Grok base64 without sending a second prompt", async () => {
    const jpeg = Buffer.from("ffd8ff" + "ab".repeat(20) + "ffd9", "hex");
    const { ctx, send, requests } = setup(
      Response.json({ output: { choices: [{ message: { content: [{ image: source }] } }] } }),
      new Response(Buffer.from(png, "base64")),
      Response.json({ data: [{ b64_json: jpeg.toString("base64") }] }),
    );
    const wan = new ImageGenerationTool({ base, provider: "wan" }, key, send);
    const grok = new ImageGenerationTool({ base, provider: "xai" }, key, send);
    expect((await wan.execute({ path: "a.png", prompt }, ctx)).ok).toBe(true);
    expect((await grok.execute({ path: "a.jpg", prompt }, ctx)).ok).toBe(true);
    expect(requests[0].url).toBe(base + "/services/aigc/multimodal-generation/generation");
    expect(requests[1].init.headers).toBeUndefined();
    expect(JSON.parse(String(requests[2].init.body)).response_format).toBe("b64_json");
    expect(requests.length).toBe(3);
  });
});

it("records an accepted video even when cancellation races the provider reply", async () => {
  const { ctx, requests, send } = setup(Response.json({ request_id: "video-1" }));
  const abort = new AbortController();
  const transport: Transport = async (url, init, consume) => {
    const result = await send(url, init, consume);
    abort.abort();
    return result;
  };
  const events: string[] = [];
  const mediaJobs = {
    reserve: () => {
      events.push("reserved");
      return "request";
    },
    settle: (file: string, id: string, job?: string) => {
      events.push([file, id, job?.split(".")[0]].join(" "));
    },
  };
  const tool = new VideoGenerationTool(base, key, transport, "xai");
  await tool.execute({ path, prompt }, { ...ctx, abortSignal: abort.signal, mediaJobs });
  expect(events).toEqual(["reserved", path + " request video-1"]);
  const denied = await tool.execute(
    { path, prompt },
    {
      ...ctx,
      mediaJobs: {
        ...mediaJobs,
        reserve() {
          throw Error("duplicate");
        },
      },
    },
  );
  expect(denied.ok).toBe(false);
  expect(requests.length).toBe(1);
});

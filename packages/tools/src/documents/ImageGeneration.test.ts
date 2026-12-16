import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CONFIG } from "@cobun-oven/config";
import { afterEach, describe, it, expect } from "../../../../scripts/testing/support.mjs";
import { configuredImageTool, ImageGenerationTool } from "./ImageGeneration.js";

const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
const input = { path: "湖 畔.png", prompt: "A silent lake" };
const inline = () => Response.json({ data: [{ b64_json: png }] });
const base = "https://example.test/v1";

describe("Image generation", () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });
  function setup(
    reply: (url: string) => Response = inline,
    provider: "openai" | "gemini" = "openai",
  ) {
    const cwd = mkdtempSync(join(tmpdir(), "cb-image-"));
    roots.push(cwd);
    const requests: { url: string; init: RequestInit }[] = [];
    const tool = new ImageGenerationTool(
      { base, provider },
      () => "fake",
      async (url, init, consume) => {
        requests.push({ url, init });
        return consume(reply(url));
      },
    );
    return { tool, requests, ctx: { cwd, sessionId: "s1" } };
  }

  it("accepts only a configured HTTPS endpoint without credentials or query parameters", () => {
    const previous = process.env;
    try {
      process.env = { ...previous };
      delete process.env.COBUN_IMAGE_PROVIDER;
      delete process.env.COBUN_IMAGE_MODEL;
      delete process.env.COBUN_IMAGE_BASE_URL;
      expect(configuredImageTool()).toBeUndefined();
      for (const invalid of [
        "broken",
        "http://example.test",
        "https://user@example.test",
        base + "?key=hidden",
        base + "#hidden",
      ]) {
        process.env.COBUN_IMAGE_BASE_URL = invalid;
        expect(configuredImageTool()).toBeUndefined();
      }
      process.env.COBUN_IMAGE_BASE_URL = base + "/";
      expect(configuredImageTool()?.name).toBe("generate_image");
      process.env.COBUN_IMAGE_PROVIDER = "unknown";
      expect(configuredImageTool()).toBeUndefined();
    } finally {
      process.env = previous;
    }
  });

  it("sends a single OpenAI request and saves only the decoded image", async () => {
    const { tool, ctx, requests } = setup();
    const result = await tool.execute(input, ctx);
    const bytes = Buffer.from(png, "base64");
    expect(result.data).toEqual({ status: "saved", path: input.path, bytes: bytes.length });
    expect(readFileSync(join(ctx.cwd, input.path))).toEqual(bytes);
    expect(requests[0].url).toBe(base + "/images/generations");
    expect(new Headers(requests[0].init.headers).get("Authorization")).toBe("Bearer fake");
    expect(JSON.parse(String(requests[0].init.body))).toEqual({
      model: "gpt-image-2",
      prompt: input.prompt,
      n: 1,
    });
    expect((await tool.execute(input, ctx)).ok).toBe(false);
    expect(requests.length).toBe(1);
  });

  it("uses the native Gemini image response and skips internal steps", async () => {
    const { tool, ctx, requests } = setup(() => Response.json({
      steps: [
        { type: "thought" },
        {
          type: "model_output",
          content: [
            { type: "text", text: "a lake" },
            { type: "image", mime_type: "image/png", data: png },
          ],
        },
      ],
    }), "gemini");
    expect((await tool.execute({ ...input, path: "lake.webp" }, ctx)).ok).toBe(false);
    expect((await tool.execute(input, ctx)).ok).toBe(true);
    expect(requests.length).toBe(1);
    expect(requests[0].url).toBe(base + "/interactions");
    const headers = new Headers(requests[0].init.headers);
    expect(headers.get("x-goog-api-key")).toBe("fake");
    expect(headers.has("Authorization")).toBe(false);
    expect(JSON.parse(String(requests[0].init.body))).toEqual({
      model: "gemini-nano-banana-3",
      input: [{ type: "text", text: input.prompt }],
      response_format: { type: "image", mime_type: "image/png" },
      store: false,
    });
  });

  it("downloads a signed image without forwarding authorization or exposing the URL", async () => {
    const source = "https://cdn.example.test/img?private=temporary";
    const { tool, ctx, requests } = setup(url =>
      url === source
        ? new Response(Buffer.from(png, "base64"))
        : Response.json({ data: [{ url: source }] })
    );
    const result = await tool.execute(input, ctx);
    expect(result.ok).toBe(true);
    expect(JSON.stringify(result)).not.toContain("private");
    expect(requests[1].init.headers).toBeUndefined();
  });

  it("blocks unsafe paths, secrets, symlinks and cancellation before submission", async () => {
    const { tool, ctx, requests } = setup();
    const config = structuredClone(DEFAULT_CONFIG);
    config.permissions.protectedPaths = ["protected.png"];
    symlinkSync(ctx.cwd, join(ctx.cwd, "link.png"), "junction");
    for (
      const path of ["../a.png", "X:\\a.png", "link.png", "COM1.png", "protected.png", "x.svg"]
    ) {
      expect((await tool.execute({ ...input, path }, { ...ctx, config })).ok).toBe(false);
    }
    expect((await tool.execute({ ...input, prompt: "Bearer " + "X".repeat(48) }, ctx)).ok).toBe(
      false,
    );
    expect((await tool.execute(input, { ...ctx, abortSignal: AbortSignal.abort() })).ok).toBe(
      false,
    );
    expect(requests.length).toBe(0);
  });

  it("rejects unsafe downloads, oversized or malformed responses and mismatched formats", async () => {
    for (const reply of [
      () => Response.json({ data: [{ url: "http://example.test" }] }),
      () => Response.json({ data: [{ b64_json: png + "!" }] }),
      () => Response.json({ data: [{ b64_json: "ZmFrZQ==" }] }),
      () => Response.json({}, { headers: { "content-length": "50000000" } }),
      () => {
        throw Error("fake credential");
      },
    ]) {
      const { tool, ctx, requests } = setup(reply);
      const result = await tool.execute(input, ctx);
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).not.toContain("fake");
      expect(requests.length).toBe(1);
      expect(readdirSync(ctx.cwd)).toEqual([]);
    }
    const { tool, ctx } = setup();
    expect((await tool.execute({ ...input, path: "lake.jpg" }, ctx)).ok).toBe(false);
    expect(readdirSync(ctx.cwd)).toEqual([]);
  });

  it("never overwrites a concurrent creation or publishes after cancellation", async () => {
    const controller = new AbortController();
    const race = setup(() => {
      writeFileSync(join(race.ctx.cwd, input.path), "owner");
      return inline();
    });
    expect((await race.tool.execute(input, race.ctx)).ok).toBe(false);
    expect(readFileSync(join(race.ctx.cwd, input.path), "utf8")).toBe("owner");
    expect(readdirSync(race.ctx.cwd).length).toBe(1);
    const abort = setup(() => {
      controller.abort();
      return inline();
    });
    expect((await abort.tool.execute(input, { ...abort.ctx, abortSignal: controller.signal })).ok)
      .toBe(false);
    expect(readdirSync(abort.ctx.cwd)).toEqual([]);
  });
});

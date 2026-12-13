import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { indexCacheRoot, tryAcquireLocalWriterLock } from "@cobun-oven/shared";
import { ConfigLoader, ConfigSchema } from "@cobun-oven/config";
import { expect, it, mockTools as vi } from "../../../../scripts/testing/support.mjs";
import { ContextPackBuilder } from "../ContextPackBuilder.js";
import { WorkspaceRetrievalService } from "../retrieval/WorkspaceRetrievalService.js";
import { indexPolicy } from "./IndexPolicy.js";
import { resolveEmbeddingProfile } from "./EmbeddingProfile.js";
import { SymbolIndexer } from "./SymbolIndexer.js";

function embeddingConfig(port: number) {
  return ConfigSchema.parse({
    provider: { embedding: "embedding-fixture" },
    providers: {
      "embedding-fixture": {
        type: "openai-compatible",
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: "fixture",
        maxRetries: 0,
      },
    },
  });
}

it("keeps local retrieval independent of a configured remote embedding provider", () => {
  const config = embeddingConfig(5081);
  const remote = indexPolicy(config);
  const local = indexPolicy(config, { lexicalOnly: true });
  expect(remote.embedding?.space).toBeDefined();
  expect(local.embedding).toBeNull();
  expect(local.key).not.toBe(remote.key);
  expect(local.protectedPaths).toEqual(remote.protectedPaths);
  expect(indexPolicy(config).key).toBe(remote.key);
});

it("serves cold keywords during embedding and fences the superseded response", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-index-enrichment-"));
  const lifetime = new AbortController();
  const options = { signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(5_000)]) };
  const responses: ServerResponse[] = [];
  const server = createServer((request, response) => {
    request.resume();
    request.once("end", () => responses.push(response));
  });
  server.listen(0, "127.0.0.1");
  const config = vi.spyOn(ConfigLoader, "loadSync");
  try {
    await once(server, "listening", options);
    const address = server.address();
    if (!address || typeof address === "string") throw Error("Fixture did not bind.");
    config.mockReturnValue(embeddingConfig(address.port));
    const embeddingSpace = resolveEmbeddingProfile(ConfigLoader.loadSync(cwd))!.space;
    const path = join(cwd, "sample.ts");
    writeFileSync(path, "export class InitialLandmark {}");
    const service = new WorkspaceRetrievalService(cwd, { refreshIntervalMs: Infinity });
    const queryVector = vi.fn(async () => [[1, 0]]);

    const first = await service.prepare(2_048, { ...options, embeddingSpace });
    expect(first.repoMap).toContain("InitialLandmark");
    const lexical = await first.search.search("InitialLandmark", queryVector, { embeddingSpace });
    expect(lexical[0]?.text).toContain("InitialLandmark");
    expect(queryVector).not.toHaveBeenCalled();
    const firstGeneration = first.indexStatus.publishedGenerationId!;
    await vi.waitFor(() => expect(responses).toHaveLength(1));
    expect((await service.settle(options)).publishedGenerationId).toBe(firstGeneration);

    const indexer = new SymbolIndexer(cwd);
    const previousEnrichment = indexer.enrich(firstGeneration, options);
    writeFileSync(path, "export class ReplacementLandmark {}");
    const replacement = await indexer.index({ ...options, lexicalOnly: true, lockTimeoutMs: 0 });
    expect(replacement.status).toBe("published");
    expect(replacement.generationId).not.toBe(firstGeneration);
    responses[0].end(JSON.stringify({ data: [{ index: 0, embedding: [1, 0] }] }));
    expect(await previousEnrichment).toMatchObject({
      status: "skipped",
      generationId: replacement.generationId,
    });

    service.invalidate();
    await service.warm(options);
    const second = await service.prepare(2_048, { ...options, embeddingSpace });
    expect(second.repoMap).toContain("ReplacementLandmark");
    expect(second.symbolSnapshot).not.toContain("InitialLandmark");
    await vi.waitFor(() => expect(responses).toHaveLength(2));
    responses[1].end(JSON.stringify({ data: [{ index: 0, embedding: [1, 0] }] }));
    await vi.waitFor(() => {
      expect(service.getIndexStatus().generation).toBeGreaterThan(second.generation);
    });
    const enriched = await service.prepare(2_048, { ...options, embeddingSpace });
    const semantic = await enriched.search.search("unrelated phrase", queryVector, {
      embeddingSpace,
    });
    expect(semantic[0]?.text).toContain("ReplacementLandmark");
    expect(queryVector).toHaveBeenCalledTimes(1);
  } finally {
    lifetime.abort();
    config.mockRestore();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("cancels vector transport only after the last workspace owner disposes", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-index-enrichment-cancel-"));
  const config = vi.spyOn(ConfigLoader, "loadSync").mockReturnValue(embeddingConfig(22001));
  const originalFetch = globalThis.fetch;
  const first = new ContextPackBuilder(cwd);
  const second = new ContextPackBuilder(cwd);
  let transport: AbortSignal | undefined;
  try {
    globalThis.fetch = async (_url, options) => {
      transport = options?.signal ?? undefined;
      return new Promise((_, reject) => {
        transport?.addEventListener("abort", () => reject(transport!.reason), { once: true });
      });
    };
    writeFileSync(join(cwd, "sample.ts"), "export class CancellableLandmark {}");
    await first.warmCodebaseRetrieval();
    await second.warmCodebaseRetrieval();
    await vi.waitFor(() => expect(transport).toBeDefined());
    const indexer = new SymbolIndexer(cwd);
    const originalPath = indexer.indexPath;
    await first.drainBackgroundWork();
    expect(transport?.aborted).toBe(false);
    await second.drainBackgroundWork();
    expect(transport?.aborted).toBe(true);
    const release = tryAcquireLocalWriterLock(join(indexCacheRoot(cwd), "index-embeddings.sqlite"));
    expect(release).toBeDefined();
    release?.();
    expect(indexer.indexPath).toBe(originalPath);
  } finally {
    await Promise.all([first.drainBackgroundWork(), second.drainBackgroundWork()]);
    globalThis.fetch = originalFetch;
    config.mockRestore();
    rmSync(cwd, { recursive: true, force: true });
  }
});

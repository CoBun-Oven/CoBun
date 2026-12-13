import { DEFAULT_CONFIG } from "@cobun-oven/config";
import { indexPolicy } from "../indexing/IndexPolicy.js";
import { describe, expect, it, mockTools as vi } from "../../../../scripts/testing/support.mjs";
import {
  getWorkspaceRetrievalService,
  getWorkspaceRetrievalServiceCacheSize,
  MAX_CACHED_WORKSPACE_SERVICES,
  WorkspaceRetrievalService,
  type RetrievalSearch,
} from "./WorkspaceRetrievalService.js";

function deferred(): {
  promise: Promise<void>;
  resolve: () => void;
} {
  let resolvePromise = (): void => undefined;
  const promise = new Promise<void>((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, resolve: resolvePromise };
}

function fakeSearch(name: string): RetrievalSearch & { name: string } {
  return {
    name,
    load: vi.fn(async () => undefined),
    search: vi.fn(async () => []),
  };
}

describe("WorkspaceRetrievalService", () => {
  it("discards a snapshot that finishes loading after its policy was replaced", async () => {
    const config = structuredClone(DEFAULT_CONFIG);
    const first = indexPolicy(config);
    config.permissions.protectedPaths.push("private.ts");
    const second = indexPolicy(config);
    const loading = deferred(), resume = deferred();
    let loads = 0;
    const service = new WorkspaceRetrievalService(".", {
      createIndex: () => ({
        async index() {},
        async getRepoMapText() {
          return "map";
        },
      }),
      createSearch: () => ({
        ...fakeSearch("load-" + (++loads)),
        async load() {
          if (loads === 1) {
            loading.resolve();
            await resume.promise;
          }
        },
      }),
    });
    const old = service.prepare(120, { policy: first });
    await loading.promise;
    const current = service.prepare(120, { policy: second });
    resume.resolve();
    await expect(old).rejects.toThrow("policy changed");
    await expect(current).resolves.toMatchObject({ generation: 1, search: { name: "load-2" } });
    expect(service.getIndexStatus().state).toBe("ready");
  });

  it("rejects outdated evidence after a mutation while keeping the previous snapshot for diagnostics", async () => {
    let counter = 0;
    const service = new WorkspaceRetrievalService("C:/workspace", {
      createIndex: () => ({
        async index() {
          counter++;
        },
        async getRepoMapText() {
          return "map";
        },
      }),
      createSearch: () => fakeSearch("generation-" + counter),
    });
    const first = await service.prepare();
    service.invalidate();
    expect(first.isCurrentEvidence()).toBe(false);
    expect(service.getIndexStatus().hasSnapshot).toBe(true);
    const second = await service.prepare(128, { requireFresh: true });
    expect(second.generation).toBe(2);
    expect(second.isCurrentEvidence()).toBe(true);
  });
  it("coalesces cold preparation until one complete snapshot is ready", async () => {
    const firstIndex = deferred();
    const index = {
      index: vi.fn(() => firstIndex.promise),
      getRepoMapText: vi.fn(async () => "repo-map"),
    };
    const search = fakeSearch("generation-1");
    const service = new WorkspaceRetrievalService("C:/workspace", {
      createIndex: () => index,
      createSearch: () => search,
    });

    const warm = service.warm();
    const left = service.prepare();
    const right = service.prepare();
    await Promise.resolve();
    expect(index.index).toHaveBeenCalledOnce();
    expect(search.load).not.toHaveBeenCalled();

    firstIndex.resolve();
    await expect(warm).resolves.toBeUndefined();
    await expect(left).resolves.toMatchObject({
      search,
      repoMap: "repo-map",
      generation: 1,
    });
    await expect(right).resolves.toMatchObject({ search, generation: 1 });
    expect(search.load).toHaveBeenCalledOnce();
  });

  it("returns the settled load failure, honors cold backoff and recovers at the deadline", async () => {
    let now = 100;
    const load = vi.fn(async () => undefined).mockRejectedValueOnce(
      new Error("snapshot read failed"),
    );
    const index = { index: vi.fn(async () => undefined), getRepoMapText: async () => "" };
    const service = new WorkspaceRetrievalService(".", {
      now: () => now,
      retryBaseDelayMs: 20,
      createIndex: () => index,
      createSearch: () => ({ ...fakeSearch("snapshot"), load }),
    });
    const status = await service.settle({ signal: new AbortController().signal });
    expect(status).toEqual(service.getIndexStatus());
    expect(status).toMatchObject({
      state: "unavailable",
      refreshing: false,
      lastOutcome: "failed",
      nextRetryAt: 120,
    });
    now = 119;
    await expect(service.prepare()).rejects.toThrow("snapshot read failed");
    await service.warm();
    expect(index.index).toHaveBeenCalledOnce();
    now = 120;
    await expect(service.prepare()).resolves.toMatchObject({
      indexStatus: { state: "ready", consecutiveFailures: 0 },
    });
    expect(index.index).toHaveBeenCalledTimes(2);
  });

  it("keeps a shared refresh running when its initiating caller leaves", async () => {
    const gate = deferred();
    const index = {
      index: vi.fn(async (options?: { signal?: AbortSignal }) => {
        await gate.promise;
        options?.signal?.throwIfAborted();
      }),
      getRepoMapText: async () => "",
    };
    const service = new WorkspaceRetrievalService(".", {
      createIndex: () => index,
      createSearch: () => fakeSearch("snapshot"),
    });
    const first = new AbortController();
    const left = service.settle({ signal: first.signal });
    const right = service.prepare();
    first.abort();
    expect((await left).lastOutcome).toBe("aborted");
    gate.resolve();
    await expect(right).resolves.toMatchObject({ indexStatus: { state: "ready" } });
    expect(index.index).toHaveBeenCalledOnce();
  });

  it("abandons an unobserved snapshot load and serializes an immediate retry", async () => {
    const loading = deferred();
    const finish = deferred();
    const firstSearch = {
      ...fakeSearch("abandoned"),
      load: async () => {
        loading.resolve();
        await finish.promise;
      },
    };
    const nextSearch = fakeSearch("retry");
    const service = new WorkspaceRetrievalService(".", {
      createIndex: () => ({ index: async () => undefined, getRepoMapText: async () => "" }),
      createSearch: vi.fn<() => RetrievalSearch>().mockReturnValueOnce(firstSearch).mockReturnValue(
        nextSearch,
      ),
    });
    const first = new AbortController();
    const request = service.prepare(100, { signal: first.signal });
    await loading.promise;
    first.abort();
    await expect(request).rejects.toThrow();
    const retry = service.prepare();
    finish.resolve();
    await expect(retry).resolves.toMatchObject({
      search: nextSearch,
      generation: 1,
      indexStatus: { state: "ready" },
    });
  });

  it("serves the last snapshot while a coalesced background refresh runs", async () => {
    let now = 0;
    const background = deferred();
    const index = {
      index: vi
        .fn<() => Promise<void>>()
        .mockResolvedValueOnce(undefined)
        .mockReturnValueOnce(background.promise)
        .mockResolvedValueOnce(undefined),
      getRepoMapText: vi.fn(async () => "repo-map"),
    };
    const firstSearch = fakeSearch("generation-1");
    const secondSearch = fakeSearch("generation-2");
    const thirdSearch = fakeSearch("generation-3");
    const createSearch = vi
      .fn<() => RetrievalSearch>()
      .mockReturnValueOnce(firstSearch)
      .mockReturnValueOnce(secondSearch)
      .mockReturnValueOnce(thirdSearch);
    const service = new WorkspaceRetrievalService("C:/workspace", {
      now: () => now,
      refreshIntervalMs: 10,
      createIndex: () => index,
      createSearch,
    });

    await expect(service.prepare()).resolves.toMatchObject({
      search: firstSearch,
      generation: 1,
    });
    now = 11;
    await expect(service.prepare()).resolves.toMatchObject({
      search: firstSearch,
      generation: 1,
      refreshing: true,
    });
    await expect(service.prepare()).resolves.toMatchObject({
      search: firstSearch,
      generation: 1,
      refreshing: true,
    });
    expect(index.index).toHaveBeenCalledTimes(2);

    service.invalidate();
    background.resolve();
    await service.settle();
    await expect(service.prepare()).resolves.toMatchObject({
      search: thirdSearch,
      generation: 3,
    });
    expect(index.index).toHaveBeenCalledTimes(3);
  });

  it("does not turn an elapsed freshness interval into shutdown work", async () => {
    let now = 0;
    const index = {
      index: vi.fn(async () => undefined),
      getRepoMapText: vi.fn(async () => "repo-map"),
    };
    const service = new WorkspaceRetrievalService("C:/workspace", {
      now: () => now,
      refreshIntervalMs: 10,
      createIndex: () => index,
      createSearch: () => fakeSearch("snapshot"),
    });

    await service.prepare();
    now = 100;
    await service.settle();

    expect(index.index).toHaveBeenCalledOnce();
  });

  it("bounds the process-wide workspace cache for project switching", () => {
    for (let index = 0; index < MAX_CACHED_WORKSPACE_SERVICES + 3; index += 1) {
      getWorkspaceRetrievalService(`C:/cobun-cache-test-${index}`);
    }

    expect(getWorkspaceRetrievalServiceCacheSize()).toBeLessThanOrEqual(
      MAX_CACHED_WORKSPACE_SERVICES,
    );
  });

  it("reports unavailable on cold failure, avoids hot-loop backoff, and detaches aborted waiters without stopping active callers", async () => {
    let now = 100;
    const index = {
      index: vi
        .fn<
          () => Promise<
            { status: "failed" | "unchanged" | "published"; reason?: string; completedAt: number }
          >
        >()
        .mockResolvedValueOnce({
          status: "failed",
          reason: "disk full sk-secret-should-redact",
          completedAt: 100,
        })
        .mockResolvedValueOnce({ status: "published", completedAt: 200 })
        .mockResolvedValueOnce({ status: "unchanged", completedAt: 300 }),
      getRepoMapText: vi.fn(async () => "repo-map"),
    };
    const service = new WorkspaceRetrievalService("C:/cold-failure", {
      now: () => now,
      refreshIntervalMs: 10,
      retryBaseDelayMs: 500,
      createIndex: () => index,
      createSearch: () => fakeSearch("ready"),
    });

    expect(service.getIndexStatus()).toMatchObject({
      state: "idle",
      lastOutcome: "none",
      consecutiveFailures: 0,
      hasSnapshot: false,
    });
    expect(service.getIndexStatus().degradedReason).toBeUndefined();

    await expect(service.prepare()).rejects.toThrow("Workspace index is unavailable");
    expect(service.getIndexStatus()).toMatchObject({
      state: "unavailable",
      lastOutcome: "failed",
      consecutiveFailures: 1,
      hasSnapshot: false,
    });

    // Recovery works on explicit settle without hot-looping.
    const settled = await service.settle();
    expect(settled).toMatchObject({
      state: "ready",
      lastOutcome: "published",
      generation: 1,
      consecutiveFailures: 0,
    });

    // Unchanged scan advances checkedAt without inflating generation.
    now = 1_000;
    await service.warm();
    expect(service.getIndexStatus()).toMatchObject({
      state: "ready",
      lastOutcome: "unchanged",
      generation: 1,
    });

    // Aborting one coalesced SymbolIndexer waiter leaves active caller unaffected.
    const { SymbolIndexer } = await import("../indexing/SymbolIndexer.js");
    const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "cobun-waiter-abort-"));
    try {
      writeFileSync(join(dir, "sample.ts"), "export const x = 1;");
      const indexerA = new SymbolIndexer(dir);
      const indexerB = new SymbolIndexer(dir);
      const controllerB = new AbortController();
      const pA = indexerA.index();
      const pB = indexerB.index({ signal: controllerB.signal });
      controllerB.abort();
      const [resA, resB] = await Promise.all([pA, pB]);
      expect(resB.status).toBe("aborted");
      expect(["published", "unchanged"]).toContain(resA.status);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

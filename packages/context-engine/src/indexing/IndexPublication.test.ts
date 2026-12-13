import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "../../../../scripts/testing/support.mjs";
import { indexCacheRoot, indexWorkspaceScope, publishedSymbolsPath } from "@cobun-oven/shared";
import { SymbolIndexer } from "./SymbolIndexer.js";
import { HybridSearch } from "../search/HybridSearch.js";

it("keeps readers on the complete index after a writer dies and a contending process takes over", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-index-owner-"));
  const loader = new URL("../../../../scripts/testing/register.mjs", import.meta.url).href;
  const indexer = new URL("./SymbolIndexer.ts", import.meta.url).href;
  const start = (pause: boolean) =>
    spawn(process.execPath, [
      "--import",
      loader,
      "--input-type=module",
      "-e",
      `
    import {promises as fs} from "node:fs";
    import {SymbolIndexer} from ${JSON.stringify(indexer)};
    const rename=fs.rename;
    fs.rename=async(from,to)=>{
      await rename(from,to);
      if(${pause} && to.endsWith("vector_store.json")){
        process.send("partial");
        await new Promise(()=>{setInterval(()=>{},1000);});
      }
    };
    process.send("started");
    await new SymbolIndexer(process.cwd()).index();
  `,
    ], { cwd, stdio: ["ignore", "ignore", "inherit", "ipc"] });
  const children: ReturnType<typeof start>[] = [];
  try {
    writeFileSync(join(cwd, "landmark.ts"), "export class OriginalLandmark {}");
    await new SymbolIndexer(cwd).index();
    const previous = publishedSymbolsPath(cwd);
    writeFileSync(join(cwd, "landmark.ts"), "export class AbandonedLandmark {}");
    const first = start(true);
    children.push(first);
    for (;;) {
      const [message] = await once(first, "message", { signal: AbortSignal.timeout(10000) });
      if (message === "partial") break;
    }
    writeFileSync(join(cwd, "landmark.ts"), "export class RecoveredLandmark {}");
    const second = start(false);
    children.push(second);
    const finished = once(second, "close", { signal: AbortSignal.timeout(12000) });
    await once(second, "message", { signal: AbortSignal.timeout(8000) });
    expect(publishedSymbolsPath(cwd)).toBe(previous);
    expect((await new HybridSearch(cwd).search("OriginalLandmark", async () => []))[0]?.text)
      .toContain("OriginalLandmark");
    first.kill("SIGKILL");
    expect((await finished)[0]).toBe(0);
    const published = publishedSymbolsPath(cwd);
    expect(published).not.toBe(previous);
    expect(readFileSync(published, "utf8")).toContain("RecoveredLandmark");
    const matches = await new HybridSearch(cwd).search("RecoveredLandmark", async () => []);
    expect(matches[0]?.text).toContain("RecoveredLandmark");
    expect(matches[0]?.text).not.toContain("AbandonedLandmark");
  } finally {
    for (const child of children)
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("makes two successful processes base their updates on the preceding complete generation", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-index-serialize-"));
  const loader = new URL("../../../../scripts/testing/register.mjs", import.meta.url).href;
  const publisher = new URL("./IndexPublication.ts", import.meta.url).href;
  const paths = new URL("../cachePaths.ts", import.meta.url).href;
  const search = new URL("../search/HybridSearch.ts", import.meta.url).href;
  const run = (id: string) =>
    spawn(process.execPath, [
      "--import",
      loader,
      "--input-type=module",
      "-e",
      `
    import {publishIndex} from ${JSON.stringify(publisher)};
    import {getCoBunCachePath} from ${JSON.stringify(paths)};
    import {HybridSearch} from ${JSON.stringify(search)};
    import {writeFileSync,readFileSync,existsSync} from "node:fs";
    process.send("starting");
    await publishIndex(process.cwd(),async()=>{
      const id=${JSON.stringify(id)};
      const path=getCoBunCachePath(process.cwd(),"symbols.json");
      const ids=existsSync(path)?JSON.parse(readFileSync(path,"utf8")):[];
      const store=new HybridSearch(process.cwd());
      await store.addDocuments([{id,text:id,vector:id==="first"?[1,0]:[0,1],metadata:{filePath:id+".ts",startLine:1,endLine:1}}]);
      writeFileSync(path,JSON.stringify([...ids,id]));
      if(id==="first"){
        const release=new Promise(resolve=>process.once("message",resolve));
        process.send("staged");
        await release;
      }
      return true;
    });
  `,
    ], { cwd, stdio: ["ignore", "ignore", "inherit", "ipc"] });
  const first = run("first");
  let second: ReturnType<typeof run> | undefined;
  try {
    const timeout = AbortSignal.timeout(12000);
    const firstDone = once(first, "close", { signal: timeout });
    while ((await once(first, "message", { signal: timeout }))[0] !== "staged") {}
    second = run("second");
    const secondDone = once(second, "close", { signal: timeout });
    await once(second, "message", { signal: timeout });
    first.send("publish");
    expect((await firstDone)[0]).toBe(0);
    expect((await secondDone)[0]).toBe(0);
    expect(JSON.parse(readFileSync(publishedSymbolsPath(cwd), "utf8"))).toEqual([
      "first",
      "second",
    ]);
    const store = new HybridSearch(cwd);
    expect((await store.search("unrelated", async () => [[0, 1]]))[0]?.id).toBe("second");
    expect((await store.search("first", async () => []))[0]?.id).toBe("first");
  } finally {
    for (const child of [first, second])
      if (child && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("rebuilds an unusable generation pointer without following its contents", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-index-pointer-"));
  try {
    writeFileSync(join(cwd, "fixture.ts"), "export class Landmark {}");
    const index = new SymbolIndexer(cwd);
    await index.index();
    writeFileSync(join(cwd, ".cobun", "index-current"), "../other");
    await index.index();
    expect(readFileSync(publishedSymbolsPath(cwd), "utf8")).toContain("Landmark");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("serves A as stale when pointer swap fails, recovers to B, and cancels lock waiters cleanly", async () => {
  const { promises: fsPromises } = await import("node:fs");
  const { WorkspaceRetrievalService } = await import("../retrieval/WorkspaceRetrievalService.js");
  const { publishIndex } = await import("./IndexPublication.js");
  const cwd = mkdtempSync(join(tmpdir(), "cobun-index-stale-"));
  const realRename = fsPromises.rename;
  try {
    const file = join(cwd, "fixture.ts");
    writeFileSync(file, "export class AlphaOriginToken {}");
    let now = 1000;
    const service = new WorkspaceRetrievalService(cwd, {
      now: () => now,
      refreshIntervalMs: 10_000,
      retryBaseDelayMs: 5000,
    });
    const first = await service.prepare();
    expect(first.indexStatus.state).toBe("ready");
    expect((await first.search.search("AlphaOriginToken", async () => []))[0]?.text).toContain(
      "AlphaOriginToken",
    );

    // Edit source to B and inject pointer swap disk error.
    writeFileSync(file, "export class OmegaTargetSignal {}");
    service.invalidate();
    let failPointerRename = true;
    fsPromises.rename =
      (async (from: Parameters<typeof realRename>[0], to: Parameters<typeof realRename>[1]) => {
        if (failPointerRename && String(to).endsWith("index-current")) {
          const err = new Error("ENOSPC: injected pointer write failure") as NodeJS.ErrnoException;
          err.code = "ENOSPC";
          throw err;
        }
        return realRename(from, to);
      }) as typeof fsPromises.rename;

    const failedStatus = await service.settle();
    expect(failedStatus.state).toBe("stale");
    expect(failedStatus.lastOutcome).toBe("failed");
    expect(failedStatus.pendingChanges).toBe(true);
    expect(failedStatus.consecutiveFailures).toBe(1);
    expect(failedStatus.degradedReason).toContain("stale");
    expect(failedStatus.lastFailureReason).toContain("ENOSPC");

    // During backoff, prepare() must continue serving A without hot-looping refresh attempts.
    const duringFailure = await service.prepare();
    expect(duringFailure.indexStatus.state).toBe("stale");
    expect((await duringFailure.search.search("AlphaOriginToken", async () => []))[0]?.text)
      .toContain("AlphaOriginToken");
    expect(await duringFailure.search.search("OmegaTargetSignal", async () => [])).toEqual([]);

    // Restore disk writes and settle -> Version B is published and state becomes ready.
    failPointerRename = false;
    const recoveredStatus = await service.settle();
    expect(recoveredStatus.state).toBe("ready");
    expect(recoveredStatus.lastOutcome).toBe("published");
    expect(recoveredStatus.pendingChanges).toBe(false);
    expect(recoveredStatus.consecutiveFailures).toBe(0);
    const recovered = await service.prepare();
    expect((await recovered.search.search("OmegaTargetSignal", async () => []))[0]?.text)
      .toContain("OmegaTargetSignal");

    // Repeated unchanged refresh stays "unchanged" and does not bump generation.
    const prevGeneration = service.getIndexStatus().generation;
    now += 100_000;
    await service.warm();
    const afterUnchanged = service.getIndexStatus();
    expect(afterUnchanged.lastOutcome).toBe("unchanged");
    expect(afterUnchanged.generation).toBe(prevGeneration);

    // Hold lock from a separate real process and cancel a waiting SymbolIndexer caller cleanly.
    const child = spawn(
      process.execPath,
      [
        "--import",
        new URL("../../../../scripts/testing/register.mjs", import.meta.url).href,
        "--input-type=module",
        "-e",
        `
          import { tryAcquireLocalWriterLock, indexCacheRoot } from "@cobun-oven/shared";
          import { join } from "node:path";
          const lockPath = join(indexCacheRoot(process.cwd()), "index-writer.sqlite");
          const release = tryAcquireLocalWriterLock(lockPath);
          if (!release) process.exit(2);
          process.send("locked");
          await new Promise((resolve) => process.once("message", resolve));
          release();
        `,
      ],
      { cwd, stdio: ["ignore", "ignore", "inherit", "ipc"] },
    );
    try {
      await once(child, "message", { signal: AbortSignal.timeout(5000) });
      const controller = new AbortController();
      const startedAt = Date.now();
      setTimeout(() => controller.abort(), 80);
      const aborted = await new SymbolIndexer(cwd).index({ signal: controller.signal });
      expect(aborted.status).toBe("aborted");
      expect(Date.now() - startedAt).toBeLessThan(1500);
      const childClosed = once(child, "close", { signal: AbortSignal.timeout(5000) });
      child.send("release");
      expect((await childClosed)[0]).toBe(0);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }

    // After holder releases lock, a subsequent publish succeeds cleanly.
    const published = await publishIndex(cwd, async () => true);
    expect(published.status).toBe("published");
  } finally {
    fsPromises.rename = realRename;
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("keeps a prepared repository map and search on the same snapshot across external publication", async () => {
  const { WorkspaceRetrievalService } = await import("../retrieval/WorkspaceRetrievalService.js");
  const cwd = mkdtempSync(join(tmpdir(), "cobun-index-reader-"));
  try {
    const file = join(cwd, "fixture.ts");
    writeFileSync(file, "export class OriginalLandmark {}");
    const service = new WorkspaceRetrievalService(cwd, { refreshIntervalMs: Infinity });
    const original = await service.prepare();
    writeFileSync(file, "export class ReplacementLandmark {}");
    await new SymbolIndexer(cwd).index();
    const cached = await service.prepare();
    expect(cached.repoMap).toBe(original.repoMap);
    expect(cached.symbolSnapshot).toContain("OriginalLandmark");
    expect((await cached.search.search("OriginalLandmark", async () => []))[0]?.text).toContain(
      "OriginalLandmark",
    );
    service.invalidate();
    await service.settle();
    const refreshed = await service.prepare();
    expect(refreshed.symbolSnapshot).toContain("ReplacementLandmark");
    expect((await refreshed.search.search("ReplacementLandmark", async () => []))[0]?.text)
      .toContain("ReplacementLandmark");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("switches search and landmarks to a different checkout without waiting for the freshness interval", async () => {
  const { WorkspaceRetrievalService } = await import("../retrieval/WorkspaceRetrievalService.js");
  const cwd = mkdtempSync(join(tmpdir(), "cobun-index-branch-"));
  const git = (...args: string[]) =>
    execFileSync("git", [
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.test",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ], { cwd, stdio: "ignore" });
  try {
    git("init", "-b", "feature/topic");
    const file = join(cwd, "landmarks.ts");
    writeFileSync(file, "export class FirstBranchLandmark {}");
    git("add", "landmarks.ts");
    git("commit", "-m", "first");
    const service = new WorkspaceRetrievalService(cwd, { refreshIntervalMs: Infinity });
    const firstRoot = indexCacheRoot(cwd);
    const first = await service.prepare();
    expect(first.symbolSnapshot).toContain("FirstBranchLandmark");

    let signalLoad!: () => void, releaseLoad!: () => void;
    const firstLoad = new Promise<void>(resolve => {
      signalLoad = resolve;
    });
    const release = new Promise<void>(resolve => {
      releaseLoad = resolve;
    });
    let loadCount = 0;
    const waiting = new WorkspaceRetrievalService(cwd, {
      createSearch: () => {
        const search = new HybridSearch(cwd);
        const load = search.load.bind(search);
        search.load = async () => {
          if (++loadCount === 1) {
            signalLoad();
            await release;
          }
          await load();
        };
        return search;
      },
    });
    const pending = waiting.prepare();
    try {
      await firstLoad;

      git("checkout", "-b", "feature_topic");
      writeFileSync(file, "export class SecondBranchLandmark {}");
      git("add", "landmarks.ts");
      git("commit", "-m", "second");
      expect(await service.getPublishedRepoMap()).toBe("");
      const second = await service.prepare();
      expect(second.isCurrentCheckout()).toBe(true);
      expect(second.symbolSnapshot).toContain("SecondBranchLandmark");
      expect(second.symbolSnapshot).not.toContain("FirstBranchLandmark");
      expect(second.repoMap).toContain("SecondBranchLandmark");
      expect(await service.getPublishedRepoMap()).toBe(second.repoMap);
      expect((await second.search.search("SecondBranchLandmark", async () => []))[0]?.text)
        .toContain("SecondBranchLandmark");
      expect(indexCacheRoot(cwd)).not.toBe(firstRoot);

      const whilePreviousLoads = await waiting.prepare(2048, { signal: AbortSignal.timeout(2000) });
      expect(whilePreviousLoads.symbolSnapshot).toContain("SecondBranchLandmark");
    } finally {
      releaseLoad();
      expect((await pending).symbolSnapshot).toContain("SecondBranchLandmark");
    }

    expect(first.isCurrentCheckout()).toBe(false);
    git("checkout", "--detach", "feature/topic");
    const firstDetached = indexCacheRoot(cwd);
    expect((await service.prepare()).symbolSnapshot).toContain("FirstBranchLandmark");
    git("checkout", "--detach", "feature_topic");
    expect(indexCacheRoot(cwd)).not.toBe(firstDetached);
    expect((await service.prepare()).symbolSnapshot).toContain("SecondBranchLandmark");
    git("checkout", "feature/topic");
    expect((await service.prepare()).symbolSnapshot).toContain("FirstBranchLandmark");
    const linked = join(cwd, "linked");
    git("worktree", "add", "--detach", linked, "feature_topic");
    const linkedService = new WorkspaceRetrievalService(linked);
    expect((await linkedService.prepare()).symbolSnapshot).toContain("SecondBranchLandmark");
    git("-C", linked, "checkout", "--detach", "feature/topic");
    expect((await linkedService.prepare()).symbolSnapshot).toContain("FirstBranchLandmark");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("refreshes a fast-forward and hard reset on the same branch without serving its previous revision", async () => {
  const { WorkspaceRetrievalService } = await import("../retrieval/WorkspaceRetrievalService.js");
  const cwd = mkdtempSync(join(tmpdir(), "cobun-index-same-branch-"));
  const git = (...args: string[]) =>
    execFileSync("git", [
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.test",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ], { cwd, stdio: "ignore" });
  try {
    git("init", "-b", "main");
    git("config", "core.logAllRefUpdates", "false");
    const file = join(cwd, "landmarks.ts");
    writeFileSync(file, "export class OriginalRevision {}");
    git("add", "landmarks.ts");
    git("commit", "-m", "original");
    git("tag", "original");
    git("checkout", "-b", "next");
    writeFileSync(file, "export class MergedRevision {}");
    git("add", "landmarks.ts");
    git("commit", "-m", "next");
    git("checkout", "main");
    git("pack-refs", "--all");
    const index = new WorkspaceRetrievalService(cwd, { refreshIntervalMs: Infinity });
    const first = await index.prepare();
    const scope = indexWorkspaceScope(cwd);
    expect(first.symbolSnapshot).toContain("OriginalRevision");

    git("merge", "--ff-only", "next");
    expect(indexCacheRoot(cwd)).toBe(scope.root);
    expect(indexWorkspaceScope(cwd).checkout).not.toBe(scope.checkout);
    expect(first.isCurrentCheckout()).toBe(false);
    expect(() => publishedSymbolsPath(cwd)).toThrow(/previous checkout/);
    const merged = await index.prepare();
    expect(merged.repoMap).toContain("MergedRevision");
    expect(readFileSync(publishedSymbolsPath(cwd), "utf8")).toContain("MergedRevision");

    git("commit", "--allow-empty", "-m", "no code changes");
    expect(() => publishedSymbolsPath(cwd)).toThrow(/previous checkout/);
    expect((await index.prepare()).repoMap).toContain("MergedRevision");
    expect(readFileSync(publishedSymbolsPath(cwd), "utf8")).toContain("MergedRevision");

    git("reset", "--hard", "original");
    expect(merged.isCurrentCheckout()).toBe(false);
    expect((await index.prepare()).repoMap).toContain("OriginalRevision");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

for (const move of ["switch away and back", "commit on the same branch"] as const)
  it("does not publish a scan if Git changes during the pointer write: " + move, async () => {
    const { promises: fs } = await import("node:fs");
    const { currentPublishedGenerationId, publishIndex } = await import("./IndexPublication.js");
    const cwd = mkdtempSync(join(tmpdir(), "cobun-index-checkout-race-"));
    const git = (...args: string[]) =>
      execFileSync("git", [
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.test",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ], { cwd, stdio: "ignore" });
    const realWriteFile = fs.writeFile;
    try {
      git("init", "-b", "main");
      git("commit", "--allow-empty", "-m", "fixture");
      git("branch", "other");
      const root = indexCacheRoot(cwd);
      const before = await publishIndex(cwd, async () => true);
      let switched = false;
      fs.writeFile = async (...args) => {
        await realWriteFile(...args);
        if (String(args[0]).endsWith("pointer.tmp")) {
          if (move === "switch away and back") {
            git("checkout", "other");
            git("checkout", "main");
          } else {
            git("commit", "--allow-empty", "-m", "concurrent commit");
          }
          switched = true;
        }
      };
      expect((await publishIndex(cwd, async () => true)).status).toBe("skipped");
      expect(switched).toBe(true);
      expect(indexCacheRoot(cwd)).toBe(root);
      expect(currentPublishedGenerationId(root)).toBe(before.generationId);
    } finally {
      fs.writeFile = realWriteFile;
      rmSync(cwd, { recursive: true, force: true });
    }
  });

it("discards a cancelled build before publishing its pointer and releases the writer", async () => {
  const { readdirSync } = await import("node:fs");
  const { indexCacheRoot } = await import("@cobun-oven/shared");
  const { currentPublishedGenerationId, publishIndex } = await import("./IndexPublication.js");
  const cwd = mkdtempSync(join(tmpdir(), "cobun-cancel-publication-"));
  try {
    const root = indexCacheRoot(cwd);
    const published = await publishIndex(cwd, async () => true);
    for (const changed of [true, false]) {
      const controller = new AbortController();
      const result = await publishIndex(cwd, async () => {
        controller.abort();
        return changed;
      }, { signal: controller.signal });
      expect(result).toMatchObject({ status: "aborted", generationId: published.generationId });
      expect(currentPublishedGenerationId(root)).toBe(published.generationId);
      expect(readdirSync(join(root, "index-generations"))).toEqual([published.generationId]);
    }
    expect((await publishIndex(cwd, async () => true, { lockTimeoutMs: 0 })).status).toBe(
      "published",
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("honors cancellation during pointer flush, before the atomic rename", async () => {
  const { promises: fs } = await import("node:fs");
  const { indexCacheRoot } = await import("@cobun-oven/shared");
  const { currentPublishedGenerationId, publishIndex } = await import("./IndexPublication.js");
  const cwd = mkdtempSync(join(tmpdir(), "cobun-cancel-pointer-"));
  const realWriteFile = fs.writeFile;
  try {
    const previous = await publishIndex(cwd, async () => true);
    const controller = new AbortController();
    fs.writeFile = async (...args) => {
      await realWriteFile(...args);
      if (String(args[0]).endsWith("pointer.tmp")) controller.abort();
    };
    const result = await publishIndex(cwd, async () => true, { signal: controller.signal });
    expect(result.status).toBe("aborted");
    expect(currentPublishedGenerationId(indexCacheRoot(cwd))).toBe(previous.generationId);
  } finally {
    fs.writeFile = realWriteFile;
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("reports a committed generation even when expired snapshot cleanup fails", async () => {
  const { promises: fs } = await import("node:fs");
  const { currentPublishedGenerationId, publishIndex } = await import("./IndexPublication.js");
  const cwd = mkdtempSync(join(tmpdir(), "cobun-index-expiration-"));
  const remove = fs.rm;
  try {
    await publishIndex(cwd, async () => true);
    const root = indexCacheRoot(cwd);
    const expired = join(root, "index-generations", "index-11111111-1111-1111-1111-111111111111");
    await fs.mkdir(expired);
    await fs.utimes(expired, 1, 1);
    let attemptedCleanup = false;
    fs.rm = async (...args) => {
      if (String(args[0]) === expired) {
        attemptedCleanup = true;
        throw new Error("snapshot held by a reader");
      }
      return remove(...args);
    };
    const result = await publishIndex(cwd, async () => true);
    expect(attemptedCleanup).toBe(true);
    expect(result.status).toBe("published");
    expect(currentPublishedGenerationId(root)).toBe(result.generationId);
  } finally {
    fs.rm = remove;
    rmSync(cwd, { recursive: true, force: true });
  }
});

import { indexPolicy } from "./IndexPolicy.js";
import { SYMBOL_INDEX_VERSION } from "./SymbolIndexSnapshot.js";
import { ConfigLoader, ConfigSchema } from "@cobun-oven/config";
import { getCoBunCachePath } from "../cachePaths.js";
import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  mockTools as vi,
} from "../../../../scripts/testing/support.mjs";
import {
  writeFileSync,
  rmSync,
  mkdirSync,
  existsSync,
  readFileSync,
  mkdtempSync,
  promises as fs,
  statSync,
  utimesSync,
} from "fs";
import { join } from "path";
import { tmpdir } from "os";
import {
  getEmbeddingProvider,
  type IndexRunResult,
  SymbolIndexer,
  SymbolIndexSchema,
} from "./SymbolIndexer.js";
import { resolveEmbeddingProfile } from "./EmbeddingProfile.js";
import { WorkspaceRetrievalService } from "../retrieval/WorkspaceRetrievalService.js";
import { HybridSearch } from "../search/HybridSearch.js";

describe("SymbolIndexer tests", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "cobun-symbol-indexer-test-"));

    // Create a mock cobun config in target dir
    const configContent = `
name: test-project
context:
  ignore:
    - node_modules/**
    - dist/**
`;
    writeFileSync(join(tempDir, "cobun.config.yaml"), configContent, "utf8");
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("falls back to lexical search for the official DeepSeek API", () => {
    const provider = getEmbeddingProvider({
      provider: { default: "deepseek-openai" },
      providers: {
        "deepseek-openai": {
          type: "openai-compatible",
          baseUrl: "https://api.deepseek.com/v1",
          apiKey: "deepseek-test-key",
        },
      },
    });

    expect(provider).toBeNull();
  });

  it("never assumes a missing compatible base URL has embeddings", () => {
    const provider = getEmbeddingProvider({
      provider: { default: "deepseek-openai" },
      providers: {
        "deepseek-openai": {
          type: "openai-compatible",
          apiKey: "deepseek-test-key",
        },
      },
    });

    expect(provider).toBeNull();
  });

  it("honors a separately selected compatible embedding provider", () => {
    const provider = getEmbeddingProvider({
      provider: {
        default: "deepseek-openai",
        embedding: "private-embeddings",
      },
      providers: {
        "deepseek-openai": {
          type: "openai-compatible",
          baseUrl: "https://api.deepseek.com",
          apiKey: "deepseek-test-key",
        },
        "private-embeddings": {
          type: "openai-compatible",
          baseUrl: "https://embeddings.example.com/v1",
          apiKey: "embedding-test-key",
        },
      },
    });

    expect(provider?.type).toBe("openai");
  });

  it("uses a separately configured OpenAI provider for embeddings", () => {
    const provider = getEmbeddingProvider({
      provider: { default: "deepseek-openai" },
      providers: {
        "deepseek-openai": {
          type: "openai-compatible",
          baseUrl: "https://api.deepseek.com",
          apiKey: "deepseek-test-key",
        },
        "openai-embeddings": {
          type: "openai",
          baseUrl: "https://api.openai.com/v1",
          apiKey: "openai-test-key",
        },
      },
    });

    expect(provider).not.toBeNull();
    expect(provider?.type).toBe("openai");
  });

  it("does not auto-select an unrelated Ollama fallback", () => {
    const provider = getEmbeddingProvider({
      provider: { default: "deepseek-openai" },
      providers: {
        "deepseek-openai": {
          type: "openai-compatible",
          baseUrl: "https://api.deepseek.com",
          apiKey: "deepseek-test-key",
        },
        ollama: {
          type: "ollama",
          baseUrl: "http://localhost:11434",
        },
      },
    });

    expect(provider).toBeNull();
  });

  it("allows Ollama when it is the active embedding provider", () => {
    const active = getEmbeddingProvider({
      provider: { default: "ollama" },
      providers: {
        ollama: {
          type: "ollama",
          baseUrl: "http://localhost:11434",
        },
      },
    });
    const explicit = getEmbeddingProvider({
      provider: { default: "deepseek-openai", embedding: "ollama" },
      providers: {
        ollama: {
          type: "ollama",
          baseUrl: "http://localhost:11434",
        },
      },
    });

    expect(active?.type).toBe("ollama");
    expect(explicit?.type).toBe("ollama");
  });

  it("deduplicates concurrent indexing for the same workspace", async () => {
    let releaseIndex!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseIndex = resolve;
    });
    const prototype = SymbolIndexer.prototype as unknown as {
      performIndex(): Promise<IndexRunResult>;
    };
    const performIndex = vi
      .spyOn(prototype, "performIndex")
      .mockImplementation(async () => {
        await gate;
        return { status: "unchanged", completedAt: Date.now() };
      });

    try {
      const first = new SymbolIndexer(tempDir).index();
      const second = new SymbolIndexer(tempDir).index();

      expect(performIndex).toHaveBeenCalledTimes(1);
      expect(second).toBe(first);

      releaseIndex();
      await Promise.all([first, second]);

      await new SymbolIndexer(tempDir).index();
      expect(performIndex).toHaveBeenCalledTimes(2);
    } finally {
      releaseIndex();
      performIndex.mockRestore();
    }
  });

  it(
    "should parse class, interface, function, and constants and cache them in symbols.json",
    { timeout: 60000 },
    async () => {
      const srcDir = join(tempDir, "src");
      mkdirSync(srcDir, { recursive: true });

      const code = `
// This is a comment class IgnoredClass
export class User {
  constructor(public name: string) {}
}

export interface AuthDetails {
  token: string;
}

export type Status = 'active' | 'inactive';

export async function login(user: User): Promise<boolean> {
  return true;
}

export const API_URL = 'http://localhost';
`;
      writeFileSync(join(srcDir, "index.ts"), code, "utf8");

      const indexer = new SymbolIndexer(tempDir);
      await indexer.index();

      const indexPath = getCoBunCachePath(tempDir, "symbols.json");
      expect(existsSync(indexPath)).toBe(true);

      const raw = readFileSync(getCoBunCachePath(tempDir, "symbols.json"), "utf8");
      const index = SymbolIndexSchema.parse(JSON.parse(raw));

      const fileIndex = index.files["src/index.ts"];
      expect(fileIndex).toBeDefined();
      expect(fileIndex.symbols.length).toBe(5);

      const names = fileIndex.symbols.map((symbol) => symbol.name);
      expect(names).toContain("User");
      expect(names).toContain("AuthDetails");
      expect(names).toContain("Status");
      expect(names).toContain("login");
      expect(names).toContain("API_URL");

      // Test Search
      const searchRes = await indexer.search("auth");
      expect(searchRes.length).toBe(1);
      expect(searchRes[0].name).toBe("AuthDetails");
      expect(searchRes[0].filePath).toBe("src/index.ts");
      expect(searchRes[0].type).toBe("interface");
    },
  );

  it(
    "indexes Python symbols and makes their chunks searchable",
    { timeout: 60000 },
    async () => {
      const packageDir = join(tempDir, "forecast");
      mkdirSync(packageDir, { recursive: true });
      writeFileSync(
        join(packageDir, "models.py"),
        `class DemandForecast:\n    pass\n`,
        "utf8",
      );
      writeFileSync(
        join(packageDir, "solver.py"),
        `from .models import DemandForecast\n\nMAX_CAPACITY = 60\n\ndef optimize_schedule(data):\n    return DemandForecast()\n`,
        "utf8",
      );

      const indexer = new SymbolIndexer(tempDir);
      await indexer.index();

      const index = SymbolIndexSchema.parse(
        JSON.parse(
          readFileSync(getCoBunCachePath(tempDir, "symbols.json"), "utf8"),
        ),
      );
      expect(index.version).toBe(SYMBOL_INDEX_VERSION);
      expect(index.files["forecast/solver.py"]).toMatchObject({
        language: "python",
        imports: [".models"],
        symbols: expect.arrayContaining([
          expect.objectContaining({ name: "MAX_CAPACITY", type: "constant" }),
          expect.objectContaining({
            name: "optimize_schedule",
            type: "function",
          }),
        ]),
      });
      await expect(indexer.search("DemandForecast")).resolves.toEqual([
        expect.objectContaining({
          name: "DemandForecast",
          filePath: "forecast/models.py",
        }),
      ]);

      const hybridSearch = new HybridSearch(tempDir);
      await expect(
        hybridSearch.search(
          "optimize schedule capacity",
          async () => {
            throw new Error("lexical-only test");
          },
          { limit: 5 },
        ),
      ).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            metadata: expect.objectContaining({
              filePath: "forecast/solver.py",
            }),
          }),
        ]),
      );
    },
  );

  it(
    "should incrementally update, clean up deleted files, and respect ignore lists",
    { timeout: 60000 },
    async () => {
      const srcDir = join(tempDir, "src");
      mkdirSync(srcDir, { recursive: true });

      writeFileSync(join(srcDir, "a.ts"), "export class A {}", "utf8");
      writeFileSync(join(srcDir, "b.ts"), "export class B {}", "utf8");

      const indexer = new SymbolIndexer(tempDir);
      await indexer.index();

      let raw = readFileSync(getCoBunCachePath(tempDir, "symbols.json"), "utf8");
      let index = JSON.parse(raw);
      expect(Object.keys(index.files).length).toBe(2);

      // 1. Delete b.ts and run indexer again
      rmSync(join(srcDir, "b.ts"));
      await indexer.index();

      raw = readFileSync(getCoBunCachePath(tempDir, "symbols.json"), "utf8");
      index = JSON.parse(raw);
      expect(Object.keys(index.files).length).toBe(1);
      expect(index.files["src/a.ts"]).toBeDefined();
      expect(index.files["src/b.ts"]).toBeUndefined();
    },
  );

  it(
    "should parse imports, compute PageRank, and generate a token-bounded repo map",
    { timeout: 60000 },
    async () => {
      const srcDir = join(tempDir, "src");
      mkdirSync(srcDir, { recursive: true });

      // File A imports B
      const codeA = `
import { B } from './b.js';
export class A {
  useB() { return new B(); }
}
`;
      // File B imports C
      const codeB = `
import { C } from './c.js';
export class B {
  useC() { return new C(); }
}
`;
      // File C has no imports but is imported by B
      const codeC = `
export class C {
  hello() { console.log('hello'); }
}
`;

      writeFileSync(join(srcDir, "a.ts"), codeA, "utf8");
      writeFileSync(join(srcDir, "b.ts"), codeB, "utf8");
      writeFileSync(join(srcDir, "c.ts"), codeC, "utf8");

      const indexer = new SymbolIndexer(tempDir);
      await indexer.index();

      const raw = readFileSync(getCoBunCachePath(tempDir, "symbols.json"), "utf8");
      const index = JSON.parse(raw);

      // Verify imports are captured
      expect(index.files["src/a.ts"].imports).toContain("./b.js");
      expect(index.files["src/b.ts"].imports).toContain("./c.js");
      expect(index.files["src/c.ts"].imports).toEqual([]);

      // Generate full repo map
      const fullMap = await indexer.getRepoMapText(10000);
      expect(fullMap).toContain("Detailed Landmarks");
      expect(fullMap).toContain("src/c.ts");
      expect(fullMap).toContain("src/b.ts");
      expect(fullMap).toContain("src/a.ts");

      // Generate token-constrained repo map (low budget)
      // Should show at least one detailed landmark, or fall back
      const smallMap = await indexer.getRepoMapText(30);
      expect(smallMap).toBeDefined();

      // Generate medium budget repo map to verify outlined landmarks degradation
      const mediumMap = await indexer.getRepoMapText(150);
      expect(mediumMap).toBeDefined();
      expect(mediumMap).toContain("Landmark");
    },
  );

  it("uses the same permitted manifests for freshness and repository ranking", async () => {
    const config = ConfigLoader.loadSync(tempDir);
    config.permissions.protectedPaths.push("package.json");
    config.providers = {};
    writeFileSync(join(tempDir, "index.ts"), "export const Entry = 1;");
    writeFileSync(join(tempDir, "package.json"), '{"name":"private-package"}');
    const service = new WorkspaceRetrievalService(tempDir);
    const first = await service.prepare(2048, { policy: indexPolicy(config) });
    const symbols = SymbolIndexSchema.parse(JSON.parse(first.symbolSnapshot!));
    expect(symbols.repoMap?.manifests).toEqual({});
    expect(first.repoMap).toContain("Entry");
  });

  it("pins package import rankings to a generation and republishes manifest-only changes", async () => {
    mkdirSync(join(tempDir, "library", "src"), { recursive: true });
    const manifest = join(tempDir, "library", "package.json");
    writeFileSync(manifest, '{"name":"@fixture/lib"}');
    writeFileSync(
      join(tempDir, "root.ts"),
      'import { Target } from "@fixture/lib";\nexport class Entry {}',
    );
    writeFileSync(join(tempDir, "library", "src", "index.ts"), "export class Target {}");
    writeFileSync(join(tempDir, "a.ts"), "export class FirstAlphabetically {}");
    const indexer = new SymbolIndexer(tempDir);
    const service = new WorkspaceRetrievalService(tempDir, { refreshIntervalMs: Infinity });
    const first = await service.prepare(2_048);
    const symbols = SymbolIndexSchema.parse(JSON.parse(first.symbolSnapshot!));
    expect(symbols.repoMap?.order[0]).toBe("library/src/index.ts");
    expect(await service.getPublishedRepoMap()).toBe(first.repoMap);

    // Legacy snapshots still build the same map before the next lexical refresh adds the ranking.
    const legacy = { ...symbols, repoMap: undefined };
    expect(await indexer.getRepoMapText(2_048, JSON.stringify(legacy))).toBe(first.repoMap);
    expect((await indexer.index()).status).toBe("unchanged");

    const originalTimestamp = symbols.repoMap!.manifests["library/package.json"].mtime;
    writeFileSync(manifest, '{"name":"@fixture/new"}');
    utimesSync(manifest, new Date(originalTimestamp), new Date(originalTimestamp));
    expect(await service.getPublishedRepoMap()).toBe(first.repoMap);
    service.invalidate();
    expect((await service.settle()).lastOutcome).toBe("published");
    const revised = await service.prepare(2_048);
    expect(revised.generation).toBeGreaterThan(first.generation);
    const updated = SymbolIndexSchema.parse(JSON.parse(revised.symbolSnapshot!));
    expect(updated.repoMap?.order[0]).toBe("a.ts");
    expect(revised.repoMap).not.toBe(first.repoMap);
    expect((await indexer.index()).status).toBe("unchanged");
  });

  it("uses one rendered map for the task prompt and concurrent retrievals", async () => {
    writeFileSync(join(tempDir, "entry.ts"), "export class SharedLandmark {}");
    await new SymbolIndexer(tempDir).index();
    const createSearch = vi.fn(() => new HybridSearch(tempDir));
    const service = new WorkspaceRetrievalService(tempDir, { createSearch });
    const render = vi.spyOn(
      SymbolIndexer.prototype as unknown as { renderRepoMap(): Promise<string> },
      "renderRepoMap",
    );
    try {
      const map = await service.getPublishedRepoMap();
      expect(map).toContain("SharedLandmark");
      expect(createSearch).not.toHaveBeenCalled();
      const [left, right] = await Promise.all([service.prepare(), service.prepare()]);
      expect(left.repoMap).toBe(map);
      expect(right.repoMap).toBe(map);
      expect(createSearch).toHaveBeenCalledOnce();
      expect(render).toHaveBeenCalledOnce();
    } finally {
      render.mockRestore();
    }
  });

  it("should respect gitignore rules by calling git ls-files if available", async () => {
    const { execSync } = await import("child_process");
    try {
      execSync("git init", { cwd: tempDir, stdio: "ignore" });
      execSync("git config user.name 'Test'", {
        cwd: tempDir,
        stdio: "ignore",
      });
      execSync("git config user.email 'test@test.com'", {
        cwd: tempDir,
        stdio: "ignore",
      });
    } catch {
      // Git is not available in test environment, skip test
      return;
    }

    const srcDir = join(tempDir, "src");
    mkdirSync(srcDir, { recursive: true });

    const trackedFile = join(srcDir, "tracked.ts");
    const ignoredFile = join(srcDir, "ignored.ts");

    writeFileSync(trackedFile, "export class Tracked {}", "utf8");
    writeFileSync(ignoredFile, "export class Ignored {}", "utf8");
    writeFileSync(join(srcDir, " 持久化.ts"), "export class QuotedByGit {}", "utf8");

    writeFileSync(join(tempDir, ".gitignore"), "src/ignored.ts\n", "utf8");

    const indexer = new SymbolIndexer(tempDir);
    await indexer.index();

    const indexPath = getCoBunCachePath(tempDir, "symbols.json");
    expect(existsSync(indexPath)).toBe(true);

    const raw = readFileSync(getCoBunCachePath(tempDir, "symbols.json"), "utf8");
    const index = JSON.parse(raw);

    expect(index.files["src/tracked.ts"]).toBeDefined();
    expect(index.files["src/ignored.ts"]).toBeUndefined();
    expect(index.files["src/ 持久化.ts"]).toBeDefined();
  }, 20_000);

  it("refreshes same-size edits when a tool restores the source timestamp", async () => {
    const file = join(tempDir, "sample.ts");
    const timestamp = new Date("2020-01-01T00:00:00Z");
    writeFileSync(file, "export class Before {}");
    utimesSync(file, timestamp, timestamp);
    const indexer = new SymbolIndexer(tempDir);
    await indexer.index();
    expect(await indexer.search("Before")).toHaveLength(1);

    writeFileSync(file, "export class Newest {}");
    utimesSync(file, timestamp, timestamp);
    await indexer.index();
    expect(await indexer.search("Before")).toHaveLength(0);
    expect(await indexer.search("Newest")).toHaveLength(1);
  });

  it("does not index files above the configured size boundary", async () => {
    writeFileSync(
      join(tempDir, "cobun.config.yaml"),
      "context:\n  maxFileSizeKb: 1\n",
      "utf8",
    );
    const srcDir = join(tempDir, "src");
    mkdirSync(srcDir, { recursive: true });
    writeFileSync(join(srcDir, "small.ts"), "export const small = 1;", "utf8");
    writeFileSync(
      join(srcDir, "large.ts"),
      `export const large = "${"x".repeat(2048)}";`,
      "utf8",
    );

    await new SymbolIndexer(tempDir).index();

    const parsed = SymbolIndexSchema.parse(
      JSON.parse(readFileSync(getCoBunCachePath(tempDir, "symbols.json"), "utf8")),
    );
    expect(parsed.files["src/small.ts"]).toBeDefined();
    expect(parsed.files["src/large.ts"]).toBeUndefined();
  });

  it("re-embeds unchanged files when an endpoint changes under the same provider ID and model", async () => {
    writeFileSync(join(tempDir, "sample.ts"), "export class LexicalAnchor {}");
    const config = vi.spyOn(ConfigLoader, "loadSync");
    const configure = (host: string) => config.mockReturnValue(ConfigSchema.parse({
      provider: { embedding: "local-fixture" },
      models: { embedding: "shared-model-name" },
      providers: {
        "local-fixture": {
          type: "openai-compatible",
          baseUrl: "http://" + host,
          apiKey: "fixture",
        },
      },
    }));
    const requests: string[] = [];
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = async (url, request) => {
        const host = new URL(String(url)).hostname;
        requests.push(host);
        const { input } = JSON.parse(String(request?.body));
        return Response.json({
          data: input.map((_: string, index: number) => ({
            index,
            embedding: host.endsWith("1") ? [1, 0] : [0, 1],
          })),
        });
      };
      const indexer = new SymbolIndexer(tempDir);
      configure("127.0.0.1:22001");
      expect((await indexer.index()).status).toBe("published");
      expect(requests).toEqual(["127.0.0.1"]);
      const service = new WorkspaceRetrievalService(tempDir, { refreshIntervalMs: Infinity });
      const originalSpace = resolveEmbeddingProfile(ConfigLoader.loadSync(tempDir))!.space;
      const original = await service.prepare(2048, { embeddingSpace: originalSpace });
      configure("127.0.0.2:22001");
      const newSpace = resolveEmbeddingProfile(ConfigLoader.loadSync(tempDir))!.space;
      expect(newSpace).not.toBe(originalSpace);
      const cached = await service.prepare(2048, { embeddingSpace: newSpace });
      expect(cached.generation).toBe(original.generation);
      const queryEmbedding = vi.fn(async () => [[0, 1]]);
      const lexical = await cached.search.search("LexicalAnchor", queryEmbedding, {
        embeddingSpace: newSpace,
      });
      expect(lexical[0]?.text).toContain("LexicalAnchor");
      expect(queryEmbedding).not.toHaveBeenCalled();

      expect((await service.settle()).lastOutcome).toBe("published");
      const lexicalGeneration = service.getIndexStatus().generation;
      await service.warm();
      await vi.waitFor(() => {
        expect(service.getIndexStatus().generation).toBeGreaterThan(lexicalGeneration);
      });
      expect(requests).toEqual(["127.0.0.1", "127.0.0.2"]);
      const updated = await service.prepare(2048, { embeddingSpace: newSpace });
      expect(updated.generation).toBeGreaterThan(cached.generation);
      const semantic = await updated.search.search("unrelated phrase", queryEmbedding, {
        embeddingSpace: newSpace,
      });
      expect(semantic[0]?.text).toContain("LexicalAnchor");
      expect(queryEmbedding).toHaveBeenCalledTimes(1);
      expect((await indexer.index()).status).toBe("unchanged");
      expect(requests).toHaveLength(2);
    } finally {
      globalThis.fetch = originalFetch;
      config.mockRestore();
    }
  });

  it("keeps lexical results through an embedding outage and retries unchanged files after cooldown", async () => {
    writeFileSync(join(tempDir, "a.ts"), "export class FirstAnchor {}");
    writeFileSync(join(tempDir, "b.ts"), "export class SecondAnchor {}");
    const config = vi.spyOn(ConfigLoader, "loadSync").mockReturnValue(ConfigSchema.parse({
      provider: { embedding: "local-fixture" },
      providers: {
        "local-fixture": {
          type: "openai-compatible",
          baseUrl: "http://127.0.0.1:22001",
          apiKey: "fixture",
          maxRetries: 0,
        },
      },
    }));
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    const originalFetch = globalThis.fetch;
    let healthy = false;
    let requests = 0;
    try {
      globalThis.fetch = async (_url, request) => {
        requests++;
        if (!healthy) return Response.json({ error: "fixture outage" }, { status: 503 });
        const { input } = JSON.parse(String(request?.body));
        return Response.json({
          data: input.map((_: string, index: number) => ({ index, embedding: [1, 0] })),
        });
      };
      const indexer = new SymbolIndexer(tempDir);
      expect((await indexer.index()).status).toBe("published");
      expect(requests).toBe(1);
      const symbols = () =>
        SymbolIndexSchema.parse(JSON.parse(readFileSync(indexer.indexPath, "utf8")));
      const before = symbols();
      expect(before.files["a.ts"].pendingEmbedding).toBe(true);
      expect(before.files["b.ts"].pendingEmbedding).toBe(true);
      const search = new HybridSearch(tempDir);
      const query = vi.fn(async () => [[1, 0]]);
      expect(
        (await search.search("SecondAnchor", query, { embeddingSpace: before.embeddingSpace }))[0]
          ?.text,
      )
        .toContain("SecondAnchor");
      expect(query).not.toHaveBeenCalled();

      expect((await indexer.index()).status).toBe("unchanged");
      expect(requests).toBe(1);
      healthy = true;
      now.mockReturnValue(before.embeddingRetryAt!);
      expect((await indexer.index()).status).toBe("published");
      expect(requests).toBe(2);
      expect(symbols().embeddingRetryAt).toBeUndefined();
      expect(symbols().files["b.ts"].pendingEmbedding).toBeUndefined();
    } finally {
      now.mockRestore();
      globalThis.fetch = originalFetch;
      config.mockRestore();
    }
  });

  it("rebuilds search caches when a persisted cache is malformed", async () => {
    const srcDir = join(tempDir, "src");
    mkdirSync(srcDir, { recursive: true });
    writeFileSync(
      join(srcDir, "recover.ts"),
      "export class RecoveryTarget {}",
      "utf8",
    );
    await new SymbolIndexer(tempDir).index();
    writeFileSync(getCoBunCachePath(tempDir, "bm25_store.json"), "{bad", "utf8");

    await new SymbolIndexer(tempDir).index();

    const results = await new HybridSearch(tempDir).search(
      "RecoveryTarget",
      async () => {
        throw new Error("lexical-only test");
      },
    );
    expect(
      results.some((result) => result.metadata.filePath === "src/recover.ts"),
    ).toBe(true);
  });

  it("verifies an unchanged workspace from disk without staging or reading cache payloads", async () => {
    writeFileSync(join(tempDir, "stable.ts"), "export class StableNeedle {}");
    const first = await new SymbolIndexer(tempDir).index({ lexicalOnly: true });
    expect(first.status).toBe("published");
    const copy = vi.spyOn(fs, "copyFile");
    const open = vi.spyOn(fs, "open");
    const mkdir = vi.spyOn(fs, "mkdir");
    try {
      const checked = await new SymbolIndexer(tempDir).index({ lexicalOnly: true });
      expect(checked).toMatchObject({ status: "unchanged", generationId: first.generationId });
      expect(copy).not.toHaveBeenCalled();
      expect(
        open.mock.calls.some(([path]) =>
          /(?:symbols|vector_store|bm25_store)\.json$/.test(String(path))
        ),
      )
        .toBe(false);
      expect(mkdir.mock.calls.some(([path]) => /index-generations/.test(String(path)))).toBe(false);
    } finally {
      mkdir.mockRestore();
      open.mockRestore();
      copy.mockRestore();
    }
  });

  it("rebuilds a valid-shaped altered payload even when its size and mtime are restored", async () => {
    writeFileSync(join(tempDir, "stable.ts"), "export class StableNeedle {}");
    const first = await new SymbolIndexer(tempDir).index({ lexicalOnly: true });
    const vectorPath = getCoBunCachePath(tempDir, "vector_store.json");
    const original = readFileSync(vectorPath, "utf8");
    const stamp = statSync(vectorPath);
    const forged = original.replace("StableNeedle", "ForgedNeedle");
    expect(forged).not.toBe(original);
    expect(Buffer.byteLength(forged)).toBe(stamp.size);
    writeFileSync(vectorPath, forged);
    utimesSync(vectorPath, stamp.atime, stamp.mtime);

    const recovered = await new SymbolIndexer(tempDir).index({ lexicalOnly: true });
    expect(recovered.status).toBe("published");
    expect(recovered.generationId).not.toBe(first.generationId);
    const repaired = readFileSync(getCoBunCachePath(tempDir, "vector_store.json"), "utf8");
    expect(repaired).toContain("StableNeedle");
    expect(repaired).not.toContain("ForgedNeedle");
  });
});

import { indexPolicy } from "../indexing/IndexPolicy.js";
import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import { ConfigSchema } from "@cobun-oven/config";
import { estimateTokenCount } from "@cobun-oven/shared";
import { mkdtempSync, promises as fs, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CodebaseContextRetriever,
  cleanCodebaseQuery,
  selectCodebaseRetrievalMode,
} from "./CodebaseContextRetriever.js";
import { WorkspaceRetrievalService } from "./WorkspaceRetrievalService.js";

describe("CodebaseContextRetriever policy", () => {
  it("automatically retrieves for coding intent in English and Chinese", () => {
    expect(
      selectCodebaseRetrievalMode("Fix the session resume race", true),
    ).toBe("automatic");
    expect(
      selectCodebaseRetrievalMode("检查一下 solver.py 为什么报错", true),
    ).toBe("automatic");
  });

  it("keeps ordinary chat out of repository retrieval", () => {
    expect(selectCodebaseRetrievalMode("核对computePrice()", true)).toBe("automatic");
    expect(selectCodebaseRetrievalMode("核对computePrice()", false)).toBe("off");
    expect(selectCodebaseRetrievalMode("你好，今天怎么样？", true)).toBe("off");
    expect(selectCodebaseRetrievalMode("Fix the parser", false)).toBe("off");
  });

  it("supports explicit force and per-turn disable markers", () => {
    expect(selectCodebaseRetrievalMode("@codebase explain flow", false)).toBe(
      "explicit",
    );
    expect(
      selectCodebaseRetrievalMode("@codebase @no-codebase explain flow", true),
    ).toBe("off");
    expect(cleanCodebaseQuery("@codebase inspect @no-codebase parser")).toBe(
      "inspect parser",
    );
  });

  it("hard-bounds automatic search, references, and landmark context", async () => {
    let requestedRepoMapTokens = 0;
    let checkoutCurrent = true;
    const retrieval = {
      prepare: async (maxRepoMapTokens: number) => {
        requestedRepoMapTokens = maxRepoMapTokens;
        return {
          isCurrentCheckout: () => checkoutCurrent,
          isCurrentEvidence: () => checkoutCurrent,
          generation: 1,
          refreshing: false,
          indexStatus: {
            state: "ready" as const,
            lastOutcome: "ready" as const,
            generation: 1,
            consecutiveFailures: 0,
            pendingChanges: false,
            hasSnapshot: true,
            refreshing: false,
          },
          repoMap: "landmark ".repeat(100_000),
          search: {
            load: async () => undefined,
            search: async () => [
              {
                id: "large-match",
                text: "relevant implementation detail ".repeat(100_000),
                metadata: {
                  filePath: "src/large.ts",
                  startLine: 1,
                  endLine: 2,
                },
                hybridScore: 1,
              },
              {
                id: "small-match",
                text: "second implementation detail",
                metadata: { filePath: "src/other.ts", startLine: 1, endLine: 1 },
                hybridScore: 0.8,
              },
            ],
          },
        };
      },
    } as unknown as Pick<WorkspaceRetrievalService, "prepare">;
    const retriever = new CodebaseContextRetriever(
      process.cwd(),
      retrieval as WorkspaceRetrievalService,
    );

    const context = await retriever.retrieve(
      "fix the parser regression",
      ConfigSchema.parse({}),
      "automatic",
    );

    expect(requestedRepoMapTokens).toBe(512);
    expect(estimateTokenCount(context)).toBeLessThanOrEqual(6_144);
    expect(context).toContain("Search Match #1");
    expect(context).toContain("second implementation detail");
    expect(context).toContain("Codebase Landmark Repo Map");
    checkoutCurrent = false;
    const stale = await retriever.retrieve(
      "fix the parser regression",
      ConfigSchema.parse({}),
      "automatic",
    );
    expect(stale).toBe("(Codebase checkout changed during retrieval.)");
  });

  it("uses pinned references across chunk boundaries without reopening worktree source files", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-pinned-reference-query-"));
    const caller = join(cwd, "caller.ts");
    const open = fs.open;
    try {
      writeFileSync(join(cwd, "cobun.config.yaml"), "name: references-test\n");
      writeFileSync(join(cwd, "definition.ts"), "export function PinnedSymbol() {}\n");
      writeFileSync(
        caller,
        [
          "export function caller() {",
          "  return PinnedSymbol();",
          "}",
          "export const following = 42;",
        ].join("\n"),
      );
      const service = new WorkspaceRetrievalService(cwd, { refreshIntervalMs: Infinity });
      const retriever = new CodebaseContextRetriever(cwd, service);
      const config = ConfigSchema.parse({});
      await service.prepare(2048, { embeddingSpace: null, policy: indexPolicy(config) });
      writeFileSync(caller, "export function rewritten() { return 1; }\n");

      const sourceOpens: string[] = [];
      fs.open = async (...args) => {
        if (typeof args[0] === "string" && args[0].endsWith(".ts")) sourceOpens.push(args[0]);
        return open(...args);
      };
      const context = await retriever.retrieve("@codebase PinnedSymbol", config, "explicit");
      const reference = context.split("### Symbol Call References")[1]?.split("=== Codebase")[0];
      expect(reference).toContain("> 2:   return PinnedSymbol();");
      expect(reference).toContain("4: export const following = 42;");
      expect(reference).not.toContain("definition.ts");
      expect(sourceOpens).toEqual([]);

      fs.open = open;
      service.invalidate();
      await service.settle();
      const updated = await retriever.retrieve("@codebase PinnedSymbol", config, "explicit");
      expect(updated).not.toContain("### Symbol Call References");
    } finally {
      fs.open = open;
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});

it("surfaces a transitive test for a named file and drops obsolete paths after re-indexing", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-test-impact-"));
  try {
    writeFileSync(join(cwd, "cost.ts"), "export function computeCost(){return 1;}");
    writeFileSync(
      join(cwd, "cart.ts"),
      "import { computeCost } from './cost.js'; export const total=computeCost();",
    );
    writeFileSync(
      join(cwd, "checkout.spec.ts"),
      "import { total } from './cart.js'; console.log(total);",
    );
    const service = new WorkspaceRetrievalService(cwd);
    const retriever = new CodebaseContextRetriever(cwd, service);
    const config = ConfigSchema.parse({});
    const read = () => retriever.retrieve("修改cost.ts后要跑哪些测试", config, "automatic");
    const a = await read();
    expect(a).toContain('"cost.ts" <- "cart.ts" <- "checkout.spec.ts"');
    writeFileSync(join(cwd, "cart.ts"), "export const total=1;");
    service.invalidate();
    await service.settle();
    expect(await read()).not.toContain('"cost.ts" <- "cart.ts"');
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

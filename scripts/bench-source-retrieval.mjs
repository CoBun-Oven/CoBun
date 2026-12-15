import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { WorkspaceRetrievalService } from "../packages/context-engine/dist/index.js";

// Use only tracked production sources in a disposable tree. No user settings or remote embeddings.
const cwd = mkdtempSync(join(tmpdir(), "cobun-source-retrieval-"));
const cases = [
  ["commit a pending assistant reply", "agent/AgentReplyDraft.ts"],
  ["resolveSessionModelPrice", "agent/ModelPricing.ts"],
  ["中文 桌面端软件更新", "workspace-ui/WebUiSettings.ts"],
  ["CoBunWindows/1", "webui/WebUiShell.ts"],
  ["permission to choose project folder zenity", "runtime/ProjectFolderPicker.ts"],
  ["load and save BM25 postings", "search/BM25.ts"],
  ["activePlan outstandingWork", "agent/TaskProgress.ts"],
  ["tool call ID completion marker", "transport/CompletedModelStream.ts"],
  ["usage receipt validation", "transport/ProviderUsageReceipt.ts"],
  ["macOS SHA-256 安装包", "workspace-ui/WebUiSettings.ts"],
  ["abortSignal semantic query timeout", "search/HybridSearch.ts"],
  ["projectMemoryText", "memory/MemoryProjection.ts"],
];
try {
  const sources = execFileSync("git", ["ls-files", "-z", "packages/*/src/*.ts"], {
    encoding: "utf8",
  }).split("\0").filter(file => file && !file.endsWith(".test.ts"));
  for (const file of sources) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    copyFileSync(file, join(cwd, file));
  }
  const start = performance.now();
  const service = new WorkspaceRetrievalService(cwd);
  const { search } = await service.prepare();
  const coldMs = Math.round(performance.now() - start);
  const results = [];
  for (const [query, suffix] of cases) {
    const hits = await search.search(query, async () => [], { limit: 5 });
    const files = hits.map(hit => hit.metadata.filePath.replaceAll("\\", "/"));
    results.push({
      query,
      rank: files.findIndex(path => path.endsWith(suffix)) + 1,
      first: files[0],
    });
  }
  console.log(
    JSON.stringify(
      {
        sources: sources.length,
        coldMs,
        recall: results.filter(item => item.rank > 0).length,
        results,
      },
      null,
      2,
    ),
  );
} finally {
  rmSync(cwd, { recursive: true, force: true });
}

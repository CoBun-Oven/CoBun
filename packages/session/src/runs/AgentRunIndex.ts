import { lstatSync } from "node:fs";
import { stableFileIdentity } from "@cobun-oven/shared";
import type { AgentRun } from "./AgentRunStore.js";

type RunHeader = Pick<AgentRun, "id" | "status" | "updatedAt"> & {
  sessionId?: string;
  turnId?: string;
  staged: boolean;
};

export interface RunSelection {
  sessionId: string;
  turnId?: string;
  resumeRunId?: string;
}

function header(run: AgentRun): RunHeader {
  return {
    id: run.id,
    updatedAt: run.updatedAt,
    status: run.status,
    sessionId: run.source?.sessionId,
    turnId: run.source?.turnId,
    staged: !!run.handoff,
  };
}

function rank(run: RunHeader, selection: RunSelection) {
  if (!run.sessionId) return run.staged || run.status !== "completed" ? 1 : 0;
  if (run.sessionId !== selection.sessionId) return 0;
  if (run.id === selection.resumeRunId || run.turnId === selection.turnId) return 3;
  return 2;
}

function version(file: string) {
  const stat = lstatSync(file, { bigint: true });
  if (!stat.isFile()) throw Error("Expected a regular agent run file.");
  return stableFileIdentity(stat);
}

/** Cache only selection fields. Never reuse cached contents for display, recovery or writes. */
export class AgentRunIndex {
  private readonly entries = new Map<string, { version: string; header: RunHeader }>();

  public *scan(files: Iterable<string>, read: (file: string) => AgentRun): Generator<RunHeader> {
    const stale = new Set(this.entries.keys());
    for (const file of files) {
      stale.delete(file);
      try {
        const before = version(file);
        const cached = this.entries.get(file);
        if (cached && cached.version === before) {
          yield cached.header;
          continue;
        }
        const item = header(read(file));
        this.entries.delete(file);
        if (before && this.entries.size < 4096 && before === version(file)) {
          this.entries.set(file, { version: before, header: item });
        }
        yield item;
      } catch {
        this.entries.delete(file);
      }
    }
    for (const file of stale) this.entries.delete(file);
  }

  /** Keep the active run visible even when newer project-only records outnumber the limit. */
  public recent(
    headers: Iterable<RunHeader>,
    selection: RunSelection,
    limit: number,
    read: (id: string) => AgentRun | undefined,
  ): AgentRun[] {
    const recent: Array<{ item: RunHeader; priority: number }> = [];
    for (const item of headers) {
      const priority = rank(item, selection);
      if (!priority) continue;
      const index = recent.findIndex(entry =>
        entry.priority < priority
        || (entry.priority === priority && entry.item.updatedAt < item.updatedAt)
      );
      if (index < 0 && recent.length === limit) continue;
      recent.splice(index < 0 ? recent.length : index, 0, { item, priority });
      if (recent.length > limit) recent.pop();
    }
    return recent.flatMap(({ item }) => {
      try {
        const run = read(item.id);
        return run && rank(header(run), selection) ? [run] : [];
      } catch {
        // Files can disappear or change between selection and inspection.
        return [];
      }
    });
  }
}

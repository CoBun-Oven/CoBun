import { isParallelTool, type CoBunTool } from "@cobun-oven/tools";

/** The batch planner and direct callers share one upper bound per runtime. */
export const MAX_PARALLEL_TOOL_CALLS = 4;

type Admission = { ok: false; reason: string } | { ok: true; release: () => void };

/** Reserve the execution slot until the tool and its settlement callbacks have both finished. */
export class ToolScheduler {
  private readonly active = new Map<symbol, { name: string; parallel: boolean }>();
  private readonly waiters = new Set<() => void>();

  public acquire(tool: CoBunTool): Admission {
    const parallel = isParallelTool(tool);
    for (const current of this.active.values()) {
      if (!parallel || !current.parallel)
        return {
          ok: false,
          reason:
            `Tool "${current.name}" is still executing or stopping. CoBun cannot start a conflicting tool until that execution settles.`,
        };
    }
    if (this.active.size >= MAX_PARALLEL_TOOL_CALLS)
      return { ok: false, reason: "All parallel tool slots are occupied." };
    const token = Symbol(tool.name);
    this.active.set(token, { name: tool.name, parallel });
    return {
      ok: true,
      release: () => {
        if (!this.active.delete(token) || this.busy) return;
        for (const notify of this.waiters) notify();
        this.waiters.clear();
      },
    };
  }

  public get busy(): boolean {
    return this.active.size > 0;
  }

  public whenIdle(): Promise<void> {
    if (!this.busy) return Promise.resolve();
    return new Promise(resolve => this.waiters.add(resolve));
  }
}

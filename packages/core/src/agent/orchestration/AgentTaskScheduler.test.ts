import { describe, expect, it, mockTools as vi } from "../../../../../scripts/testing/support.mjs";
import { AgentTaskScheduler } from "./AgentTaskScheduler.js";

describe("AgentTaskScheduler", () => {
  it("runs independent read tasks concurrently and waits for dependencies", async () => {
    let active = 0;
    let maxActive = 0;
    const review = async (name: string) => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 15));
      active--;
      return name;
    };
    const final = vi.fn(async () => "done");
    const results = await new AgentTaskScheduler({ maxConcurrency: 2 }).run([
      { id: "correctness", run: () => review("correctness") },
      { id: "security", run: () => review("security") },
      {
        id: "summary",
        dependsOn: ["correctness", "security"],
        run: final,
      },
    ]);

    expect(maxActive).toBe(2);
    expect(final).toHaveBeenCalledOnce();
    expect(results.map((result) => result.status)).toEqual([
      "completed",
      "completed",
      "completed",
    ]);
  });

  it("serializes overlapping writers while allowing disjoint ownership", async () => {
    let activeWriters = 0;
    let maxActiveWriters = 0;
    let sourceWriters = 0;
    let overlappingWriters = 0;
    const runWriter = async (source: boolean) => {
      activeWriters++;
      maxActiveWriters = Math.max(maxActiveWriters, activeWriters);
      if (source) {
        sourceWriters++;
        overlappingWriters = Math.max(overlappingWriters, sourceWriters);
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
      if (source) sourceWriters--;
      activeWriters--;
      return true;
    };
    const results = await new AgentTaskScheduler({ maxConcurrency: 3 }).run([
      {
        id: "writer-a",
        access: { mode: "write", scopes: ["src"] },
        run: () => runWriter(true),
      },
      {
        id: "writer-b",
        access: { mode: "write", scopes: ["src/core"] },
        run: () => runWriter(true),
      },
      {
        id: "writer-docs",
        access: { mode: "write", scopes: ["docs"] },
        run: () => runWriter(false),
      },
    ]);

    expect(overlappingWriters).toBe(1);
    expect(maxActiveWriters).toBe(2);
    expect(results.every((result) => result.status === "completed")).toBe(true);
  });

  it("rejects unsafe ownership before launching any task", async () => {
    const run = vi.fn(async () => true);
    await expect(
      new AgentTaskScheduler().run([
        {
          id: "unsafe",
          access: { mode: "write", scopes: ["../outside"] },
          run,
        },
      ]),
    ).rejects.toThrow("workspace-relative");
    expect(run).not.toHaveBeenCalled();
  });

  it("treats nested and Windows-style ownership scopes as overlapping", async () => {
    let active = 0;
    let maxActive = 0;
    const write = async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active--;
      return true;
    };
    const results = await new AgentTaskScheduler({ maxConcurrency: 2 }).run([
      {
        id: "src",
        access: { mode: "write", scopes: ["src"] },
        run: write,
      },
      {
        id: "nested",
        access: { mode: "write", scopes: [".\\src\\core"] },
        run: write,
      },
    ]);

    expect(maxActive).toBe(1);
    expect(results.every((result) => result.status === "completed")).toBe(true);
  });

  it("blocks dependents after failure and rejects dependency cycles", async () => {
    const dependent = vi.fn(async () => true);
    const results = await new AgentTaskScheduler().run([
      {
        id: "failed",
        run: async () => {
          throw new Error("failed");
        },
      },
      { id: "dependent", dependsOn: ["failed"], run: dependent },
    ]);
    expect(results.map((result) => result.status)).toEqual([
      "failed",
      "blocked",
    ]);
    expect(dependent).not.toHaveBeenCalled();

    const cycle = await new AgentTaskScheduler().run([
      { id: "a", dependsOn: ["b"], run: async () => true },
      { id: "b", dependsOn: ["a"], run: async () => true },
    ]);
    expect(cycle.every((result) => result.status === "blocked")).toBe(true);
  });

  it("propagates cancellation to active and pending tasks", async () => {
    const scheduler = new AgentTaskScheduler({ maxConcurrency: 1 });
    const run = scheduler.run([
      {
        id: "active",
        run: (signal) =>
          new Promise((_resolve, reject) =>
            signal.addEventListener("abort", () => reject(signal.reason), {
              once: true,
            })
          ),
      },
      { id: "pending", run: async () => true },
    ]);
    await new Promise((resolve) => setTimeout(resolve, 5));
    scheduler.abort("cancelled by user");
    const results = await run;

    expect(results.map((result) => result.status)).toEqual([
      "aborted",
      "aborted",
    ]);
  });

  it("returns after the cancellation grace period when a task ignores abort", async () => {
    vi.useFakeTimers();
    try {
      const scheduler = new AgentTaskScheduler({
        maxConcurrency: 1,
        abortGraceMs: 100,
      });
      const pending = vi.fn(async () => true);
      const run = scheduler.run([
        {
          id: "non-cooperative",
          run: () => new Promise<never>(() => undefined),
        },
        { id: "pending", run: pending },
      ]);

      await vi.advanceTimersByTimeAsync(0);
      scheduler.abort("cancelled by user");
      await vi.advanceTimersByTimeAsync(100);

      await expect(run).resolves.toMatchObject([
        { id: "non-cooperative", status: "aborted" },
        { id: "pending", status: "aborted" },
      ]);
      expect(pending).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels the graph after a timeout and cannot be reused", async () => {
    vi.useFakeTimers();
    try {
      const scheduler = new AgentTaskScheduler({
        maxConcurrency: 1,
        abortGraceMs: 100,
      });
      const pending = vi.fn(async () => true);
      const run = scheduler.run([
        {
          id: "timeout",
          timeoutMs: 1_000,
          run: (signal) =>
            new Promise((_resolve, reject) =>
              signal.addEventListener("abort", () => reject(signal.reason), {
                once: true,
              })
            ),
        },
        { id: "pending", run: pending },
      ]);

      await vi.advanceTimersByTimeAsync(1_000);
      const results = await run;
      expect(results.map((result) => result.status)).toEqual([
        "failed",
        "aborted",
      ]);
      expect(pending).not.toHaveBeenCalled();
      await expect(scheduler.run([])).rejects.toThrow("can only run once");
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

it("rejects a cycle before even an independent writer can start", async () => {
  const run = vi.fn(async () => 1);
  const results = await new AgentTaskScheduler().run([
    { id: "writer", run },
    { id: "a", dependsOn: ["b"], run },
    { id: "b", dependsOn: ["a"], run },
  ]);
  expect(results.map(t => t.status)).toEqual(["blocked", "blocked", "blocked"]);
  expect(run).not.toHaveBeenCalled();
});
it("does not enter a scheduled callback cancelled in the launch turn", async () => {
  const scheduler = new AgentTaskScheduler();
  const run = vi.fn(async () => 1);
  const result = scheduler.run([{ id: "one", run }]);
  scheduler.abort();
  expect((await result)[0].status).toBe("aborted");
  expect(run).not.toHaveBeenCalled();
});
it("pins runner, identifiers, dependencies and order at submission", async () => {
  const tasks = [
    { id: "first", run: async () => 1 },
    { id: "other", dependsOn: ["first"], run: async () => 2 },
  ];
  const result = new AgentTaskScheduler().run(tasks);
  tasks[1].dependsOn?.push("cycle");
  tasks[0].id = "replaced";
  tasks[1].run = async () => 3;
  tasks.reverse();
  expect(await result).toEqual([
    { id: "first", status: "completed", value: 1 },
    { id: "other", status: "completed", value: 2 },
  ]);
});
it("keeps workspace ownership visible after the cancellation grace period", async () => {
  let release!: () => void;
  const task = new Promise<void>(resolve => {
    release = resolve;
  });
  const scheduler = new AgentTaskScheduler({ abortGraceMs: 100 });
  const result = scheduler.run([{ id: "writer", run: () => task }]);
  await Promise.resolve();
  scheduler.abort();
  await result;
  expect(scheduler.draining).toBe(true);
  release();
  await scheduler.drain();
  expect(scheduler.draining).toBe(false);
});

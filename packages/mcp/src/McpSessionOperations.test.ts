import { deepEqual, rejects } from "node:assert/strict";
import { it } from "node:test";
import { setImmediate } from "node:timers/promises";
import { McpSessionOperations } from "./McpSessionOperations.js";

class TaskSession extends McpSessionOperations {
  readonly serverName = "fixture";
  readonly lifetime = new AbortController();
  readonly calls: string[] = [];
  protected get sessionSignal() {
    return this.lifetime.signal;
  }
  constructor(private readonly id = "one") {
    super();
    this.serverCapabilities.tasks = true;
  }
  protected async sendOperation(method: string): Promise<unknown> {
    this.calls.push(method);
    const now = new Date().toISOString();
    return {
      taskId: this.id,
      status: "working",
      createdAt: now,
      lastUpdatedAt: now,
      pollInterval: 60000,
    };
  }
}
it("rejects a status belonging to a different task before reading its result", async () => {
  const session = new TaskSession("other");
  await rejects(session.waitForTask("one"), /different task/);
  deepEqual(session.calls, ["tasks/get"]);
});
it("interrupts polling on session shutdown", async () => {
  const session = new TaskSession();
  const waiting = rejects(session.waitForTask("one"), { name: "AbortError" });
  await setImmediate();
  session.lifetime.abort();
  await waiting;
  deepEqual(session.calls, ["tasks/get"]);
});
it("limits a server-provided polling delay to the remaining task budget", async () => {
  const session = new TaskSession();
  await rejects(session.waitForTask("one", { maxWaitMs: 20 }), /within 20ms/);
  deepEqual(session.calls, ["tasks/get"]);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, mkdirSync, rmSync, renameSync } from "node:fs";
import { DaemonClient, DaemonServer, DaemonStore, DaemonTokenStore } from "@cobun-oven/daemon";
import { InspectionSchedules } from "./InspectionSchedules.js";

test("an offline inspection catches up once, survives restarts, and pauses on failure", async t => {
  const root = mkdtempSync(join(tmpdir(), "inspect-test-"));
  const cwd = join(root, "workspace");
  mkdirSync(cwd);
  const registry = join(root, "daemon");
  const store = new InspectionSchedules(registry);
  const input = {
    cwd,
    next: 1000,
    minutes: 5,
    remaining: 3,
    provider: "deepseek",
    model: "deepseek-flash",
    budget: 0.12,
    prompt: "inspect",
  };
  const id = store.add(input);
  const tokenStore = new DaemonTokenStore(join(root, "token"));
  const budgets: number[] = [];
  const server = new DaemonServer({
    allowedRoots: [cwd],
    tokenStore,
    store: new DaemonStore(join(root, "state")),
    runner: {
      async run(task) {
        budgets.push(task.options.inspectionBudgetUsd!);
        assert.equal(task.options.fullAccess, false);
        return { state: budgets.length === 1 ? "completed" : "failed" };
      },
    },
  });
  t.after(async () => {
    await server.stop();
    rmSync(root, { recursive: true, force: true });
  });
  const address = await server.start();
  const client = new DaemonClient({
    baseUrl: "http://127.0.0.1:" + address.port,
    token: tokenStore.loadExisting(),
  });
  const notices: string[] = [];
  const tick = (now: number) =>
    new InspectionSchedules(registry).tick(client, now, (_id, status) => notices.push(status));
  await tick(999);
  assert.equal(budgets.length, 0);
  await tick(901001);
  assert.equal(store.list()[0].next, 1201000);
  assert.equal(store.list()[0].remaining, 2);
  assert.equal("prompt" in store.list()[0], false);
  const active = store.list()[0].active;
  assert.ok(active);
  await store.tick(
    {
      getTask: async () => {
        throw Error("offline");
      },
      lookupSubmission: client.lookupSubmission.bind(client),
      submitTask: client.submitTask.bind(client),
    },
    901002,
    () => assert.fail("transient disconnect"),
  );
  assert.equal(store.list()[0].active, active);
  for (let i = 0; i < 20 && store.list()[0].active; i++) await tick(901002);
  store.control(id, "pause");
  await tick(1201001);
  assert.deepEqual(budgets, [0.12]);
  store.control(id, "resume");
  await tick(1201002);
  for (let i = 0; i < 20 && store.list()[0].active; i++) await tick(1201003);
  await tick(1801000);
  assert.deepEqual(budgets, [0.12, 0.12]);
  assert.deepEqual(notices, ["failed"]);
  assert.ok(store.list()[0].paused);
  assert.deepEqual(store.list()[0].history?.map(run => run.state), ["failed", "completed"]);
  store.control(id, "remove");
  store.add(input);
  renameSync(cwd, cwd + "-old");
  mkdirSync(cwd);
  await tick(1000);
  assert.equal(store.list()[0].state, "workspace-changed");
  assert.equal(budgets.length, 2);
});

test("a restart between admission and receipt only performs a lookup", async t => {
  const root = mkdtempSync(join(tmpdir(), "inspect-lost-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const schedules = new InspectionSchedules(join(root, "daemon"));
  schedules.add({
    cwd: root,
    next: 1,
    minutes: undefined,
    remaining: 1,
    budget: 1,
    model: "test",
    provider: "test",
    prompt: "inspect",
  });
  let submits = 0, lookups = 0;
  const client = {
    submitTask: async () => {
      submits++;
      return new Promise<never>(() => {});
    },
    lookupSubmission: async () => {
      lookups++;
      throw Error("unknown");
    },
    getTask: async () => {
      throw Error("unexpected");
    },
  };
  void schedules.tick(client, 10, () => {});
  await schedules.tick(client, 11, () => {});
  await schedules.tick(client, 12, () => {});
  assert.deepEqual([submits, lookups], [1, 1]);
  assert.equal(schedules.list()[0].state, "unconfirmed");
});

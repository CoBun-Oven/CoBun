import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { WorktreeManager } from "@cobun-oven/sandbox";
import { CandidateRef } from "../comparison/ModelComparison.js";
import {
  chmodSync,
  existsSync,
  readdirSync,
  readFileSync,
  mkdtempSync,
  mkdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DEFAULT_CONFIG } from "@cobun-oven/config";
import { WebUiComparison } from "./WebUiComparison.js";
import type { WebUiOptions } from "./WebUiContracts.js";

test("a comparison is priced, scoped to one Task, replay-safe, and canceled on shutdown", async t => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "cb-desktop-compare-")));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd });
  git("init", "-q");
  git("config", "core.autocrlf", "false");
  git("config", "user.email", "fixture@example.org");
  git("config", "user.name", "Test");
  const active = new WebUiComparison();
  const starts: string[] = [];
  const options: WebUiOptions = {
    cwd,
    workspaceMode: "task",
    config: DEFAULT_CONFIG,
    loop: { getSessionId: () => "one" },
    comparisonWorker: async (_root, _provider, model, _prompt, _ref, per, _edit, signal) => {
      starts.push(model + " " + per);
      await new Promise<void>(resolve =>
        signal.addEventListener("abort", () => resolve(), { once: true })
      );
      return { status: "aborted", text: "" };
    },
  };
  const read = { action: "read", sessionId: "one" };
  const call = (body: object, overrides: Partial<WebUiOptions> = {}, scope = "project") =>
    active.handle({ ...options, ...overrides }, body, scope, false);
  assert.equal(call(read).git, false);
  git("commit", "--allow-empty", "-qm", "baseline");
  const nested = join(cwd, "nested");
  mkdirSync(nested);
  writeFileSync(join(nested, "file.txt"), "local edit");
  assert.equal(call(read, { cwd: nested }).git, false);
  const { choices, revision, provider } = call(read);
  const request = {
    action: "start",
    sessionId: "one",
    prompt: "review",
    id: randomUUID(),
    revision,
    provider,
    models: choices.slice(0, 2).map(c => c.id),
    edits: false,
    budget: 0.4,
  };
  for (const field of [
    { sessionId: "two" },
    { provider: "other" },
    { models: ["a", "b"] },
    { models: [request.models[0], request.models[0]] },
    { edits: true },
    { budget: 0 },
    { cwd: nested },
    { revision: "0".repeat(64) },
  ])
    assert.throws(() => call({ ...request, ...field }));
  assert.throws(() => call(request, { workspaceMode: "chat" }));
  assert.equal(starts.length, 0);
  assert.equal(call(request).run?.running, true);
  assert.equal(call(request).run?.id, request.id);
  assert.equal(call(read, {}, "different").run, undefined);
  assert.equal(call({ ...read, observed: { id: request.id, count: 0 } }).unchanged, true);
  assert.throws(() => call({ action: "stop", sessionId: "one", id: randomUUID() }));
  assert.deepEqual(starts, request.models.map(model => model + " 0.2"));
  await active.stop();
  assert.equal(active.active, false);
  assert.equal(call(read).run?.results[0]?.status, "aborted");
  assert.throws(() => call({ ...request, id: randomUUID() }));
  writeFileSync(join(nested, "file.txt"), "new local edit");
  call({
    action: "retry",
    parent: request.id,
    sessionId: "one",
    revision: call(read).revision,
    id: randomUUID(),
    index: 0,
  });
  await active.stop();
  assert.equal(call(read).run?.stale, true);
  assert.equal(call(read).run?.results[0]?.status, "aborted");
  assert.equal(starts.length, 2);
  assert.doesNotMatch(git("branch").toString(), /cobun-wt-/);
});

test("failed candidates retry independently and changes apply and undo only against matching files", async t => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "cb-proposal-")));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });
  git("init", "-q");
  git("config", "core.autocrlf", "false");
  git("config", "user.email", "fixture@example.org");
  git("config", "user.name", "Test");
  writeFileSync(join(cwd, ".gitignore"), ".cobun/\n");
  const file = join(cwd, "note.txt");
  writeFileSync(file, "base\n");
  git("add", ".");
  git("commit", "-qm", "fixture");
  writeFileSync(file, "local\n");
  const manager = new WorktreeManager(cwd);
  const calls: string[] = [];
  const options: WebUiOptions = {
    cwd,
    workspaceMode: "task",
    config: {
      ...DEFAULT_CONFIG,
      permissions: { ...DEFAULT_CONFIG.permissions, mode: "auto", requireApprovalForWrite: false },
    },
    loop: { getSessionId: () => "task" },
    comparisonWorker: async (_root, _provider, model, _prompt, ref) => {
      calls.push(model);
      if (calls.length === 2) throw Error("Once");
      const path = manager.reopenWorkspace(CandidateRef.parse(ref));
      writeFileSync(join(path, "note.txt"), model + "\n");
      writeFileSync(join(path, "added.md"), "addition\n");
      return { status: "completed", text: "finished" };
    },
  };
  const host = new WebUiComparison();
  const read = { action: "read", sessionId: "task" };
  const call = (fields: object = {}, instance = host) =>
    instance.handle(options, { ...read, ...fields }, "scope", false);
  async function settled() {
    for (let i = 0; i < 100 && host.active; i++) await new Promise(r => setTimeout(r, 10));
    assert.equal(host.active, false);
    return call();
  }
  const { revision, provider, choices } = call();
  const start = {
    action: "start",
    id: randomUUID(),
    provider,
    revision,
    budget: 1,
    edits: true,
    prompt: "edit",
    models: choices.slice(0, 2).map(c => c.id),
  };
  call(start);
  const before = await settled();
  const retry = {
    action: "retry",
    index: 1,
    id: randomUUID(),
    revision: before.revision,
    parent: start.id,
  };
  assert.throws(() => call({ ...retry, index: 0 }));
  call(retry);
  call(retry);
  const { run } = await settled();
  assert.deepEqual(calls, [...start.models, start.models[1]]);
  assert.equal(run!.results[0]?.text, "finished");
  assert.equal(run!.results[1]?.status, "completed");
  assert.deepEqual(run!.applicable, [0, 1]);
  const apply = { action: "apply", index: 0, id: run!.id, changeRevision: run!.changeRevision };
  const reboot = new WebUiComparison();
  const saved = call({}, reboot).run;
  assert.equal(saved?.restored, true);
  assert.deepEqual(saved?.results, JSON.parse(JSON.stringify(run!.results)));
  const dir = join(cwd, ".cobun", "comparisons");
  const index = readdirSync(dir).find(name => name.startsWith("latest-"))!;
  const { report } = JSON.parse(readFileSync(join(dir, index), "utf8"));
  const damaged = join(dir, report, "0.json");
  writeFileSync(damaged, "{}");
  assert.equal(call({}, reboot).run?.results[0], null);
  rmSync(damaged);
  mkdirSync(damaged);
  const partial = call({}, reboot).run;
  assert.equal(partial?.failed, true);
  assert.equal(partial?.results[0], null);
  assert.deepEqual(partial?.results[1], saved?.results[1]);
  assert.throws(() => call(apply, reboot));
  assert.throws(() => call(start, reboot));
  assert.throws(() => call({ ...apply, patch: "untrusted" }));
  assert.throws(() => host.handle(options, { ...read, ...apply }, "scope", true));
  options.config.permissions.protectedPaths = [
    ...options.config.permissions.protectedPaths,
    "note.txt",
  ];
  assert.throws(() => call(apply));
  options.config.permissions.protectedPaths = DEFAULT_CONFIG.permissions.protectedPaths;
  writeFileSync(file, "new edit\n");
  assert.throws(() => call(apply));
  assert.equal(existsSync(join(cwd, "added.md")), false);
  writeFileSync(file, "local\n");
  if (process.platform !== "win32") {
    chmodSync(file, 0o755);
    assert.throws(() => call(apply));
    assert.equal(existsSync(join(cwd, "added.md")), false);
    chmodSync(file, 0o644);
  }
  const applied = call(apply).run!;
  assert.equal(applied.applied, 0);
  assert.equal(readFileSync(file, "utf8"), start.models[0] + "\n");
  assert.throws(() => call(apply));
  const undo = { ...apply, action: "undo", changeRevision: applied.changeRevision };
  writeFileSync(file, "do not overwrite\n");
  assert.throws(() => call(undo));
  assert.equal(readFileSync(file, "utf8"), "do not overwrite\n");
  writeFileSync(file, start.models[0] + "\n");
  assert.equal(call(undo).run!.applied, undefined);
  assert.equal(readFileSync(file, "utf8"), "local\n");
  assert.equal(existsSync(join(cwd, "added.md")), false);
  assert.equal(git("diff", "--cached"), "");
  assert.doesNotMatch(git("branch"), /cobun-wt/);
  assert.equal(calls.length, 3);
});

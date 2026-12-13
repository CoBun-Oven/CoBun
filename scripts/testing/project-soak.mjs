import { mkdtempSync, rmSync, readdirSync, lstatSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { queryObjects } from "node:v8";
import { z } from "zod";
import {
  AgentLoop,
  ProjectMemoryStore,
  ScriptedModelProvider,
  Orchestrator,
  aggregateAcceptanceReports,
} from "@cobun-oven/core";
import { SessionManager, SessionStore } from "@cobun-oven/session";
import { createSoakHealth } from "./soak-health.mjs";
import { evaluateProjects } from "./project-workloads.mjs";

const args = z.union([
  z.tuple([z.literal("--minutes"), z.coerce.number().int().min(1).max(4320)]),
  z.array(z.coerce.number().int().min(1).max(100)).max(1),
]).parse(process.argv.slice(2));
const minutes = args[0] === "--minutes" ? args[1] : undefined;
const rounds = minutes ? undefined : args[0] ?? 10;
const rotation = [undefined, "repair-shipping", "resume-order-ledger", "update-catalog-price"];

const classes = {
  AgentLoop,
  ProjectMemoryStore,
  SessionManager,
  SessionStore,
  ScriptedModelProvider,
  Orchestrator,
};
function sample() {
  return Object.fromEntries(
    Object.entries(classes).map(([name, ctor]) => [name, queryObjects(ctor)]),
  );
}
// Inspect only the temporary workspace. Ignore links, including links to external files.
function storageBytes(dir) {
  let bytes = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name);
    if (entry.isDirectory()) bytes += storageBytes(file);
    if (entry.isFile()) bytes += lstatSync(file).size;
  }
  return bytes;
}
function openDescriptors() {
  if (process.platform === "win32") return null;
  try {
    return readdirSync(process.platform === "linux" ? "/proc/self/fd" : "/dev/fd").length;
  } catch {
    return null;
  }
}
const health = createSoakHealth();
const baseline = sample();
const root = mkdtempSync(join(tmpdir(), "cobun-soak-"));
const reports = [];
const started = performance.now();
const elapsed = () => Math.round(performance.now() - started);
let totalTasks = 0;
let passedTasks = 0;
let round = 0;
let stopping = false;
function stop() {
  stopping = true;
  process.exitCode = 1;
}
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
try {
  while (!stopping && (minutes ? elapsed() < minutes * 60000 : round < rounds)) {
    const task = minutes ? rotation[round % rotation.length] : undefined;
    round++;
    const taskStorageBytes = {};
    const directory = mkdtempSync(join(root, "round-"));
    const report = await evaluateProjects(directory, {
      task,
      observeWorkspace(path, id) {
        taskStorageBytes[id] = storageBytes(join(path, ".cobun"));
      },
    });
    rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
    // Timed runs keep constant-size totals only. The rotation spans incompatible suites.
    if (!minutes) reports.push(report);
    totalTasks += report.totalTasks;
    passedTasks += report.passedTasks;
    // Allow pending child-process shutdown callbacks to run before counting live objects.
    await wait(200);
    const live = sample();
    const retained = Object.fromEntries(
      Object.keys(classes).map(name => [name, live[name] - baseline[name]]),
    );
    const { heapUsed: heapBytes, rss: rssBytes } = process.memoryUsage();
    const childHandles =
      process.getActiveResourcesInfo().filter(kind => kind === "ProcessWrap").length;
    const frame = {
      round,
      elapsedMs: elapsed(),
      totalTasks,
      passedTasks,
      passed: report.passed,
      retained,
      heapBytes,
      rssBytes,
      openDescriptors: openDescriptors(),
      childHandles,
      taskStorageBytes,
    };
    if (health.record(frame)) process.exitCode = 1;
    console.log(JSON.stringify(frame));
    if (minutes && process.exitCode) break;
  }
  const summary = reports.length ? aggregateAcceptanceReports(reports).summary : undefined;
  console.log(
    JSON.stringify(
      {
        rounds: round,
        minutes,
        elapsedMs: elapsed(),
        totalTasks,
        passedTasks,
        summary,
        health: health.summary(),
        interrupted: stopping,
      },
      null,
      2,
    ),
  );
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}

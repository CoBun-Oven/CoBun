import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync } from "fs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { tmpdir } from "os";
import { join } from "path";
import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import { FleetCoordinator } from "./FleetCoordinator.js";
import { FleetFilePersistence } from "./FleetFilePersistence.js";
import { FleetJobRecordSchema } from "./FleetProtocol.js";

const job = { originId: "desktop", workspaceRef: "ws:demo", prompt: "assign once" };

describe("FleetFilePersistence", () => {
  it("round-trips bounded records atomically", () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-fleet-file-"));
    try {
      const persistence = new FleetFilePersistence(root);
      expect(persistence.load()).toEqual([]);
      const record = {
        schemaVersion: 1 as const,
        id: "job_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as const,
        originId: "desktop",
        workspaceRef: "ws:demo",
        prompt: "hello",
        state: "queued" as const,
        attempt: 1,
        maxAttempts: 3,
        createdAt: "2026-08-16T00:00:00.000Z",
        updatedAt: "2026-08-16T00:00:00.000Z",
      };
      persistence.save([record]);
      expect(persistence.load()).toEqual([record]);
      const past = new Date(Date.now() - 5_000);
      utimesSync(join(root, "fleet", "jobs.json"), past, past);
      const cached = persistence.load();
      expect(cached).toEqual([record]);
      cached[0].prompt = "mutated-caller-copy";
      expect(persistence.load()).toEqual([record]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("reads the same current queue from two live coordinators without losing jobs", () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-fleet-shared-"));
    try {
      const left = new FleetCoordinator({ persistence: new FleetFilePersistence(root) });
      const right = new FleetCoordinator({ persistence: new FleetFilePersistence(root) });
      const first = left.submit(job);
      const second = right.submit({ ...job, prompt: "second job" });
      expect(left.inspect(second.id)).toEqual(second);
      expect(right.inspect(first.id)).toEqual(first);
      const firstClaim = left.claim("worker-a");
      const secondClaim = right.claim("worker-b");
      expect(new Set([firstClaim?.id, secondClaim?.id])).toEqual(new Set([first.id, second.id]));
      expect(left.claim("worker-c")).toBeUndefined();
      const restarted = new FleetCoordinator({ persistence: new FleetFilePersistence(root) });
      expect(restarted.inspect(firstClaim!.id)).toEqual(firstClaim);
      expect(restarted.inspect(secondClaim!.id)).toEqual(secondClaim);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("allows only one of four live worker processes to acquire a committed lease", {
    timeout: 45_000,
  }, async () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-fleet-processes-"));
    const hooks = new URL("../../../../scripts/testing/register.mjs", import.meta.url);
    const coordinatorUrl = new URL("./FleetCoordinator.ts", import.meta.url);
    const persistenceUrl = new URL("./FleetFilePersistence.ts", import.meta.url);
    const workerSource = `
      const [root, coordinatorUrl, persistenceUrl, worker] = process.argv.slice(1);
      const { FleetCoordinator } = await import(coordinatorUrl);
      const { FleetFilePersistence } = await import(persistenceUrl);
      const host = new FleetCoordinator({ persistence: new FleetFilePersistence(root) });
      process.once("message", () => {
        const claim = host.claim(worker);
        process.send(claim ?? null, () => process.disconnect());
      });
      process.send("ready");
    `;
    const workers = Array.from({ length: 4 }, (_, index) =>
      spawn(process.execPath, [
        "--import",
        hooks.href,
        "--input-type=module",
        "--eval",
        workerSource,
        root,
        coordinatorUrl.href,
        persistenceUrl.href,
        `worker-${index}`,
      ], { stdio: ["ignore", "ignore", "inherit", "ipc"] }));
    const exited = Promise.all(workers.map(worker => once(worker, "exit")));
    // The lease race starts only after all four TypeScript workers have loaded.
    const startup = AbortSignal.timeout(30_000);
    try {
      const ready = await Promise.all(
        workers.map(worker => once(worker, "message", { signal: startup })),
      );
      const signal = AbortSignal.timeout(10_000);
      expect(ready.map(([message]) => message)).toEqual(["ready", "ready", "ready", "ready"]);
      const host = new FleetCoordinator({ persistence: new FleetFilePersistence(root) });
      const submitted = host.submit(job);
      const responses = Promise.all(workers.map(worker => once(worker, "message", { signal })));
      for (const worker of workers) worker.send("claim");
      const claims = (await responses)
        .map(([message]) => FleetJobRecordSchema.nullable().parse(message))
        .filter(claim => claim !== null);
      expect(claims).toHaveLength(1);
      expect(claims[0]).toMatchObject({ id: submitted.id, state: "leased", attempt: 1 });
      expect(host.inspect(submitted.id)).toEqual(claims[0]);
      expect(await exited).toEqual([[0, null], [0, null], [0, null], [0, null]]);
    } finally {
      for (const worker of workers) {
        if (worker.exitCode === null && worker.signalCode === null) worker.kill();
      }
      await exited.catch(() => undefined);
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("rejects a symlinked persistence file", () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-fleet-file-"));
    try {
      const target = join(root, "outside.json");
      const link = join(root, "fleet", "jobs.json");
      mkdirSync(join(root, "fleet"), { recursive: true });
      expect(() => {
        // The parent is intentionally created only after constructing the
        // safe path so the persistence adapter owns its normal directory.
        symlinkSync(target, link, "file");
        new FleetFilePersistence(root).save([]);
      }).toThrow();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

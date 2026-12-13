import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import { FleetCoordinator } from "./FleetCoordinator.js";
import { FleetFilePersistence } from "./FleetFilePersistence.js";
import { FleetStorageCapacity } from "./FleetPersistence.js";
import type { FleetJobRecord } from "./FleetProtocol.js";

const ORIGINAL_LIMIT = 32 * 1024 * 1024;

function legacyRecords(): FleetJobRecord[] {
  const record = (index: number, prompt: string): FleetJobRecord => ({
    schemaVersion: 1,
    id: `job_${index.toString(16).padStart(32, "0")}`,
    originId: "fixture",
    workspaceRef: "ws:capacity",
    prompt,
    state: "queued",
    attempt: 1,
    maxAttempts: 2,
    createdAt: "2026-08-16T00:00:00.000Z",
    updatedAt: "2026-08-16T00:00:00.000Z",
  });
  const prompt = "测".repeat(100_000);
  const records = Array.from({ length: 111 }, (_, index) => record(index, prompt));
  const last = record(records.length, "");
  records.push(last);
  const gap = ORIGINAL_LIMIT - Buffer.byteLength(serialize(records));
  last.prompt = "测".repeat(Math.floor(gap / 3)) + "x".repeat(gap % 3);
  return records;
}

function serialize(records: FleetJobRecord[]): string {
  return JSON.stringify({ schemaVersion: 1, records }) + "\n";
}

describe("Fleet snapshot capacity", () => {
  it("protects capacity for live transitions and drains a full version 1 snapshot", () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-fleet-capacity-"));
    const file = join(root, "fleet", "jobs.json");
    const persistence = new FleetFilePersistence(root);
    let now = new Date("2026-08-16T00:00:00.000Z");
    const coordinator = new FleetCoordinator({ persistence, now: () => now, leaseMs: 10_000 });
    try {
      const records = legacyRecords();
      expect(() => persistence.save(records)).toThrow(FleetStorageCapacity);
      expect(existsSync(file)).toBe(false);
      const data = serialize(records);
      expect(Buffer.byteLength(data)).toBe(ORIGINAL_LIMIT);
      writeFileSync(file, data, { mode: 0o600 });
      expect(() => coordinator.submit({
        originId: "fixture",
        workspaceRef: "ws:capacity",
        prompt: "new admission",
      })).toThrow(FleetStorageCapacity);
      expect(statSync(file).size).toBe(ORIGINAL_LIMIT);

      const first = coordinator.claim("worker-a", { key: "first-attempt" })!;
      expect(first.attempt).toBe(1);
      expect(statSync(file).size).toBeGreaterThan(ORIGINAL_LIMIT);
      now = new Date("2026-08-16T00:00:10.001Z");
      const recovered = coordinator.claim("worker-b", { key: "new-attempt" })!;
      expect(recovered).toMatchObject({ id: first.id, state: "leased", attempt: 2 });
      const outcome = { state: "succeeded" as const, resultDigest: "a".repeat(64) };
      const leaseId = recovered.lease!.leaseId;
      coordinator.complete(recovered.id, "worker-b", leaseId, outcome);
      expect(coordinator.lookupCompletion(recovered.id, "worker-b", leaseId, outcome))
        .toMatchObject({ state: "succeeded", attempt: 2 });
      expect(coordinator.count()).toBe(records.length);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

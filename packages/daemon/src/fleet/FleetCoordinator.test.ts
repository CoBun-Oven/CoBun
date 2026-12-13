import { generateKeyPairSync } from "crypto";
import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import { FleetCoordinator } from "./FleetCoordinator.js";
import { signFleetEnvelope, verifyFleetEnvelope } from "./FleetProtocol.js";

describe("FleetCoordinator", () => {
  it("enforces worker leases, patch ownership, and stale-worker rejection", () => {
    let now = new Date("2026-08-16T00:00:00.000Z");
    const coordinator = new FleetCoordinator({
      now: () => now,
      leaseMs: 10_000,
    });
    const submitted = coordinator.submit({
      originId: "desktop",
      workspaceRef: "ws:demo",
      prompt: "run checks",
      maxAttempts: 2,
    });
    const lease = coordinator.claim("worker-a");
    expect(lease?.id).toBe(submitted.id);
    expect(() => coordinator.heartbeat(submitted.id, "worker-b", lease!.lease!.leaseId)).toThrow(
      "stale",
    );
    expect(() =>
      coordinator.complete(submitted.id, "worker-a", lease!.lease!.leaseId, {
        state: "succeeded",
        patch: {
          baseRevision: "git:abc",
          digest: "a".repeat(64),
          files: ["src/main.ts"],
          ownership: { ownerId: "worker-b", scope: ["src/main.ts"] },
        },
      })
    ).toThrow("ownership");
    now = new Date("2026-08-16T00:00:10.001Z");
    expect(() =>
      coordinator.complete(submitted.id, "worker-a", lease!.lease!.leaseId, {
        state: "succeeded",
      })
    ).toThrow("expired");
    expect(coordinator.inspect(submitted.id)?.state).toBe("queued");
    const retry = coordinator.claim("worker-b");
    expect(retry?.attempt).toBe(2);
    const done = coordinator.complete(
      submitted.id,
      "worker-b",
      retry!.lease!.leaseId,
      { state: "succeeded" },
    );
    expect(done.state).toBe("succeeded");
    expect(done.error).toBeUndefined();
  });

  it("commits a batch of lease expirations once and leaves state untouched on a failed batch", () => {
    let current: import("./FleetProtocol.js").FleetJobRecord[] = [];
    let now = new Date("2026-08-16T00:00:00.000Z");
    let fail = false;
    let commits = 0;
    const coordinator = new FleetCoordinator({
      leaseMs: 10_000,
      now: () => now,
      persistence: {
        transact(transition) {
          const next = transition(current);
          if (next.records) {
            if (fail) throw new Error("Snapshot interrupted.");
            current = next.records;
            commits++;
          }
          return next.result;
        },
      },
    });
    const input = { originId: "desktop", workspaceRef: "ws:demo", prompt: "retry" };
    const first = coordinator.submit({ ...input, maxAttempts: 1 });
    const second = coordinator.submit({ ...input, maxAttempts: 2 });
    coordinator.claim("worker-a");
    coordinator.claim("worker-b");
    expect(commits).toBe(4);
    now = new Date("2026-08-16T00:00:10.000Z");
    fail = true;
    expect(() => coordinator.recoverExpired()).toThrow("Snapshot interrupted.");
    expect(current.map(job => job.state)).toEqual(["leased", "leased"]);
    expect(commits).toBe(4);
    fail = false;
    expect(coordinator.recoverExpired()).toMatchObject([
      { id: first.id, state: "expired", attempt: 1 },
      { id: second.id, state: "queued", attempt: 2 },
    ]);
    expect(commits).toBe(5);
  });

  it("keeps returned records detached from queue state and rejects patches on failed jobs", () => {
    const coordinator = new FleetCoordinator();
    const submitted = coordinator.submit({
      originId: "desktop",
      workspaceRef: "ws:demo",
      prompt: "immutable queue entry",
    });
    submitted.prompt = "changed";
    const leased = coordinator.claim("worker-a")!;
    expect(leased.prompt).toBe("immutable queue entry");
    const leaseId = leased.lease!.leaseId;
    leased.lease!.workerId = "worker-b";
    expect(() =>
      coordinator.complete(leased.id, "worker-a", leaseId, {
        state: "failed",
        patch: {
          baseRevision: "git:abc",
          digest: "a".repeat(64),
          files: ["src/main.ts"],
          ownership: { ownerId: "worker-a", scope: ["src/main.ts"] },
        },
      })
    ).toThrow("successful Fleet job");
    expect(coordinator.complete(leased.id, "worker-a", leaseId, { state: "failed" }).patch)
      .toBeUndefined();
  });

  it("signs and verifies an immutable job envelope", () => {
    const keys = generateKeyPairSync("ed25519");
    const envelope = signFleetEnvelope(
      { originId: "desktop", workspaceRef: "ws:demo", prompt: "hello" },
      "job_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "control-plane",
      keys.privateKey.export({ format: "pem", type: "pkcs8" }),
    );
    expect(
      verifyFleetEnvelope(
        envelope,
        keys.publicKey.export({ format: "pem", type: "spki" }),
      ),
    ).toBe(true);
    expect(
      verifyFleetEnvelope(
        { ...envelope, job: { ...envelope.job, prompt: "tampered" } },
        keys.publicKey.export({ format: "pem", type: "spki" }),
      ),
    ).toBe(false);
  });

  it("keeps signed submission ids idempotent and rejects content reuse", () => {
    const coordinator = new FleetCoordinator();
    const id = "job_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as const;
    const input = {
      originId: "desktop",
      workspaceRef: "ws:demo",
      prompt: "same request",
      maxAttempts: 2,
    };
    const first = coordinator.submit(input, id);
    expect(coordinator.submit(input, id)).toEqual(first);
    expect(() => coordinator.submit({ ...input, prompt: "tampered" }, id)).toThrow(
      "different content",
    );
  });

  it("replays a confirmed completion from the same lease and exact result", () => {
    const coordinator = new FleetCoordinator();
    coordinator.submit({ originId: "desktop", workspaceRef: "ws:demo", prompt: "complete once" });
    const claimed = coordinator.claim("worker-a")!;
    const result = { state: "succeeded" as const, resultDigest: "a".repeat(64) };
    const completed = coordinator.complete(claimed.id, "worker-a", claimed.lease!.leaseId, result);
    expect(coordinator.complete(claimed.id, "worker-a", claimed.lease!.leaseId, result))
      .toEqual(completed);
    expect(() =>
      coordinator.complete(claimed.id, "worker-a", claimed.lease!.leaseId, {
        ...result,
        resultDigest: "b".repeat(64),
      })
    ).toThrow(/stale/i);
  });

  it("closes the old claim key after expiry so retrying it never acquires new work", () => {
    let now = new Date("2026-08-16T00:00:00.000Z");
    const coordinator = new FleetCoordinator({ leaseMs: 10_000, now: () => now });
    const submitted = coordinator.submit({
      originId: "desktop",
      workspaceRef: "ws:demo",
      prompt: "retry",
    });
    const key = { key: "claim-original", principalId: "client-a" };
    const first = coordinator.claim("worker-a", key)!;
    expect(coordinator.lookupClaim("worker-a", key)).toEqual(first);
    now = new Date("2026-08-16T00:00:10.000Z");
    expect(() => coordinator.lookupClaim("worker-a", key)).toThrow("no longer");
    expect(() => coordinator.claim("worker-a", key)).toThrow("no longer");
    const second = coordinator.claim("worker-b", { ...key, key: "claim-new" });
    expect(second).toMatchObject({ id: submitted.id, attempt: 2 });
    expect(() => coordinator.lookupClaim("worker-a", key)).toThrow("no longer");
    expect(() =>
      coordinator.complete(first.id, "worker-a", first.lease!.leaseId, { state: "failed" })
    ).toThrow("stale");
  });
});

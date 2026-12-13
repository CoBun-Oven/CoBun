import { generateKeyPairSync, randomBytes } from "crypto";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { tryAcquireLocalWriterLock } from "@cobun-oven/shared";
import { afterEach, describe, expect, it } from "../../../../scripts/testing/support.mjs";
import { DaemonAuditLog } from "../DaemonAudit.js";
import { FleetCoordinator } from "./FleetCoordinator.js";
import { FleetFilePersistence } from "./FleetFilePersistence.js";
import { FleetHttpClient, FleetHttpRequestError } from "./FleetHttpClient.js";
import { FleetHttpServer, FleetHttpTokenAuthenticator } from "./FleetHttpServer.js";
import { signFleetEnvelope } from "./FleetProtocol.js";

const cleanup: string[] = [];

afterEach(() => {
  while (cleanup.length > 0)
    rmSync(cleanup.pop()!, { recursive: true, force: true });
});

describe("Fleet HTTP transport", () => {
  it("blocks work if audit is required and the host has no audit sink", async () => {
    const token = randomBytes(32).toString("hex");
    const coordinator = new FleetCoordinator();
    const job = coordinator.submit({
      originId: "desktop",
      workspaceRef: "ws:audit",
      prompt: "requires audit",
    });
    const server = new FleetHttpServer({
      coordinator,
      signerKeys: { fixture: "unused" },
      authenticator: new FleetHttpTokenAuthenticator([{ id: "worker", token, scopes: ["worker"] }]),
      requireAudit: true,
    });
    try {
      const address = await server.start();
      const client = new FleetHttpClient({
        baseUrl: `http://${address.host}:${address.port}`,
        token,
      });
      await expect(client.claim("worker-a")).rejects.toMatchObject({
        status: 503,
        code: "audit_unavailable",
      });
      expect(coordinator.inspect(job.id)?.state).toBe("queued");
    } finally {
      await server.stop();
    }
  });

  it("lists all requested jobs when their UTF-8 payload exceeds a single HTTP response", async () => {
    const token = randomBytes(32).toString("hex");
    let now = new Date("2026-08-16T00:00:00.000Z");
    const coordinator = new FleetCoordinator({ now: () => now });
    const server = new FleetHttpServer({
      coordinator,
      signerKeys: { fixture: "unused" },
      authenticator: new FleetHttpTokenAuthenticator([{ id: "reader", token, scopes: ["read"] }]),
    });
    try {
      const records = [];
      for (let index = 0; index < 9; index++) {
        records.push(coordinator.submit(
          { originId: "desktop", workspaceRef: "ws:large", prompt: "测".repeat(100_000) },
          `job_${index.toString(16).padStart(32, "0")}`,
        ));
      }
      const address = await server.start();
      const baseUrl = `http://${address.host}:${address.port}`;
      const client = new FleetHttpClient({ baseUrl, token });
      const firstPage = await client.listPage({ limit: 9 });
      expect(firstPage.jobs).toHaveLength(6);
      expect(firstPage.nextCursor).toBeDefined();
      const legacy = await fetch(`${baseUrl}/v1/jobs?limit=9`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(legacy.status).toBe(200);
      const legacyBody: unknown = await legacy.json();
      expect(legacyBody).not.toHaveProperty("nextCursor");
      expect(await client.list(9)).toHaveLength(9);
      now = new Date("2026-08-16T00:00:01.000Z");
      coordinator.cancel(records[0]!.id);
      coordinator.cancel(records[8]!.id);
      const recent = coordinator.submit({
        originId: "desktop",
        workspaceRef: "ws:large",
        prompt: "new",
      });
      const secondPage = await client.listPage({ limit: 9, cursor: firstPage.nextCursor });
      expect(secondPage.nextCursor).toBeUndefined();
      expect(secondPage.jobs.map(job => job.id)).toEqual(
        records.slice(0, 3).reverse().map(job => job.id),
      );
      expect(secondPage.jobs.at(-1)?.state).toBe("canceled");
      expect((await client.listPage({ limit: 1 })).jobs[0]?.id).toBe(recent.id);
      await expect(client.listPage({ cursor: "malformed" })).rejects.toMatchObject({ status: 400 });
    } finally {
      await server.stop();
    }
  });

  it("rejects empty worker identity bindings", () => {
    expect(
      () =>
        new FleetHttpTokenAuthenticator([
          {
            id: "worker",
            token: randomBytes(32).toString("hex"),
            scopes: ["worker"],
            workerIds: [],
          },
        ]),
    ).toThrow(/>=1 items/i);
  });

  it("submits signed jobs, claims leases, and enforces scopes", async () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-fleet-http-"));
    cleanup.push(root);
    const keys = generateKeyPairSync("ed25519");
    const publicKey = keys.publicKey.export({ format: "pem", type: "spki" });
    const privateKey = keys.privateKey.export({ format: "pem", type: "pkcs8" });
    const controllerToken = randomBytes(32).toString("hex");
    const workerToken = randomBytes(32).toString("hex");
    const persistence = new FleetFilePersistence(root);
    persistence.load();
    const server = new FleetHttpServer({
      coordinator: new FleetCoordinator({ leaseMs: 10_000, persistence }),
      signerKeys: { controller: publicKey },
      authenticator: new FleetHttpTokenAuthenticator([
        {
          id: "controller",
          token: controllerToken,
          scopes: ["read", "submit", "control"],
        },
        { id: "worker", token: workerToken, scopes: ["read", "worker"] },
      ]),
      port: 0,
      auditLog: new DaemonAuditLog("audit/events.jsonl", root),
      requireAudit: true,
    });
    const address = await server.start();
    try {
      const controller = new FleetHttpClient({
        baseUrl: `${address.protocol}://${address.host}:${address.port}`,
        token: controllerToken,
      });
      const worker = new FleetHttpClient({
        baseUrl: `${address.protocol}://${address.host}:${address.port}`,
        token: workerToken,
      });
      const envelope = signFleetEnvelope(
        {
          originId: "desktop",
          workspaceRef: "ws:demo",
          prompt: "run checks",
          maxAttempts: 2,
        },
        "job_cccccccccccccccccccccccccccccccc",
        "controller",
        privateKey,
      );
      const release = tryAcquireLocalWriterLock(join(root, "fleet", "jobs.json.lock.sqlite"));
      if (!release) throw new Error("Expected to reserve Fleet storage in the test.");
      try {
        const busy = await fetch(`${address.protocol}://${address.host}:${address.port}/v1/jobs`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${controllerToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(envelope),
        });
        expect(busy.status).toBe(503);
        expect(await busy.json()).toMatchObject({ error: { code: "storage_busy" } });
        const error = await controller.submit(envelope).catch((error: unknown) => error);
        expect(error).toBeInstanceOf(FleetHttpRequestError);
        expect(error).toMatchObject({ status: 503, code: "storage_busy" });
      } finally {
        release();
      }
      expect(persistence.load()).toEqual([]);
      const submitted = await controller.submit(envelope);
      expect(submitted.id).toBe(envelope.jobId);
      expect((await controller.submit(envelope)).id).toBe(submitted.id);
      await expect(worker.submit(envelope)).rejects.toThrow(/scope|required/i);

      const claimed = await worker.claim("worker-a");
      expect(claimed?.lease?.workerId).toBe("worker-a");
      const leaseId = claimed!.lease!.leaseId;
      const rawStatus = await fetch(
        `${address.protocol}://${address.host}:${address.port}/v1/jobs/${submitted.id}`,
        { headers: { Authorization: `Bearer ${controllerToken}` } },
      );
      expect(rawStatus.status).toBe(200);
      expect(await rawStatus.text()).not.toContain(leaseId);
      for (const observed of [
        await controller.inspect(submitted.id),
        ...(await controller.list()),
        await controller.submit(envelope),
      ]) {
        expect(observed.lease).toEqual({
          workerId: "worker-a",
          expiresAt: claimed!.lease!.expiresAt,
        });
      }
      expect(
        (await worker.heartbeat(claimed!.id, "worker-a", leaseId)).state,
      ).toBe("leased");
      const completed = await worker.complete(claimed!.id, {
        workerId: "worker-a",
        leaseId,
        completion: {
          state: "succeeded",
          resultDigest: "d".repeat(64),
        },
      });
      expect(completed.state).toBe("succeeded");
      expect((await controller.health()).jobs).toBe(1);
      await expect(worker.cancel(completed.id)).rejects.toThrow(
        /scope|required/i,
      );
      expect((await controller.inspect(completed.id)).state).toBe("succeeded");
    } finally {
      await server.stop();
    }
  });

  it("rejects invalid signatures and insecure remote listeners", async () => {
    const keys = generateKeyPairSync("ed25519");
    const token = randomBytes(32).toString("hex");
    expect(
      () =>
        new FleetHttpClient({
          baseUrl: "ftp://127.0.0.1:1234",
          token,
        }),
    ).toThrow(/HTTPS|HTTP/i);
    const server = new FleetHttpServer({
      coordinator: new FleetCoordinator(),
      signerKeys: {
        controller: keys.publicKey.export({ format: "pem", type: "spki" }),
      },
      authenticator: new FleetHttpTokenAuthenticator([
        { id: "controller", token, scopes: ["admin"] },
      ]),
      port: 0,
    });
    const address = await server.start();
    try {
      const response = await fetch(
        `${address.protocol}://${address.host}:${address.port}/v1/jobs`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            schemaVersion: 1,
            job: {
              originId: "desktop",
              workspaceRef: "ws:demo",
              prompt: "tampered",
              maxAttempts: 3,
            },
            jobId: "job_dddddddddddddddddddddddddddddddd",
            payloadDigest: "0".repeat(64),
            signerId: "controller",
            signature: "A".repeat(80),
          }),
        },
      );
      expect(response.status).toBe(403);
    } finally {
      await server.stop();
    }
    expect(
      () =>
        new FleetHttpServer({
          coordinator: new FleetCoordinator(),
          signerKeys: { controller: "unused" },
          authenticator: new FleetHttpTokenAuthenticator([
            { id: "controller", token, scopes: ["admin"] },
          ]),
          host: "192.0.2.10",
        }),
    ).toThrow(/TLS/i);
  });

  it("binds worker principals to declared worker identities", async () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-fleet-http-binding-"));
    cleanup.push(root);
    const keys = generateKeyPairSync("ed25519");
    const publicKey = keys.publicKey.export({ format: "pem", type: "spki" });
    const privateKey = keys.privateKey.export({ format: "pem", type: "pkcs8" });
    const controllerToken = randomBytes(32).toString("hex");
    const workerToken = randomBytes(32).toString("hex");
    const server = new FleetHttpServer({
      coordinator: new FleetCoordinator(),
      signerKeys: { controller: publicKey },
      authenticator: new FleetHttpTokenAuthenticator([
        { id: "controller", token: controllerToken, scopes: ["submit"] },
        {
          id: "worker-a",
          token: workerToken,
          scopes: ["worker"],
          workerIds: ["worker-a"],
        },
      ]),
      port: 0,
      auditLog: new DaemonAuditLog("audit/events.jsonl", root),
      requireAudit: true,
    });
    const address = await server.start();
    try {
      const controller = new FleetHttpClient({
        baseUrl: `${address.protocol}://${address.host}:${address.port}`,
        token: controllerToken,
      });
      const worker = new FleetHttpClient({
        baseUrl: `${address.protocol}://${address.host}:${address.port}`,
        token: workerToken,
      });
      const envelope = signFleetEnvelope(
        {
          originId: "desktop",
          workspaceRef: "ws:binding",
          prompt: "bound worker",
          maxAttempts: 1,
        },
        "job_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
        "controller",
        privateKey,
      );
      await controller.submit(envelope);
      await expect(worker.claim("worker-b")).rejects.toThrow(
        /worker identity/i,
      );
      expect((await worker.claim("worker-a"))?.lease?.workerId).toBe(
        "worker-a",
      );
    } finally {
      await server.stop();
    }
  });

  it("can fail closed for unbound worker principals", async () => {
    const token = randomBytes(32).toString("hex");
    const server = new FleetHttpServer({
      coordinator: new FleetCoordinator(),
      signerKeys: { controller: "unused" },
      authenticator: new FleetHttpTokenAuthenticator([
        { id: "worker", token, scopes: ["worker"] },
      ]),
      requireWorkerBinding: true,
      port: 0,
    });
    const address = await server.start();
    try {
      const response = await fetch(
        `${address.protocol}://${address.host}:${address.port}/v1/jobs/claim`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ workerId: "worker-a" }),
        },
      );
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        error: { code: "worker_identity_forbidden" },
      });
    } finally {
      await server.stop();
    }
  });
});

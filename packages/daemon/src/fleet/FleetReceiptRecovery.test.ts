import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import { FleetCoordinator } from "./FleetCoordinator.js";
import { FleetFilePersistence } from "./FleetFilePersistence.js";
import { FleetHttpClient, FleetReceiptUnconfirmed } from "./FleetHttpClient.js";
import { FleetHttpServer, FleetHttpTokenAuthenticator } from "./FleetHttpServer.js";
import { FleetJobRecordSchema } from "./FleetProtocol.js";

const input = { originId: "desktop", workspaceRef: "ws:demo", prompt: "recover once" };

describe("Fleet receipt recovery", () => {
  it("recovers lost claim and completion responses from a different coordinator without reposting", async () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-fleet-receipts-"));
    const token = randomBytes(32).toString("hex");
    const otherToken = randomBytes(32).toString("hex");
    const authenticator = new FleetHttpTokenAuthenticator([
      { id: "worker-client", token, scopes: ["worker"], workerIds: ["worker-a", "worker-b"] },
      { id: "other-client", token: otherToken, scopes: ["worker"], workerIds: ["worker-a"] },
    ]);
    const persistence = new FleetFilePersistence(root);
    const firstHost = new FleetCoordinator({ persistence });
    const peerHost = new FleetCoordinator({ persistence: new FleetFilePersistence(root) });
    const signerKeys = { fixture: "unused" };
    const first = new FleetHttpServer({ coordinator: firstHost, authenticator, signerKeys });
    const peer = new FleetHttpServer({ coordinator: peerHost, authenticator, signerKeys });
    const calls: string[] = [];
    const dropped: string[] = [];
    let delayLookup = true;
    try {
      const firstAddress = await first.start();
      const peerAddress = await peer.start();
      const baseUrl = `http://${firstAddress.host}:${firstAddress.port}`;
      const peerUrl = `http://${peerAddress.host}:${peerAddress.port}`;
      const worker = new FleetHttpClient({
        baseUrl,
        token,
        async fetch(input, init) {
          const { pathname } = new URL(String(input));
          calls.push(pathname);
          const lookup = pathname.endsWith("-receipt");
          if (delayLookup && pathname === "/v1/jobs/claim-receipt") {
            delayLookup = false;
            return Response.json(
              {
                schemaVersion: 1,
                ok: false,
                error: { code: "claim_receipt_not_found", message: "Receipt unavailable yet." },
              },
              { status: 404 },
            );
          }
          const response = await fetch(new URL(pathname, lookup ? peerUrl : baseUrl), init);
          if (!lookup) {
            expect(response.status).toBe(200);
            const body = await response.json() as { job: unknown };
            FleetJobRecordSchema.parse(body.job);
            dropped.push(pathname);
            throw new TypeError("Injected interruption after the commit.");
          }
          return response;
        },
      });
      const original = firstHost.submit(input);
      const queued = firstHost.submit({ ...input, prompt: "keep in queue" });
      const claimKey = "original-claim-key";
      const leased = await worker.claim("worker-a", claimKey);
      expect(leased?.id).toBe(original.id);
      const leaseId = leased!.lease.leaseId;
      const wrongRequester = new FleetHttpClient({ baseUrl: peerUrl, token: otherToken });
      await expect(wrongRequester.lookupClaim("worker-a", claimKey)).rejects.toMatchObject({
        status: 404,
        code: "claim_receipt_not_found",
      });

      const readOnly = new FleetHttpClient({ baseUrl: peerUrl, token });
      const file = join(root, "fleet", "jobs.json");
      const before = readFileSync(file, "utf8");
      expect(before).not.toContain(claimKey);
      await expect(readOnly.lookupClaim("worker-b", claimKey)).rejects.toMatchObject({
        status: 404,
        code: "claim_receipt_not_found",
      });
      expect(await readOnly.claim("worker-a", claimKey)).toEqual(leased);
      expect(readFileSync(file, "utf8")).toBe(before);

      const completion = {
        workerId: "worker-a",
        leaseId,
        completion: { state: "succeeded" as const, resultDigest: "a".repeat(64) },
      };
      const completed = await worker.complete(original.id, completion);
      expect(completed).toMatchObject({ id: original.id, state: "succeeded", attempt: 1 });
      expect(persistence.load().find(job => job.id === original.id)?.completionReceipt)
        .toBeDefined();
      const committed = readFileSync(file, "utf8");
      expect(committed).not.toContain(leaseId);
      expect(await readOnly.lookupCompletion(original.id, completion)).toEqual(completed);
      expect(await readOnly.complete(original.id, completion)).toEqual(completed);
      await expect(readOnly.lookupCompletion(original.id, {
        ...completion,
        completion: { state: "succeeded", resultDigest: "b".repeat(64) },
      })).rejects.toMatchObject({ status: 404, code: "completion_receipt_not_found" });
      await expect(readOnly.claim("worker-a", claimKey)).rejects.toMatchObject({
        status: 409,
        code: "claim_closed",
      });
      expect(readFileSync(file, "utf8")).toBe(committed);
      expect(persistence.load().find(job => job.id === queued.id)?.state).toBe("queued");
      expect(calls).toEqual([
        "/v1/jobs/claim",
        "/v1/jobs/claim-receipt",
        "/v1/jobs/claim-receipt",
        `/v1/jobs/${original.id}/complete`,
        `/v1/jobs/${original.id}/completion-receipt`,
      ]);
      expect(dropped).toHaveLength(2);
    } finally {
      await Promise.all([first.stop(), peer.stop()]);
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("keeps the exact claim key available when an older host cannot look up the outcome", async () => {
    const paths: string[] = [];
    const worker = new FleetHttpClient({
      baseUrl: "http://127.0.0.1:5000",
      token: randomBytes(32).toString("hex"),
      async fetch(input, init) {
        const { pathname } = new URL(String(input));
        paths.push(pathname);
        expect(new Headers(init?.headers).get("Idempotency-Key")).toBe("stable-key");
        expect(JSON.parse(String(init?.body))).toEqual({ workerId: "worker-a" });
        if (pathname === "/v1/jobs/claim") throw new TypeError("Response lost.");
        return Response.json(
          {
            schemaVersion: 1,
            ok: false,
            error: { code: "request_failed", message: "Unsupported endpoint." },
          },
          { status: 400 },
        );
      },
    });
    const result = await worker.claim("worker-a", "stable-key").catch((error: unknown) => error);
    expect(result).toBeInstanceOf(FleetReceiptUnconfirmed);
    expect(result).toMatchObject({
      receipt: { operation: "claim", workerId: "worker-a", key: "stable-key" },
    });
    expect(paths).toEqual(["/v1/jobs/claim", "/v1/jobs/claim-receipt"]);
  });
});

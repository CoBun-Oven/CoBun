import { randomBytes } from "node:crypto";
import { request } from "node:http";
import { createServer } from "node:net";
import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import { FleetCoordinator } from "./FleetCoordinator.js";
import { FleetHttpClient } from "./FleetHttpClient.js";
import {
  FleetHttpServer,
  FleetHttpTokenAuthenticator,
  type FleetHttpServerAddress,
  type FleetHttpServerOptions,
} from "./FleetHttpServer.js";
import { MAX_FLEET_HTTP_BODY_BYTES } from "./FleetHttpProtocol.js";

const token = randomBytes(32).toString("hex");
const admin = { id: "fixture", token, scopes: ["admin"] as const };
const input = { originId: "fixture", workspaceRef: "ws:lifecycle", prompt: "keep queued" };

function makeServer(overrides: Pick<FleetHttpServerOptions, "port" | "host"> & {
  authenticator?: FleetHttpServerOptions["authenticator"];
} = {}) {
  const coordinator = new FleetCoordinator();
  const server = new FleetHttpServer({
    coordinator,
    signerKeys: { fixture: "unused" },
    authenticator: new FleetHttpTokenAuthenticator([{ ...admin, scopes: [...admin.scopes] }]),
    ...overrides,
  });
  return { server, coordinator };
}

function post(address: FleetHttpServerAddress, path: string, name = "") {
  const requestHandle = request({
    host: address.host,
    port: address.port,
    method: "POST",
    path,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "X-Fixture": name,
    },
  });
  const result = new Promise<{ status?: number; body: unknown }>((resolve, reject) => {
    requestHandle.once("error", reject);
    requestHandle.once("response", response => {
      response.once("error", reject);
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => {
        text += chunk;
      });
      response.once("end", () => {
        try {
          resolve({ status: response.statusCode, body: JSON.parse(text) });
        } catch (error) {
          reject(error);
        }
      });
    });
  });
  return { request: requestHandle, result };
}

describe("Fleet HTTP listener lifecycle", () => {
  it("shares startup, fully stops, and starts a fresh generation on the same object", async () => {
    const { server } = makeServer();
    try {
      const [first, concurrent] = await Promise.all([server.start(), server.start()]);
      expect(concurrent).toEqual(first);
      expect(first.port).toBeGreaterThan(0);
      await Promise.all([server.stop(), server.stop()]);
      expect(() => server.getAddress()).toThrow("not running");
      const again = await server.start();
      expect(again.port).toBeGreaterThan(0);
      await server.stop();
      expect(() => server.getAddress()).toThrow("not running");
    } finally {
      await server.stop();
    }
  });

  it("can retry the same listener after a bind failure", async () => {
    const occupied = createServer();
    await new Promise<void>(resolve => occupied.listen(0, "127.0.0.1", resolve));
    const address = occupied.address();
    if (!address || typeof address === "string") throw new Error("Expected a TCP address.");
    const { server } = makeServer({ port: address.port });
    try {
      await expect(server.start()).rejects.toMatchObject({ code: "EADDRINUSE" });
    } finally {
      await new Promise<void>(resolve => occupied.close(() => resolve()));
    }
    try {
      expect((await server.start())?.port).toBe(address.port);
    } finally {
      await server.stop();
    }
  });

  it("drains a canceled start even if a bind error was already queued", async () => {
    const occupied = createServer();
    await new Promise<void>(resolve => occupied.listen(0, "127.0.0.1", resolve));
    const address = occupied.address();
    if (!address || typeof address === "string") throw new Error("Expected a TCP address.");
    const { server } = makeServer({ port: address.port });
    try {
      const started = server.start();
      const stopped = server.stop();
      await expect(started).rejects.toThrow("interrupted by shutdown");
      await stopped;
    } finally {
      await new Promise<void>(resolve => occupied.close(() => resolve()));
      await server.stop();
    }
  });

  it("can stop during startup without leaving a bound listener behind", async () => {
    const { server } = makeServer();
    try {
      const started = server.start();
      const stopped = server.stop();
      await expect(started).rejects.toThrow("interrupted by shutdown");
      await stopped;
      expect(() => server.getAddress()).toThrow("not running");
      expect((await server.start()).port).toBeGreaterThan(0);
    } finally {
      await server.stop();
    }
  });

  it("rejects a new claim during drain and persists a completion already in flight", async () => {
    const authRequests = new Set<string>();
    let enter!: () => void;
    const bothReceived = new Promise<void>(resolve => {
      enter = resolve;
    });
    const { server, coordinator } = makeServer({
      authenticator: {
        authenticate(headers) {
          const name = headers["x-fixture"];
          if (typeof name === "string") authRequests.add(name);
          if (authRequests.size === 2) enter();
          return { ...admin, scopes: [...admin.scopes] };
        },
      },
    });
    const active = coordinator.submit(input);
    const lease = coordinator.claim("worker-a")!.lease!;
    const queued = coordinator.submit({ ...input, prompt: "remains queued" });
    const address = await server.start();
    const claim = post(address, "/v1/jobs/claim", "claim");
    const completion = post(address, `/v1/jobs/${active.id}/complete`, "completion");
    const results = Promise.all([claim.result, completion.result]);
    try {
      claim.request.write("{");
      completion.request.write("{");
      await bothReceived;
      await new Promise<void>(resolve => setImmediate(resolve));
      const stopped = server.stop();
      claim.request.end('"workerId":"worker-b"}');
      completion.request.end(
        `"workerId":"worker-a","leaseId":"${lease.leaseId}","completion":{"state":"succeeded"}}`,
      );
      const [claimResult, completionResult] = await results;
      expect(claimResult).toMatchObject({
        status: 503,
        body: { error: { code: "shutting_down" } },
      });
      expect(completionResult).toMatchObject({
        status: 200,
        body: { job: { state: "succeeded" } },
      });
      await stopped;
      expect(coordinator.inspect(queued.id)?.state).toBe("queued");
      expect(
        coordinator.lookupCompletion(active.id, "worker-a", lease.leaseId, { state: "succeeded" })
          .state,
      )
        .toBe("succeeded");
    } finally {
      claim.request.destroy();
      completion.request.destroy();
      await results.catch(() => undefined);
      await server.stop();
    }
  });

  it(
    "bounds shutdown of a request with outstanding authentication and ignores its late result",
    async () => {
      let enter!: () => void;
      const entered = new Promise<void>(resolve => {
        enter = resolve;
      });
      let release!: () => void;
      const pending = new Promise<void>(resolve => {
        release = resolve;
      });
      let observedAbort = false;
      const { server, coordinator } = makeServer({
        authenticator: {
          async authenticate(_headers, signal) {
            signal?.addEventListener("abort", () => {
              observedAbort = true;
            }, { once: true });
            enter();
            await pending;
            return { ...admin, scopes: [...admin.scopes] };
          },
        },
      });
      const queued = coordinator.submit(input);
      const address = await server.start();
      const cancellation = post(address, `/v1/jobs/${queued.id}/cancel`);
      const response = cancellation.result.catch(() => undefined);
      try {
        cancellation.request.end("{}");
        await entered;
        const started = performance.now();
        await server.stop();
        expect(performance.now() - started).toBeLessThan(4_000);
        expect(await response).toBeUndefined();
        expect(observedAbort).toBe(true);
        await server.start();
        release();
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(coordinator.inspect(queued.id)?.state).toBe("queued");
      } finally {
        release();
        cancellation.request.destroy();
        await server.stop();
      }
    },
    6_000,
  );

  it("provides structured protocol errors for streamed overflows and invalid media or encoding", async () => {
    const { server, coordinator } = makeServer();
    try {
      const queued = coordinator.submit(input);
      const address = await server.start();
      const oversized = post(address, "/v1/jobs/claim");
      oversized.request.write(Buffer.alloc(MAX_FLEET_HTTP_BODY_BYTES));
      oversized.request.end("x");
      expect(await oversized.result).toMatchObject({
        status: 413,
        body: { error: { code: "request_body_too_large" } },
      });
      const url = `http://${address.host}:${address.port}/v1/jobs/claim`;
      const unsupported = await fetch(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json-invalid" },
        body: '{"workerId":"worker-a"}',
      });
      expect(unsupported.status).toBe(415);
      await unsupported.body?.cancel();
      const badEncoding = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json; charset=utf-8",
        },
        body: Uint8Array.of(0x22, 0xc3, 0x28, 0x22),
      });
      expect(badEncoding.status).toBe(400);
      expect(await badEncoding.json()).toMatchObject({ error: { code: "invalid_json" } });
      expect(coordinator.inspect(queued.id)?.state).toBe("queued");
    } finally {
      await server.stop();
    }
  });

  it("serves the configured IPv6 loopback authority", async () => {
    const { server } = makeServer({ host: "::1" });
    try {
      const address = await server.start();
      const client = new FleetHttpClient({
        baseUrl: `http://[${address.host}]:${address.port}`,
        token,
      });
      expect((await client.health()).accepting).toBe(true);
    } finally {
      await server.stop();
    }
  });
});

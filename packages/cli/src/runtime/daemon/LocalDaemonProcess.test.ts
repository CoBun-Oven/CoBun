import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  mockTools as vi,
} from "../../../../../scripts/testing/support.mjs";
import { DaemonMetadataSchema, LocalDaemonState } from "./LocalDaemonState.js";
import { hasLiveLocalDaemon } from "../../commands/daemon.js";

// Each scenario starts several CLIs from TypeScript, sometimes concurrently.
// Budget for the loader separately from the daemon's own readiness deadline.
const commandTimeoutMs = 25_000;
vi.setConfig({ testTimeout: 4 * commandTimeoutMs });

const entry = fileURLToPath(new URL("../../index.ts", import.meta.url));
const hooks = new URL("../../../../../scripts/testing/register.mjs", import.meta.url);
const ReadySchema = z.object({
  ok: z.literal(true),
  state: z.literal("running"),
  metadata: DaemonMetadataSchema,
});

function daemon(home: string, ...args: string[]) {
  return new Promise<{ code: number; body: unknown }>((resolve, reject) => {
    execFile(process.execPath, [entry, "daemon", ...args, "--json"], {
      cwd: home,
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        NODE_OPTIONS: `--import=${hooks.href}`,
      },
      timeout: commandTimeoutMs,
    }, (error, stdout, stderr) => {
      try {
        const body: unknown = JSON.parse(stdout);
        resolve({ code: typeof error?.code === "number" ? error.code : error ? -1 : 0, body });
      } catch {
        reject(new Error(`Daemon command failed to return JSON: ${stderr || error?.message}`));
      }
    });
  });
}

describe("local daemon process ownership", () => {
  let home: string;
  let local: LocalDaemonState;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "cobun-local-daemon-"));
    local = new LocalDaemonState(join(home, ".cobun", "daemon"));
  });

  afterEach(async () => {
    if (local.isOwned()) {
      await daemon(home, "stop").catch(() => undefined);
      await vi.waitFor(() => expect(local.isOwned()).toBe(false), { timeout: 4_000 });
    }
    rmSync(home, { recursive: true, force: true });
  });

  it("serializes overlapping background starts and returns only after health is available", async () => {
    const results = await Promise.all(
      Array.from({ length: 3 }, () => daemon(home, "start", "--background")),
    );
    const ready = results.filter(result => result.code === 0);
    expect(ready).toHaveLength(1);
    for (const result of results.filter(result => result.code !== 0)) {
      expect(result).toMatchObject({
        code: 1,
        body: { ok: false, error: expect.stringContaining("already owns") },
      });
    }
    const { metadata } = ReadySchema.parse(ready[0]?.body);
    expect(local.read()).toEqual(metadata);
    expect(await daemon(home, "status")).toMatchObject({
      code: 0,
      body: { ok: true, accepting: true },
    });
    expect(await daemon(home, "stop")).toMatchObject({ code: 0, body: { state: "stopped" } });
    expect(local.isOwned()).toBe(false);
    expect(local.read()).toBeUndefined();
    const restarted = await daemon(home, "start", "--background");
    expect(restarted.code).toBe(0);
    expect(ReadySchema.parse(restarted.body).metadata.pid).not.toBe(metadata.pid);
  });

  it("reports bind failure and releases the directory before returning", async () => {
    const blocked = createServer();
    await new Promise<void>(resolve => blocked.listen(0, "127.0.0.1", resolve));
    try {
      const address = blocked.address();
      if (!address || typeof address === "string") throw new Error("Expected a TCP port.");
      expect(await daemon(home, "start", "--background", "--port", String(address.port)))
        .toMatchObject({
          code: 1,
          body: { ok: false, error: expect.stringContaining("EADDRINUSE") },
        });
      expect(local.isOwned()).toBe(false);
      expect(local.read()).toBeUndefined();
    } finally {
      await new Promise<void>(resolve => blocked.close(() => resolve()));
    }
    expect((await daemon(home, "start", "--background")).code).toBe(0);
  });

  it("detects a live owner before publication and recovers from an unclean process exit", async () => {
    const release = local.acquire();
    if (!release) throw new Error("Expected to reserve the local daemon directory.");
    try {
      expect(hasLiveLocalDaemon(local.directory)).toBe(true);
      expect(local.read()).toBeUndefined();
      expect((await daemon(home, "start", "--background")).code).toBe(1);
    } finally {
      release();
    }
    const { metadata } = ReadySchema.parse((await daemon(home, "start", "--background")).body);
    process.kill(metadata.pid, "SIGKILL");
    await vi.waitFor(() => expect(local.isOwned()).toBe(false));
    expect(local.read()).toEqual(metadata);
    const restarted = await daemon(home, "start", "--background");
    expect(restarted.code).toBe(0);
    expect(local.read()).toEqual(ReadySchema.parse(restarted.body).metadata);
  });

  it("reports discovery publication failure and allows a fresh start", async () => {
    const marker = join(local.directory, "daemon.json");
    mkdirSync(marker, { recursive: true });
    expect(await daemon(home, "start", "--background")).toMatchObject({
      code: 1,
      body: { ok: false },
    });
    expect(local.isOwned()).toBe(false);
    rmSync(marker, { recursive: true });
    expect((await daemon(home, "start", "--background")).code).toBe(0);
  });
});

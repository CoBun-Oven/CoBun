import { mkdtempSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from "fs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { tmpdir } from "os";
import { join } from "path";
import { describe, expect, it } from "../../../scripts/testing/support.mjs";
import { DaemonAuditLog } from "./DaemonAudit.js";

describe("DaemonAuditLog", () => {
  it("lets already initialized writers extend the same chain in turn", () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-audit-shared-"));
    try {
      const first = new DaemonAuditLog("events.jsonl", root);
      const peer = new DaemonAuditLog("events.jsonl", root);
      first.initialize();
      peer.initialize();
      const input = {
        principalId: "alice",
        authMethod: "bearer",
        action: "task.submit",
        outcome: "accepted" as const,
      };
      const one = first.append(input);
      const two = peer.append(input);
      const three = first.append(input);
      expect(two.previousDigest).toBe(one.digest);
      expect(three.previousDigest).toBe(two.digest);
      expect(peer.verify()).toMatchObject({ valid: true, entries: 3 });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("keeps one valid chain when three live processes append to the same file", async () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-audit-processes-"));
    const hooks = new URL("../../../scripts/testing/register.mjs", import.meta.url);
    const audit = new URL("./DaemonAudit.ts", import.meta.url);
    const script = `
      import { setTimeout as delay } from "node:timers/promises";
      const [moduleUrl, root, name] = process.argv.slice(1);
      const { DaemonAuditLog } = await import(moduleUrl);
      const log = new DaemonAuditLog("events.jsonl", root);
      log.initialize();
      process.once("message", async () => {
        for (let index = 0; index < 12; index++) {
          for (let retry = 0; ; retry++) {
            try {
              log.append({
                principalId: name, authMethod: "bearer", action: "task.submit",
                outcome: "accepted", metadata: { index },
              });
              break;
            } catch (error) {
              if (retry >= 8 || error.message !== "Daemon audit storage is busy.") throw error;
              await delay(20);
            }
          }
        }
        process.disconnect();
      });
      process.send("ready");
    `;
    const writers = Array.from({ length: 3 }, (_, index) =>
      spawn(process.execPath, [
        "--import",
        hooks.href,
        "--input-type=module",
        "--eval",
        script,
        audit.href,
        root,
        `writer-${index}`,
      ], { stdio: ["ignore", "ignore", "inherit", "ipc"] }));
    const signal = AbortSignal.timeout(10_000);
    const exited = Promise.all(writers.map(writer => once(writer, "exit", { signal })));
    try {
      const ready = await Promise.all(writers.map(writer => once(writer, "message", { signal })));
      expect(ready.map(([message]) => message)).toEqual(["ready", "ready", "ready"]);
      for (const writer of writers) writer.send("append");
      expect(await exited).toEqual([[0, null], [0, null], [0, null]]);
      const snapshot = new DaemonAuditLog("events.jsonl", root).snapshot();
      expect(snapshot.verification).toMatchObject({ valid: true, entries: 36 });
      expect(new Set(snapshot.entries.map(entry => entry.id)).size).toBe(36);
      for (let index = 0; index < writers.length; index++) {
        expect(snapshot.entries.filter(entry => entry.principalId === `writer-${index}`))
          .toHaveLength(12);
      }
    } finally {
      for (const writer of writers) {
        if (writer.exitCode === null && writer.signalCode === null) writer.kill();
      }
      await exited.catch(() => undefined);
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("rejects removal of an acknowledged suffix after restarting the audit log", () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-audit-truncated-"));
    try {
      const log = new DaemonAuditLog("events.jsonl", root);
      const input = {
        principalId: "alice",
        authMethod: "bearer",
        action: "task.submit",
        outcome: "accepted" as const,
      };
      log.append(input);
      const file = join(root, "events.jsonl");
      const prefix = readFileSync(file);
      log.append(input);
      truncateSync(file, prefix.byteLength);
      const reopened = new DaemonAuditLog("events.jsonl", root);
      expect(reopened.verify().valid).toBe(false);
      expect(() => reopened.append(input)).toThrow();
      expect(readFileSync(file)).toEqual(prefix);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each(["partial", "complete", "foreign"] as const)(
    "handles a %s staged append without discarding acknowledged entries",
    (kind) => {
      const root = mkdtempSync(join(tmpdir(), "cobun-audit-staged-"));
      try {
        const log = new DaemonAuditLog("events.jsonl", root);
        const file = join(root, "events.jsonl");
        const checkpoint = file + ".head.json";
        const input = {
          principalId: "alice",
          authMethod: "bearer",
          action: "task.submit",
          outcome: "accepted" as const,
        };
        const first = log.append(input);
        const prefix = readFileSync(file);
        const before = JSON.parse(readFileSync(checkpoint, "utf8")) as Record<string, unknown>;
        const staged = log.append({ ...input, action: "task.resume" });
        const complete = readFileSync(file).subarray(prefix.byteLength);
        const tail = kind === "complete"
          ? complete
          : kind === "partial"
          ? complete.subarray(0, complete.byteLength - 5)
          : Buffer.from("junk");
        const interrupted = Buffer.concat([prefix, tail]);
        writeFileSync(
          checkpoint,
          JSON.stringify({ ...before, pending: complete.toString("utf8") }),
        );
        writeFileSync(file, interrupted);
        const reopened = new DaemonAuditLog(file, root);
        if (kind === "foreign") {
          expect(reopened.verify().valid).toBe(false);
          expect(() => reopened.append(input)).toThrow("does not match its staged entry");
          expect(readFileSync(file)).toEqual(interrupted);
          return;
        }
        const expected = kind === "complete" ? [first, staged] : [first];
        expect(reopened.read()).toEqual(expected);
        const next = reopened.append({ ...input, action: "task.cancel" });
        expect(next.previousDigest).toBe(expected.at(-1)?.digest);
        expect(reopened.snapshot(2)).toEqual({
          verification: { valid: true, entries: expected.length + 1, lastDigest: next.digest },
          entries: [expected.at(-1), next],
        });
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it("writes and verifies a bounded hash chain", () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-audit-"));
    const log = new DaemonAuditLog("audit/events.jsonl", root);
    expect(log.initialize()).toMatchObject({ valid: true, entries: 0 });
    log.append({
      principalId: "alice",
      authMethod: "jwt",
      action: "task.submit",
      outcome: "accepted",
      metadata: { prompt: "use sk-abcdefghijklmnopqrstuvwxyz1234567890" },
    });
    log.append({
      principalId: "alice",
      authMethod: "jwt",
      action: "task.cancel",
      outcome: "denied",
    });
    expect(log.verify()).toMatchObject({ valid: true, entries: 2 });
    expect(log.read()).toHaveLength(2);
    expect(
      readFileSync(join(root, "audit/events.jsonl"), "utf8"),
    ).not.toContain("sk-abcdefghijklmnopqrstuvwxyz");
  });

  it("revalidates legacy metadata checkpoints even when the filesystem revision matches", () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-audit-legacy-"));
    try {
      const path = join(root, "events.jsonl");
      const checkpoint = path + ".head.json";
      const log = new DaemonAuditLog("events.jsonl", root);
      const input = {
        principalId: "alice",
        authMethod: "bearer",
        action: "health",
        outcome: "accepted" as const,
      };
      log.append(input);
      log.append(input);
      const original = readFileSync(path, "utf8");
      const legacy = JSON.parse(readFileSync(checkpoint, "utf8")) as {
        head: { revision: string };
      };
      // Reproduce two equal-length writes in the same Windows timestamp interval.
      const matchMetadata = () => {
        const stat = statSync(path, { bigint: true });
        legacy.head.revision = [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(
          ":",
        );
        writeFileSync(checkpoint, JSON.stringify(legacy));
      };
      const changed = original.replace("health", "cancel");
      writeFileSync(path, changed);
      matchMetadata();
      expect(() => log.append(input)).toThrow();
      expect(readFileSync(path, "utf8")).toBe(changed);
      writeFileSync(path, original);
      matchMetadata();
      log.append(input);
      expect(log.verify()).toMatchObject({ valid: true, entries: 3 });
      expect(readFileSync(checkpoint, "utf8")).toContain("sha256:");
      writeFileSync(path, readFileSync(path, "utf8").replace("health", "cancel"));
      expect(() => new DaemonAuditLog("events.jsonl", root).append(input)).toThrow();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("verifies all chunks of a large checkpoint before appending", () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-audit-chunks-"));
    try {
      const path = join(root, "events.jsonl");
      const log = new DaemonAuditLog(path, root);
      const input = {
        principalId: "alice",
        authMethod: "bearer",
        action: "health",
        outcome: "accepted" as const,
        metadata: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [
          "item" + i,
          "ab ".repeat(600),
        ])),
      };
      for (let index = 0; index < 5; index++) log.append(input);
      expect(statSync(path).size).toBeGreaterThan(256 * 1024);
      expect(log.verify()).toMatchObject({ valid: true, entries: 5 });
      const lines = readFileSync(path, "utf8").split("\n");
      lines[1] = lines[1]!.replace("health", "cancel");
      writeFileSync(path, lines.join("\n"));
      expect(() => log.append(input)).toThrow(/checkpoint/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("rejects tampering before accepting more entries", () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-audit-"));
    const path = join(root, "events.jsonl");
    const log = new DaemonAuditLog("events.jsonl", root);
    log.initialize();
    log.append({
      principalId: "alice",
      authMethod: "bearer",
      action: "health",
      outcome: "accepted",
    });
    // Exercise a change to the committed content without a change in file length.
    const raw = readFileSync(path, "utf8").replace("health", "cancel");
    writeFileSync(path, raw);
    expect(log.verify().valid).toBe(false);
    expect(() =>
      log.append({
        principalId: "alice",
        authMethod: "bearer",
        action: "health",
        outcome: "accepted",
      })
    ).toThrow();
  });
});

import { DatabaseSync } from "node:sqlite";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "../../../../scripts/testing/support.mjs";
import { TurnReceiptStore } from "./TurnReceiptStore.js";

describe("durable turn admission", () => {
  let root: string;
  const id = "receipt_test_1";
  const hash = "a".repeat(64);
  const session = "sess_red-fox-123";
  const store = () => new TurnReceiptStore(root, ".cobun/sessions", session);
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "cobun-turns-"));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("keeps idle maintenance and durable turn admission mutually exclusive without a fake receipt", () => {
    const release = store().tryReserveMaintenance();
    expect(release).toBeDefined();
    try {
      expect(store().tryReserveMaintenance()).toBeUndefined();
      expect(store().claim(id, hash, () => true).kind).toBe("busy");
      expect(store().lookup()).toBeUndefined();
    } finally {
      release?.();
    }
    const active = store().claim(id, hash, () => true);
    if (active.kind !== "accepted") throw Error("Expected admission");
    try {
      expect(store().tryReserveMaintenance()).toBeUndefined();
    } finally {
      active.finish("completed");
    }
    const again = store().tryReserveMaintenance();
    expect(again).toBeDefined();
    again?.();
    expect(store().lookup()?.status).toBe("completed");
  });

  it("rejects copied, downgraded, unsupported and multiply bound receipts before dispatch", () => {
    const first = store().claim(id, hash, () => true);
    if (first.kind !== "accepted") throw Error("Expected admission");
    first.finish("completed");
    const file = join(root, ".cobun", "sessions", session, "turns", "receipts.sqlite");
    const other = "sess_blue-fox-123";
    const directory = join(root, ".cobun", "sessions", other, "turns");
    mkdirSync(directory, { recursive: true });
    copyFileSync(file, join(directory, "receipts.sqlite"));
    const foreign = new TurnReceiptStore(root, ".cobun/sessions", other);
    let admissions = 0;
    const admit = () => {
      admissions++;
      return true;
    };
    expect(() => foreign.lookup(id)).toThrow(/identity/);
    expect(() => foreign.claim("next_turn", hash, admit)).toThrow(/identity/);
    const db = new DatabaseSync(file);
    try {
      for (const sql of [
        "PRAGMA user_version=7",
        "PRAGMA user_version=0",
        "PRAGMA user_version=1; INSERT INTO binding SELECT * FROM binding",
      ]) {
        db.exec(sql);
        expect(() => store().lookup()).toThrow(/identity/);
        expect(() => store().claim("next_turn", hash, admit)).toThrow(/identity/);
      }
      expect(admissions).toBe(0);
    } finally {
      db.close();
    }
  });

  it("rolls back failure details when another outcome has already won", () => {
    const claim = store().claim(id, hash, () => true);
    if (claim.kind !== "accepted") throw Error("Expected admission");
    const file = join(root, ".cobun", "sessions", session, "turns", "receipts.sqlite");
    const db = new DatabaseSync(file);
    try {
      db.prepare("UPDATE turns SET status='completed', finishedAt=?").run(new Date().toISOString());
      expect(() => claim.finish("failed", "late result")).toThrow(/no longer owns/);
      expect(db.prepare("SELECT 1 FROM turn_failures").get()).toBeUndefined();
      expect(store().lookup()?.status).toBe("completed");
    } finally {
      db.close();
    }
  });

  it("leaves rejected preparations retryable, and returns only the matching session's receipt", () => {
    expect(store().lookup()).toBeUndefined();
    expect(() =>
      store().claim(id, hash, () => {
        throw Error("expired attachment");
      })
    ).toThrow("expired attachment");
    expect(store().lookup()).toBeUndefined();
    const accepted = store().claim(id, hash, () => true);
    if (accepted.kind !== "accepted") throw Error("Expected admission");
    try {
      const denied = () => {
        throw Error("A replay must skip admission");
      };
      expect(store().claim(id, hash, denied)).toMatchObject({
        kind: "replay",
        receipt: { status: "running" },
      });
      expect(store().claim(id, "b".repeat(64), denied)).toEqual({ kind: "conflict" });
      expect(store().claim("another_turn", hash, denied)).toEqual({ kind: "busy" });
      expect(new TurnReceiptStore(root, ".cobun/sessions", "another").lookup(id)).toBeUndefined();
    } finally {
      accepted.finish("failed");
    }
    accepted.finish("completed");
    expect(store().lookup()).toMatchObject({
      turnId: id,
      status: "failed",
      finishedAt: expect.any(String),
    });
  });

  it("keeps old receipts readable and commits only redacted failure details with the outcome", () => {
    const directory = join(root, ".cobun", "sessions", session, "turns");
    mkdirSync(directory, { recursive: true });
    const file = join(directory, "receipts.sqlite");
    const db = new DatabaseSync(file);
    try {
      db.exec(
        "CREATE TABLE turns(turnId TEXT PRIMARY KEY NOT NULL, fingerprint TEXT NOT NULL, status TEXT NOT NULL, startedAt TEXT NOT NULL, finishedAt TEXT)",
      );
      db.prepare("INSERT INTO turns VALUES(?, ?, 'failed', ?, ?)").run(
        "legacy_turn_id",
        hash,
        new Date().toISOString(),
        new Date().toISOString(),
      );
    } finally {
      db.close();
    }
    const holder = new DatabaseSync(file);
    try {
      holder.exec("BEGIN IMMEDIATE");
      const neverAdmit = () => {
        throw Error("Unexpected admission");
      };
      expect(store().claim("legacy_turn_id", hash, neverAdmit)).toMatchObject({
        kind: "replay",
        receipt: { status: "failed" },
      });
      expect(store().claim("legacy_turn_id", "b".repeat(64), neverAdmit)).toEqual({
        kind: "conflict",
      });
      expect(() => store().claim(id, hash, neverAdmit)).toThrow(/locked/);
      expect(holder.prepare("SELECT name FROM sqlite_master WHERE name='turn_failures'").get())
        .toBeUndefined();
    } finally {
      holder.close();
    }
    expect(store().lookup("legacy_turn_id")?.message).toBeUndefined();
    const claim = store().claim(id, hash, () => true);
    if (claim.kind !== "accepted") throw Error("Expected admission");
    const secret = "fixture-opaque-token-12345";
    claim.finish("failed", "Check fixture.ts, Bearer " + secret + " " + "x".repeat(2200));
    const reason = store().lookup(id)?.message;
    expect(reason).toContain("Check fixture.ts, Bearer ***REDACTED***");
    expect(reason).toHaveLength(2000);
    expect(readFileSync(file).includes(Buffer.from(secret))).toBe(false);
    expect(store().claim(id, hash, () => false)).toMatchObject({
      kind: "replay",
      receipt: { status: "failed", message: reason },
    });
    expect(store().lookup("legacy_turn_id")).toMatchObject({ status: "failed" });
  });

  it("releases ownership and rolls back the error detail when the final status cannot commit", () => {
    const claim = store().claim(id, hash, () => true);
    if (claim.kind !== "accepted") throw Error("Expected admission");
    const db = new DatabaseSync(
      join(root, ".cobun", "sessions", session, "turns", "receipts.sqlite"),
    );
    try {
      db.exec(
        "CREATE TRIGGER fail_final BEFORE UPDATE OF status ON turns WHEN NEW.status='failed' BEGIN SELECT RAISE(ABORT, 'fixture write failed'); END",
      );
      expect(() => claim.finish("failed", "Do not publish an unconfirmed reason")).toThrow(
        "fixture write failed",
      );
      expect(db.prepare("SELECT * FROM turn_failures").all()).toHaveLength(0);
      expect(store().lookup(id)).toMatchObject({ status: "interrupted" });
      expect(store().claim(id, hash, () => false)).toMatchObject({
        kind: "replay",
        receipt: { status: "interrupted" },
      });
    } finally {
      db.close();
    }
  });

  it("retains ownership through a busy transaction and commits the first requested outcome", async () => {
    const claim = store().claim(id, hash, () => true);
    if (claim.kind !== "accepted") throw Error("Expected admission");
    const db = new DatabaseSync(
      join(root, ".cobun", "sessions", session, "turns", "receipts.sqlite"),
    );
    let pending: Promise<void>;
    try {
      db.exec("BEGIN IMMEDIATE");
      pending = Promise.all([
        claim.finishWhenReady("failed", "First outcome"),
        claim.finishWhenReady("aborted"),
      ]).then(() => {});
      claim.finish("completed");
      expect(store().lookup(id)?.status).toBe("running");
      expect(store().claim("next_turn_id", hash, () => true)).toEqual({ kind: "busy" });
    } finally {
      db.close();
    }
    await pending;
    expect(store().lookup(id)).toMatchObject({ status: "failed", message: "First outcome" });
  });

  it(
    "releases a persistently blocked writer for interruption recovery without redispatch",
    async () => {
      const claim = store().claim(id, hash, () => true);
      if (claim.kind !== "accepted") throw Error("Expected admission");
      const db = new DatabaseSync(
        join(root, ".cobun", "sessions", session, "turns", "receipts.sqlite"),
      );
      try {
        db.exec("BEGIN IMMEDIATE");
        await expect(claim.finishWhenReady("completed")).rejects.toMatchObject({ errcode: 5 });
      } finally {
        db.close();
      }
      expect(store().lookup(id)?.status).toBe("interrupted");
      expect(
        store().claim(id, hash, () => {
          throw Error("Unexpected redispatch");
        }),
      )
        .toMatchObject({ kind: "replay", receipt: { status: "interrupted" } });
    },
    15000,
  );

  it("recognizes an interrupted turn after its actual writer process dies", async () => {
    const code = `
      import { TurnReceiptStore } from ${
        JSON.stringify(import.meta.url.replace(".test.ts", ".ts"))
      };
      const store = new TurnReceiptStore(process.argv[1], ".cobun/sessions", process.argv[2]);
      const result = store.claim(process.argv[3], process.argv[4], () => true);
      process.send(result.kind);
      process.on("message", () => { if (result.kind === "accepted") result.finish("completed"); });
    `;
    const child = spawn(process.execPath, [
      "--import",
      new URL("../../../../scripts/testing/register.mjs", import.meta.url).href,
      "--input-type=module",
      "-e",
      code,
      root,
      session,
      id,
      hash,
    ], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
    const exited = once(child, "exit");
    try {
      const [ready] = await Promise.race([once(child, "message"), exited]);
      expect(ready).toBe("accepted");
      expect(store().lookup(id)?.status).toBe("running");
    } finally {
      child.kill("SIGKILL");
      await exited;
    }
    expect(store().lookup(id)?.status).toBe("interrupted");
    expect(store().claim(id, hash, () => true)).toMatchObject({
      kind: "replay",
      receipt: { status: "interrupted" },
    });
    const fresh = store().claim("explicit_retry", hash, () => true);
    if (fresh.kind !== "accepted") throw Error("Expected a new turn");
    fresh.finish("completed");
    expect(store().lookup()?.turnId).toBe("explicit_retry");
  });
});

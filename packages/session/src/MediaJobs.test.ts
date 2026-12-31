import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionStore } from "./SessionStore.js";

test("media reservations survive restart and reject duplicate or stale transitions", () => {
  const root = mkdtempSync(join(tmpdir(), "media-owner-"));
  try {
    const store = new SessionStore(root);
    const id = store.createSession("local", "test").id;
    const writer = store.media.bind(id);
    const token = writer.reserve("a.mp4");
    const recovered = new SessionStore(root).media;
    assert.deepEqual(recovered.list(id), [{ path: "a.mp4", job: undefined }]);
    assert.throws(() => recovered.bind(id).reserve("a.mp4"));
    assert.throws(() => writer.reserve("../b.mp4"));
    const job = "remote." + "a".repeat(32);
    writer.settle("a.mp4", token, job);
    writer.settle("a.mp4", token);
    assert.deepEqual(recovered.list(id), [{ path: "a.mp4", job }]);
    assert.deepEqual(recovered.list(store.createSession("local", "test").id), []);
    assert.ok(!JSON.stringify(store.exportTrace(id)).includes(job));
    recovered.bind(id).settle("a.mp4", job);
    assert.deepEqual(store.media.list(id), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("refuses another session's journal and unknown future versions on both lookup and submission", () => {
  const root = mkdtempSync(join(tmpdir(), "media-identity-"));
  try {
    const store = new SessionStore(root);
    const id = store.createSession("local", "test").id;
    const writer = store.media.bind(id);
    const token = writer.reserve("clip.mp4");
    const db = new DatabaseSync(join(root, ".cobun", "sessions", id, "media-jobs.sqlite"));
    try {
      db.exec("UPDATE binding SET session='sess_other'");
      assert.throws(() => store.media.list(id), /identity or version/);
      assert.throws(() => writer.settle("clip.mp4", token), /identity or version/);
      db.prepare("UPDATE binding SET session=?").run(id);
      db.exec("PRAGMA user_version=2");
      assert.throws(() => store.media.list(id), /identity or version/);
      assert.throws(() => writer.reserve("test.png"), /identity or version/);
      assert.equal(db.prepare("SELECT receipt FROM jobs").get()?.receipt, token);
    } finally {
      db.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("pending paid destinations cannot be reclaimed under another casing on Mac and Windows", {
  skip: process.platform !== "darwin" && process.platform !== "win32",
}, () => {
  const root = mkdtempSync(join(tmpdir(), "media-case-"));
  try {
    const store = new SessionStore(root);
    const id = store.createSession("local", "test").id;
    const writer = store.media.bind(id);
    const token = writer.reserve("Été-猫.mp4");
    const resumed = new SessionStore(root).media.bind(id);
    assert.throws(() => resumed.reserve("été-猫.mp4"), /already reserved/);
    const job = "remote." + "b".repeat(32);
    writer.settle("Été-猫.mp4", token, job);
    assert.throws(() => resumed.reserve("ÉTÉ-猫.mp4"), /already reserved/);
    assert.deepEqual(store.media.list(id), [{ path: "Été-猫.mp4", job }]);
    resumed.settle("Été-猫.mp4", job);
    assert.ok(resumed.reserve("été-猫.mp4"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

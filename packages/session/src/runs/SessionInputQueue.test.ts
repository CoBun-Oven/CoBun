import { spawn, spawnSync } from "node:child_process";
import fs, { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { mock } from "node:test";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "../../../../scripts/testing/support.mjs";
import {
  queueRevision,
  queueTextRevision,
  QueueEditConflict,
  SessionInputQueue,
} from "./SessionInputQueue.js";

const roots: string[] = [];
const realId = "sess_solid-oven-123";
const input = (index: number) => ({
  id: "input_" + index,
  mode: "follow_up" as const,
  source: "web" as const,
  text: "private instruction " + index,
  attachments: [],
  createdAt: new Date().toISOString(),
});
const identity = { requestId: "lost_reply_123", fingerprint: "b".repeat(64) };
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "cobun-queue-tx-"));
  roots.push(root);
  return { root, queue: new SessionInputQueue(root, realId) };
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("transactional input queue", () => {
  it("rejects stale bulk and row actions atomically, even for edits beyond the preview", () => {
    const { root, queue } = fixture();
    const peer = new SessionInputQueue(root, realId);
    const text = "x".repeat(5000);
    queue.enqueue({ ...input(1), text });
    const first = queueRevision(queue.headers());
    peer.enqueue(input(2), identity);
    expect(() => queue.remove(undefined, first)).toThrow("queue changed");
    const both = queueRevision(queue.headers());
    peer.update("input_1", { text: text + "!" });
    expect(() => queue.take(undefined, "input_1", both)).toThrow("queue changed");
    expect(() => queue.move("input_2", "up", both)).toThrow("queue changed");
    expect(() => queue.update("input_1", { mode: "steer", expectedQueueRevision: both })).toThrow(
      "queue changed",
    );
    expect(queue.headers().map(row => row.text)).toEqual([text + "!", input(2).text]);
    const edited = queueRevision(queue.headers());
    peer.move("input_2", "up", edited);
    expect(() => queue.remove(undefined, edited)).toThrow("queue changed");
    expect(queue.take(undefined, "input_1", queueRevision(queue.headers()))?.text).toBe(text + "!");
    expect(queue.remove(undefined, queueRevision(queue.headers()))).toBe(1);
    expect(peer.enqueue(input(2), identity).replayed).toBe(true);
    expect(peer.count()).toBe(0);
  });

  it("migrates the last good legacy queue in order and retains a receipt after editing and removal", () => {
    const { root, queue } = fixture();
    const first = { ...input(1), sessionId: realId };
    const legacy = {
      schemaVersion: 1,
      sessionId: realId,
      updatedAt: first.createdAt,
      items: [first],
    };
    writeFileSync(join(root, "input-queue.json.bak"), JSON.stringify(legacy));
    writeFileSync(join(root, "input-queue.json"), "{");
    expect(queue.get()).toEqual(legacy);
    expect(existsSync(join(root, "input-queue.sqlite"))).toBe(false);
    const accepted = queue.enqueue(input(2), identity);
    expect(queue.get()!.items.map(i => i.id)).toEqual([first.id, accepted.item.id]);
    expect(existsSync(join(root, "input-queue.json.bak"))).toBe(false);
    queue.replace({ ...queue.get(), items: [] });
    const reopened = new SessionInputQueue(root, realId);
    expect(reopened.enqueue(input(2), identity)).toMatchObject({
      replayed: true,
      item: { id: accepted.item.id },
    });
    expect(reopened.get()!.items).toEqual([]);
    expect(reopened.settle(identity).inputId).toBe(accepted.item.id);
    expect(() => reopened.enqueue(input(2), { ...identity, fingerprint: "d".repeat(64) })).toThrow(
      "different input",
    );
  });
  it("keeps an initialized empty queue authoritative and rejects mixed-session or duplicate inputs", () => {
    const { root, queue } = fixture();
    const item = { ...input(1), sessionId: realId };
    const snapshot = { sessionId: realId, updatedAt: item.createdAt, items: [item] };
    queue.settle(identity);
    writeFileSync(join(root, "input-queue.json"), JSON.stringify(snapshot));
    expect(queue.get()).toBeUndefined();
    expect(queue.count()).toBe(0);
    expect(() => queue.replace({ ...snapshot, items: [{ ...item, sessionId: "sess_another" }] }))
      .toThrow();
    expect(() => queue.replace({ ...snapshot, items: [item, item] })).toThrow("Duplicate");
    queue.replace(snapshot);
    expect(queue.count()).toBe(1);
  });
  it("checks the editor revision inside the write transaction and preserves concurrent mode changes", () => {
    const { queue } = fixture();
    const original = queue.enqueue(input(1)).item;
    const revision = queueTextRevision(original.text);
    queue.update(original.id, { mode: "steer" });
    expect(queue.update(original.id, { text: "new", expectedTextRevision: revision })?.mode).toBe(
      "steer",
    );
    expect(() => queue.update(original.id, { text: "stale", expectedTextRevision: revision }))
      .toThrow(QueueEditConflict);
    expect(queue.text(original.id)).toBe("new");
  });
  it("preserves a future legacy version and rolls back both item and receipt on failure", () => {
    const { root, queue } = fixture();
    const file = join(root, "input-queue.json");
    writeFileSync(file, JSON.stringify({ schemaVersion: 99 }));
    expect(() => queue.enqueue(input(1), identity)).toThrow("unsupported");
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ schemaVersion: 99 });
    expect(queue.lookup(identity.requestId)).toBeUndefined();
    rmSync(file);
    for (let i = 0; i < 12; i++) queue.enqueue(input(i));
    expect(() => queue.enqueue(input(15), identity)).toThrow("full");
    expect(queue.lookup(identity.requestId)).toBeUndefined();
    expect(queue.get()!.items.length).toBe(12);
  });
  it.each([false, true])(
    "rechecks an unlinked SQLite journal during commit (replaced by hard link: %s)",
    replaced => {
      const { root, queue } = fixture();
      const journal = join(root, "input-queue.sqlite-journal");
      const inspect = fs.lstatSync;
      let checks = 0;
      const hook = mock.method(fs, "lstatSync", (...args: Parameters<typeof inspect>) => {
        if (args[0] === journal && ++checks === 1) {
          if (replaced) {
            const other = join(root, "other");
            writeFileSync(other, "untouched");
            fs.linkSync(other, journal);
          }
          return { isFile: (): boolean => true, nlink: 0 };
        }
        return Reflect.apply(inspect, fs, args);
      });
      syncBuiltinESMExports();
      try {
        if (replaced) {
          expect(() => queue.enqueue(input(1))).toThrow("Invalid session database file");
          expect(readFileSync(journal, "utf8")).toBe("untouched");
        } else queue.enqueue(input(1));
        expect(checks).toBe(2);
      } finally {
        hook.mock.restore();
        syncBuiltinESMExports();
      }
      if (!replaced) expect(queue.count()).toBe(1);
    },
  );

  it("serializes independent writers and consumers, including duplicate concurrent admissions", async () => {
    const { queue, root } = fixture();
    const code = `import {SessionInputQueue} from ${
      JSON.stringify(new URL("./SessionInputQueue.ts", import.meta.url).href)
    };
      const queue=new SessionInputQueue(process.argv[1],process.argv[2]);
      const index=Number(process.argv[3]);
      process.once("message", mode=>{
        if(mode==="enqueue") {
          const item=${JSON.stringify(input(0))};
          queue.enqueue({...item,id:"input_"+index});
          queue.enqueue({...item,id:"input_shared"},${JSON.stringify(identity)});
        } else {
          const consumed=[];
          for(let item; (item=queue.take()); ) consumed.push(item.id);
          process.send(consumed);
        }
        process.disconnect();
      }); process.send("ready");`;
    async function run(mode: string) {
      const group = Array.from({ length: 4 }, (_, i) => {
        const child = spawn(process.execPath, [
          "--import",
          new URL("../../../../scripts/testing/register.mjs", import.meta.url).href,
          "--input-type=module",
          "-e",
          code,
          root,
          realId,
          String(i),
        ], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
        const ready = once(child, "message");
        const done = once(child, "exit");
        const consumed: string[] = [];
        child.on("message", msg => {
          if (Array.isArray(msg)) consumed.push(...msg);
        });
        return { child, ready, done, consumed };
      });
      try {
        await Promise.all(group.map(p => p.ready));
        for (const { child } of group) child.send(mode);
        for (const [exit] of await Promise.all(group.map(p => p.done))) expect(exit).toBe(0);
        return group.flatMap(p => p.consumed);
      } finally {
        for (const { child } of group) child.kill();
      }
    }
    await run("enqueue");
    const ids = ["input_0", "input_1", "input_2", "input_3", "input_shared"];
    expect(queue.get()!.items.map(x => x.id).sort()).toEqual(ids);
    expect((await run("consume")).sort()).toEqual(ids);
    expect(queue.lookup(identity.requestId)?.inputId).toBe("input_shared");
  });
  it("upgrades v1 only on commit, preserving images and retry receipts after a failed write", () => {
    const { root, queue } = fixture();
    const db = new DatabaseSync(join(root, "input-queue.sqlite"));
    const original = {
      ...input(1),
      sessionId: realId,
      attachments: [{ type: "image", mediaType: "image/png", data: "legacy-image" }],
    };
    try {
      db.exec(`CREATE TABLE queue_state(id INTEGER PRIMARY KEY,sessionId TEXT,updatedAt TEXT);
        CREATE TABLE queue_items(inputId TEXT PRIMARY KEY, position INTEGER, size INTEGER,payload TEXT, mode TEXT) WITHOUT ROWID;
        CREATE TABLE queue_receipts(requestId TEXT PRIMARY KEY, fingerprint TEXT, inputId TEXT, createdAt TEXT) WITHOUT ROWID;
        PRAGMA user_version=1`);
      db.prepare("INSERT INTO queue_state VALUES(1,?,?)").run(realId, original.createdAt);
      db.prepare("INSERT INTO queue_items VALUES(?,?,?,?,?)").run(
        original.id,
        7,
        original.text.length + 12,
        JSON.stringify(original),
        original.mode,
      );
      db.prepare("INSERT INTO queue_receipts VALUES(?,?,?,?)").run(
        identity.requestId,
        identity.fingerprint,
        original.id,
        original.createdAt,
      );
      const version = () => db.prepare("PRAGMA user_version").get()?.user_version;
      expect(queue.headers()[0].attachmentCount).toBe(1);
      expect(queue.pending("first")).toEqual([original]);
      expect(version()).toBe(1);
      expect(() => queue.enqueue(input(1))).toThrow(/unique/i);
      expect(version()).toBe(1);
      expect(queue.get()?.items).toEqual([original]);
      queue.enqueue({ ...input(2), mode: "steer" });
      expect(version()).toBe(2);
      expect(queue.lookup(identity.requestId)?.inputId).toBe(original.id);
      expect(queue.pending("steer").map(item => item.id)).toEqual(["input_2"]);
      expect(queue.take()).toEqual(original);
      expect(db.prepare("SELECT count(*) AS n FROM queue_images").get()?.n).toBe(0);
      expect(queue.enqueue(input(3), identity).replayed).toBe(true);
      expect(queue.count()).toBe(1);
    } finally {
      db.close();
    }
  });

  it("keeps status and independent steering available without decoding an unrelated image", () => {
    const { root, queue } = fixture();
    const image = {
      type: "image" as const,
      mediaType: "image/png" as const,
      data: "a".repeat(2000000),
    };
    queue.enqueue({ ...input(1), attachments: [image] });
    queue.enqueue({ ...input(2), mode: "steer" });
    const db = new DatabaseSync(join(root, "input-queue.sqlite"));
    try {
      expect(JSON.stringify(queue.headers()).length).toBeLessThan(1000);
      expect(queue.pending("first")[0].attachments[0]).toEqual(image);
      db.exec("UPDATE queue_images SET images='[]'");
      expect(queue.headers()[0].attachmentCount).toBe(1);
      expect(queue.text("input_1")).toBe(input(1).text);
      expect(queue.pending("steer")[0].id).toBe("input_2");
      expect(() => queue.take()).toThrow(/attachments/);
      expect(queue.count()).toBe(2);
      expect(queue.take("steer")?.id).toBe("input_2");
      expect(queue.remove()).toBe(1);
      expect(db.prepare("SELECT count(*) AS n FROM queue_images").get()?.n).toBe(0);
    } finally {
      db.close();
    }
  });

  it("refuses to consume another row or session through a mismatched header", () => {
    const { root, queue } = fixture();
    queue.enqueue(input(1));
    queue.enqueue(input(2));
    const db = new DatabaseSync(join(root, "input-queue.sqlite"));
    try {
      for (
        const patch of [{ id: "input_2" }, { sessionId: "sess_green-oak-456" }, { mode: "steer" }]
      ) {
        const header = { ...input(1), sessionId: realId, attachmentCount: 0, ...patch };
        db.prepare("UPDATE queue_items SET header=? WHERE inputId='input_1'").run(
          JSON.stringify(header),
        );
        expect(() => queue.take()).toThrow(/binding/);
        expect(() => queue.update("input_1", { text: "replace" })).toThrow(/binding/);
        expect(queue.count()).toBe(2);
      }
    } finally {
      db.close();
    }
  });

  it("acknowledges one history batch atomically, rolling back a stale edit without losing earlier items", () => {
    const { queue } = fixture();
    const first = queue.enqueue({ ...input(1), mode: "steer" }, identity).item;
    const second = queue.enqueue({ ...input(2), mode: "steer" }).item;
    queue.update(second.id, { text: "new instruction" });
    expect(() => queue.acknowledge([first, second])).toThrow(QueueEditConflict);
    expect(queue.headers().map(item => item.id)).toEqual([first.id, second.id]);
    const current = queue.pending("steer");
    expect(queue.acknowledge(current)).toEqual(current);
    expect(queue.acknowledge(current)).toEqual([]);
    expect(queue.count()).toBe(0);
    expect(queue.lookup(identity.requestId)?.inputId).toBe(first.id);
  });

  it("rejects a future database version without changing the queue", () => {
    const { queue, root } = fixture();
    queue.enqueue(input(1), identity);
    const db = new DatabaseSync(join(root, "input-queue.sqlite"));
    try {
      db.exec("PRAGMA user_version=3");
    } finally {
      db.close();
    }
    expect(() => queue.remove()).toThrow("Unsupported");
    expect(() => queue.lookup(identity.requestId)).toThrow("Unsupported");
  });

  it("retiring an absent ID never revives a delayed packet after restart", () => {
    const { root, queue } = fixture();
    expect(queue.settle(identity).inputId).toBeNull();
    const reopened = new SessionInputQueue(root, realId);
    expect(() => reopened.enqueue(input(1), identity)).toThrow("retired");
    expect(reopened.get()).toBeUndefined();
    expect(reopened.enqueue(input(2), { ...identity, requestId: "fresh_request" }).replayed).toBe(
      false,
    );
  });
  it("keeps the accepted item and its receipt through an abrupt host exit before acknowledgement", () => {
    const { root, queue } = fixture();
    const code = `import { queueTextRevision, QueueEditConflict, SessionInputQueue } from ${
      JSON.stringify(new URL("./SessionInputQueue.ts", import.meta.url).href)
    };
      const queue=new SessionInputQueue(process.argv[1],process.argv[2]);
      queue.enqueue(${JSON.stringify(input(9))}, ${JSON.stringify(identity)});
      process.kill(process.pid,"SIGKILL");`;
    const child = spawnSync(process.execPath, [
      "--import",
      new URL("../../../../scripts/testing/register.mjs", import.meta.url).href,
      "--input-type=module",
      "-e",
      code,
      root,
      realId,
    ]);
    expect(child.status).not.toBe(0);
    expect(queue.lookup(identity.requestId)?.inputId).toBe("input_9");
    expect(queue.get()?.items.map(item => item.id)).toEqual(["input_9"]);
    queue.replace({ ...queue.get(), items: [] });
    expect(queue.enqueue(input(9), identity).replayed).toBe(true);
    expect(queue.get()!.items).toEqual([]);
  });
});

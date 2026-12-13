import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { SessionStore, TurnReceiptStore } from "@cobun-oven/session";
import { WorkflowStore } from "../workflows/WorkflowStore.js";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "../../../../../scripts/testing/support.mjs";
import {
  createProjectBackup,
  readProjectBackup,
  restoreProjectBackup,
  writeProjectBackup,
} from "./ProjectBackup.js";

describe("ProjectBackup", () => {
  let source: string;
  let destination: string;

  beforeEach(() => {
    source = mkdtempSync(join(tmpdir(), "cobun-backup-source-"));
    destination = mkdtempSync(join(tmpdir(), "cobun-backup-target-"));
    mkdirSync(join(source, ".cobun", "sessions", "session-1"), {
      recursive: true,
    });
    mkdirSync(join(source, ".cobun", "cache-slabs"), { recursive: true });
    writeFileSync(
      join(source, ".cobun", "sessions", "session-1", "session.json"),
      '{"id":"session-1"}',
    );
    writeFileSync(join(source, ".cobun", "memory.json"), '{"facts":[]}');
    writeFileSync(join(source, ".cobun", "symbols.json"), "generated");
    writeFileSync(join(source, ".cobun", "cache-slabs", "cache.json"), "x");
  });

  afterEach(() => {
    rmSync(source, { recursive: true, force: true });
    rmSync(destination, { recursive: true, force: true });
  });

  it("exports durable project data and excludes regenerable caches", async () => {
    mkdirSync(join(source, ".cobun", ".restore-interrupted"));
    writeFileSync(
      join(source, ".cobun", ".restore-interrupted", "previous.json"),
      "recovery-only",
    );
    mkdirSync(join(source, ".cobun", "index-generations"));
    writeFileSync(join(source, ".cobun", "index-generations", "fixture"), "generated");
    for (const file of [
      "index-current",
      "index-writer.sqlite",
      "index-embeddings.sqlite",
      "index-embeddings.sqlite-journal",
      "secrets.json",
      "secrets.json.bak",
      "master.key",
      "embedding_cache.json",
    ]) {
      writeFileSync(join(source, ".cobun", file), "fixture contents");
    }
    mkdirSync(join(source, ".cobun", "sessions", ".ownership"));
    writeFileSync(join(source, ".cobun", "sessions", ".ownership", "session.sqlite"), "lock");
    const bundle = await createProjectBackup(source);
    expect(bundle.files.map((file) => file.path)).toEqual([
      "memory.json",
      "sessions/session-1/session.json",
    ]);
    expect(JSON.stringify(bundle)).not.toContain("generated");
    expect(JSON.stringify(bundle)).not.toContain("recovery-only");
  });

  it("imports durable files from older bundles while leaving credentials and runtime files out", async () => {
    const bundle = await createProjectBackup(source);
    bundle.files.push({ ...bundle.files[0], path: "secrets.json" });
    bundle.files.push({ ...bundle.files[0], path: "sessions/.ownership/session.sqlite" });

    const result = restoreProjectBackup(destination, bundle, { force: true });
    expect(result.restored).toHaveLength(2);
    expect(result.excluded).toEqual(["secrets.json", "sessions/.ownership/session.sqlite"]);
    expect(existsSync(join(destination, ".cobun", "secrets.json"))).toBe(false);
  });

  it("keeps an existing archive if the replacement payload fails its integrity check", async () => {
    const output = join(destination, "export.json");
    const saved = await createProjectBackup(source);
    writeProjectBackup(output, saved);
    const broken = structuredClone(saved);
    broken.files[0].sha256 = "0".repeat(64);
    expect(() => writeProjectBackup(output, broken)).toThrow(/integrity check/);
    expect(readProjectBackup(output)).toEqual(saved);
    expect(readdirSync(destination)).toEqual(["export.json"]);
  });

  it("writes, validates, and restores a portable bundle", async () => {
    const backupPath = join(source, "project.cobun-backup.json");
    writeProjectBackup(backupPath, await createProjectBackup(source));
    const result = restoreProjectBackup(
      destination,
      readProjectBackup(backupPath),
    );

    expect(result.restored).toHaveLength(2);
    expect(
      readFileSync(
        join(destination, ".cobun", "sessions", "session-1", "session.json"),
        "utf8",
      ),
    ).toContain("session-1");
    expect(existsSync(join(destination, ".cobun", "symbols.json"))).toBe(false);
  });

  it("rejects tampered content before writing", async () => {
    const bundle = await createProjectBackup(source);
    bundle.files[0]!.content = Buffer.from("tampered").toString("base64");
    expect(() => restoreProjectBackup(destination, bundle)).toThrow(
      /integrity check failed/i,
    );
    expect(existsSync(join(destination, ".cobun"))).toBe(false);
  });

  it("refuses existing files unless force is explicit", async () => {
    const bundle = await createProjectBackup(source);
    mkdirSync(join(destination, ".cobun"), { recursive: true });
    writeFileSync(join(destination, ".cobun", "memory.json"), "keep");

    expect(() => restoreProjectBackup(destination, bundle)).toThrow(/--force/);
    expect(
      readFileSync(join(destination, ".cobun", "memory.json"), "utf8"),
    ).toBe("keep");

    const result = restoreProjectBackup(destination, bundle, { force: true });
    expect(result.conflicts).toEqual(["memory.json"]);
    expect(
      readFileSync(join(destination, ".cobun", "memory.json"), "utf8"),
    ).toBe('{"facts":[]}');
    expect(
      readdirSync(join(destination, ".cobun")).some((name) => name.startsWith(".restore-")),
    ).toBe(false);
  });

  it("preflights every target before a multi-file restore writes anything", async () => {
    const bundle = await createProjectBackup(source);
    const blockedTarget = join(
      destination,
      ".cobun",
      "sessions",
      "session-1",
      "session.json",
    );
    mkdirSync(blockedTarget, { recursive: true });

    expect(() => restoreProjectBackup(destination, bundle, { force: true })).toThrow(
      /regular, non-symlink file/,
    );
    expect(existsSync(join(destination, ".cobun", "memory.json"))).toBe(false);
  });

  it("restores one session revision without replaying journals or queued inputs from the destination", async () => {
    const sourceStore = new SessionStore(source, ".cobun/history");
    const session = sourceStore.createSession("fixture", "fixture-model");
    const message = (id: string) => ({
      id,
      role: "user" as const,
      createdAt: session.createdAt,
      content: [{ type: "text" as const, text: id }],
    });
    const archived = {
      ...message("archived"),
      content: [
        ...message("archived").content,
        {
          type: "image" as const,
          mediaType: "image/png" as const,
          data: "iVBORw0KGgo=",
          name: "archived.png",
        },
      ],
    };
    sourceStore.saveHistory(session.id, [archived]);
    const bundle = await createProjectBackup(source);
    restoreProjectBackup(destination, bundle);
    const writer = new SessionStore(destination, ".cobun/history");
    for (const id of ["first", "second", "third"]) writer.saveHistory(session.id, [message(id)]);
    const turns = new TurnReceiptStore(destination, ".cobun/history", session.id);
    const live = turns.claim("newer_turn", "a".repeat(64), () => true);
    if (live.kind !== "accepted") throw Error("Expected fixture admission");
    live.finish("completed");
    const dir = join(destination, ".cobun", "history", session.id);
    expect(existsSync(join(dir, "history.jsonl"))).toBe(true);
    const queue = writer.inputQueue(session.id);
    queue.enqueue({
      id: "input_newer",
      mode: "follow_up",
      source: "web",
      text: "newer queued work",
      attachments: [],
      createdAt: session.createdAt,
    });
    expect(queue.count()).toBe(1);
    writeFileSync(join(dir, "user-note.txt"), "keep");
    const restored = restoreProjectBackup(destination, bundle, { force: true });
    expect(new SessionStore(destination, ".cobun/history").getHistory(session.id)).toEqual([
      archived,
    ]);
    expect(turns.lookup()).toBeUndefined();
    expect(queue.count()).toBe(0);
    expect(readFileSync(join(dir, "user-note.txt"), "utf8")).toBe("keep");
    expect(restored.removed).toEqual(expect.arrayContaining([
      `history/${session.id}/history.jsonl`,
      `history/${session.id}/turns/receipts.sqlite`,
    ]));
  });

  it("refuses to restore an open session before replacing any files", async () => {
    const store = new SessionStore(destination, ".cobun/history");
    const session = store.createSession("fixture", "fixture-model");
    const bundle = await createProjectBackup(source);
    bundle.files.push({ ...bundle.files[0], path: `history/${session.id}/session.json` });
    store.ownership.claimSession(session.id);
    try {
      expect(() => restoreProjectBackup(destination, bundle, {
        force: true,
        sessionPath: ".cobun/other-history",
      })).toThrow(/already open/);
      expect(existsSync(join(destination, ".cobun", "memory.json"))).toBe(false);
      expect(store.getSession(session.id)).toBeDefined();
    } finally {
      store.ownership.releaseSession(session.id);
    }
  });

  it("protects embedded web receipts in a custom root even when the restoring host uses defaults", async () => {
    const turns = (project: string) =>
      new TurnReceiptStore(project, ".cobun/Old History", "embedded");
    const saved = turns(source).claim("saved_turn", "a".repeat(64), () => true);
    if (saved.kind !== "accepted") throw Error("Expected fixture admission");
    saved.finish("completed");
    const bundle = await createProjectBackup(source);
    const active = turns(destination).claim("live_turn", "b".repeat(64), () => true);
    if (active.kind !== "accepted") throw Error("Expected fixture admission");
    try {
      expect(() => restoreProjectBackup(destination, bundle, { force: true })).toThrow(
        /web turn is active/,
      );
      expect(turns(destination).lookup("live_turn")?.status).toBe("running");
      expect(existsSync(join(destination, ".cobun", "memory.json"))).toBe(false);
    } finally {
      active.finish("completed");
    }
    restoreProjectBackup(destination, bundle, { force: true });
    expect(turns(destination).lookup("saved_turn")?.status).toBe("completed");
  });

  it("preserves a live workflow and every other destination during a forced restore", async () => {
    const id = "wf_00000000-0000-4000-8000-000000000001";
    const path = (project: string) => join(project, ".cobun", "workflow-runs", id + ".json");
    mkdirSync(join(source, ".cobun", "workflow-runs"));
    writeFileSync(path(source), "archived record");
    const bundle = await createProjectBackup(source);
    const release = new WorkflowStore(destination).acquireRun(id, false);
    try {
      writeFileSync(path(destination), "active record");
      expect(() => restoreProjectBackup(destination, bundle, { force: true })).toThrow(
        /workflow owner/i,
      );
      expect(readFileSync(path(destination), "utf8")).toBe("active record");
      expect(existsSync(join(destination, ".cobun", "memory.json"))).toBe(false);
    } finally {
      release();
    }
    restoreProjectBackup(destination, bundle, { force: true });
    expect(readFileSync(path(destination), "utf8")).toBe("archived record");
  });

  it("rejects traversal paths even if the object bypasses TypeScript", async () => {
    const bundle = await createProjectBackup(source);
    bundle.files[0]!.path = "../outside.json";
    expect(() => restoreProjectBackup(destination, bundle)).toThrow(
      /unsafe backup path/i,
    );
  });

  it.each(["sessions/CON.txt", "sessions/report:stream", "sessions/name. "])(
    "rejects a nonportable backup path %s on every platform",
    async (path) => {
      const bundle = await createProjectBackup(source);
      bundle.files[0]!.path = path;
      expect(() => restoreProjectBackup(destination, bundle)).toThrow(/unsafe backup path/i);
      expect(existsSync(join(destination, ".cobun"))).toBe(false);
    },
  );

  it("rejects oversized source and serialized backup files before loading", async () => {
    const sourcePath = join(source, ".cobun", "too-large.bin");
    writeFileSync(sourcePath, "");
    truncateSync(sourcePath, 64 * 1024 * 1024 + 1);
    await expect(createProjectBackup(source)).rejects.toThrow(/exceeds/i);

    const serializedPath = join(source, "oversized.cobun-backup.json");
    writeFileSync(serializedPath, "");
    truncateSync(serializedPath, 96 * 1024 * 1024 + 1);
    expect(() => readProjectBackup(serializedPath)).toThrow(/limit/i);
  });

  it("bounds pathological backup directory depth", async () => {
    let directory = join(source, ".cobun", "deep");
    mkdirSync(directory);
    for (let depth = 0; depth < 65; depth += 1) {
      directory = join(directory, "nested");
      mkdirSync(directory);
    }

    await expect(createProjectBackup(source)).rejects.toThrow(/directory levels/i);
  });

  it.runIf(process.platform !== "win32")(
    "refuses restore through an existing symbolic-link directory",
    async () => {
      mkdirSync(join(destination, ".cobun"), { recursive: true });
      const external = mkdtempSync(join(tmpdir(), "cobun-backup-external-"));
      try {
        symlinkSync(external, join(destination, ".cobun", "sessions"), "dir");
        const bundle = await createProjectBackup(source);
        expect(() => restoreProjectBackup(destination, bundle)).toThrow(
          /symbolic link/i,
        );
      } finally {
        rmSync(external, { recursive: true, force: true });
      }
    },
  );

  it.runIf(process.platform !== "win32")("refuses a linked backup source root", async () => {
    symlinkSync(join(source, ".cobun"), join(destination, ".cobun"), "dir");
    await expect(createProjectBackup(destination)).rejects.toThrow(/symbolic link/i);
  });
});

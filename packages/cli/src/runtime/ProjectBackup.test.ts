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
import { SessionStore } from "@cobun-oven/session";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "../../../../scripts/testing/support.mjs";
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

  it("exports durable project data and excludes regenerable caches", () => {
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
      "secrets.json",
      "secrets.json.bak",
      "master.key",
      "embedding_cache.json",
    ]) {
      writeFileSync(join(source, ".cobun", file), "fixture contents");
    }
    mkdirSync(join(source, ".cobun", "sessions", ".ownership"));
    writeFileSync(join(source, ".cobun", "sessions", ".ownership", "session.sqlite"), "lock");
    const bundle = createProjectBackup(source);
    expect(bundle.files.map((file) => file.path)).toEqual([
      "memory.json",
      "sessions/session-1/session.json",
    ]);
    expect(JSON.stringify(bundle)).not.toContain("generated");
    expect(JSON.stringify(bundle)).not.toContain("recovery-only");
  });

  it("imports durable files from older bundles while leaving credentials and runtime files out", () => {
    const bundle = createProjectBackup(source);
    bundle.files.push({ ...bundle.files[0], path: "secrets.json" });
    bundle.files.push({ ...bundle.files[0], path: "sessions/.ownership/session.sqlite" });

    const result = restoreProjectBackup(destination, bundle, { force: true });
    expect(result.restored).toHaveLength(2);
    expect(result.excluded).toEqual(["secrets.json", "sessions/.ownership/session.sqlite"]);
    expect(existsSync(join(destination, ".cobun", "secrets.json"))).toBe(false);
  });

  it("writes, validates, and restores a portable bundle", () => {
    const backupPath = join(source, "project.cobun-backup.json");
    writeProjectBackup(backupPath, createProjectBackup(source));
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

  it("rejects tampered content before writing", () => {
    const bundle = createProjectBackup(source);
    bundle.files[0]!.content = Buffer.from("tampered").toString("base64");
    expect(() => restoreProjectBackup(destination, bundle)).toThrow(
      /integrity check failed/i,
    );
    expect(existsSync(join(destination, ".cobun"))).toBe(false);
  });

  it("refuses existing files unless force is explicit", () => {
    const bundle = createProjectBackup(source);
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

  it("preflights every target before a multi-file restore writes anything", () => {
    const bundle = createProjectBackup(source);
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

  it("refuses to restore an open session before replacing any files", () => {
    const store = new SessionStore(destination, ".cobun/history");
    const session = store.createSession("fixture", "fixture-model");
    const bundle = createProjectBackup(source);
    bundle.files.push({ ...bundle.files[0], path: `history/${session.id}/session.json` });
    store.ownership.claimSession(session.id);
    try {
      expect(() => restoreProjectBackup(destination, bundle, {
        force: true,
        sessionPath: ".cobun/history",
      })).toThrow(/already open/);
      expect(existsSync(join(destination, ".cobun", "memory.json"))).toBe(false);
      expect(store.getSession(session.id)).toBeDefined();
    } finally {
      store.ownership.releaseSession(session.id);
    }
  });

  it("rejects traversal paths even if the object bypasses TypeScript", () => {
    const bundle = createProjectBackup(source);
    bundle.files[0]!.path = "../outside.json";
    expect(() => restoreProjectBackup(destination, bundle)).toThrow(
      /unsafe backup path/i,
    );
  });

  it.each(["sessions/CON.txt", "sessions/report:stream", "sessions/name. "])(
    "rejects a nonportable backup path %s on every platform",
    (path) => {
      const bundle = createProjectBackup(source);
      bundle.files[0]!.path = path;
      expect(() => restoreProjectBackup(destination, bundle)).toThrow(/unsafe backup path/i);
      expect(existsSync(join(destination, ".cobun"))).toBe(false);
    },
  );

  it("rejects oversized source and serialized backup files before loading", () => {
    const sourcePath = join(source, ".cobun", "too-large.bin");
    writeFileSync(sourcePath, "");
    truncateSync(sourcePath, 64 * 1024 * 1024 + 1);
    expect(() => createProjectBackup(source)).toThrow(/exceeds/i);

    const serializedPath = join(source, "oversized.cobun-backup.json");
    writeFileSync(serializedPath, "");
    truncateSync(serializedPath, 96 * 1024 * 1024 + 1);
    expect(() => readProjectBackup(serializedPath)).toThrow(/limit/i);
  });

  it("bounds pathological backup directory depth", () => {
    let directory = join(source, ".cobun", "deep");
    mkdirSync(directory);
    for (let depth = 0; depth < 65; depth += 1) {
      directory = join(directory, "nested");
      mkdirSync(directory);
    }

    expect(() => createProjectBackup(source)).toThrow(/directory levels/i);
  });

  it.runIf(process.platform !== "win32")(
    "refuses restore through an existing symbolic-link directory",
    () => {
      mkdirSync(join(destination, ".cobun"), { recursive: true });
      const external = mkdtempSync(join(tmpdir(), "cobun-backup-external-"));
      try {
        symlinkSync(external, join(destination, ".cobun", "sessions"), "dir");
        expect(() => restoreProjectBackup(destination, createProjectBackup(source))).toThrow(
          /symbolic link/i,
        );
      } finally {
        rmSync(external, { recursive: true, force: true });
      }
    },
  );

  it.runIf(process.platform !== "win32")("refuses a linked backup source root", () => {
    symlinkSync(join(source, ".cobun"), join(destination, ".cobun"), "dir");
    expect(() => createProjectBackup(destination)).toThrow(/symbolic link/i);
  });
});

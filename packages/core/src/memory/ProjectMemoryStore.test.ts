import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "../../../../scripts/testing/support.mjs";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { tryAcquireLocalWriterLock } from "@cobun-oven/shared";
import { parseProjectMemory, ProjectMemoryStore } from "./ProjectMemoryStore.js";

describe("ProjectMemoryStore", () => {
  let cwd: string;

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), "cobun-memory-"));
  });
  afterEach(() => rmSync(cwd, { recursive: true, force: true }));

  it("corrects by key without resurrecting old or expired instructions", () => {
    const store = new ProjectMemoryStore(cwd);
    const first = store.set("decision", "平台", "Use old-target");
    const next = store.set("temporary", "平台", "Use new-target", "1h");
    expect(next.id).toBe(first.id);
    expect(store.read().entries).toEqual([next]);
    const file = join(cwd, ".cobun/memory.json");
    expect(readFileSync(file + ".bak", "utf8")).not.toContain("old-target");
    writeFileSync(
      file,
      JSON.stringify({
        ...store.read(),
        entries: [{ ...next, expiresAt: new Date(0).toISOString() }],
      }),
    );
    expect(store.read().entries).toEqual([]);
    expect(() => store.set("temporary", "platform", "x", "31d")).toThrow();
    expect(() => store.set("decision", "platform", "x", "1m")).toThrow();
    expect(() => store.set("fact", "../x", "x")).toThrow();
    expect(store.set("preference", "cli", "secret=abcdef").text).not.toContain("abcdef");
  });

  it("remembers only bounded verified outcomes, retiring after a clean delivery", () => {
    const store = new ProjectMemoryStore(cwd);
    const files = ["private/name.ts"];
    store.recordVerification(files, true);
    expect(store.needsRegressionReview(files)).toBe(true);
    expect(store.needsRegressionReview(["unrelated.ts"])).toBe(false);
    expect(JSON.stringify(store.read())).not.toContain(files[0]);
    store.setEnabled(false);
    expect(store.needsRegressionReview(files)).toBe(false);
    store.recordVerification(files, false);
    store.setEnabled(true);
    expect(store.needsRegressionReview(files)).toBe(true);
    store.recordVerification(files, false);
    expect(store.needsRegressionReview(files)).toBe(false);
    store.clear();
    expect(store.read().history).toBeUndefined();
  });

  it("does not write during construction and persists explicit memories", () => {
    const store = new ProjectMemoryStore(cwd);
    expect(existsSync(join(cwd, ".cobun"))).toBe(false);
    const entry = store.add("Use pnpm for this project");
    expect(store.read().entries).toEqual([entry]);
  });

  it("defers canonical filesystem access until explicit initialization", () => {
    const missingRoot = join(cwd, "missing-root");
    const store = new ProjectMemoryStore(missingRoot);

    expect(() => store.initialize()).toThrow("Unable to resolve safe path");
    expect(existsSync(missingRoot)).toBe(false);
  });

  it("redacts credentials before persistence and supports review deletion", () => {
    const store = new ProjectMemoryStore(cwd);
    const entry = store.add("API_KEY=sk-12345678901234567890 use staging");
    const raw = readFileSync(join(cwd, ".cobun", "memory.json"), "utf8");
    expect(raw).not.toContain("sk-12345678901234567890");
    expect(store.remove(entry.id)).toBe(true);
    expect(store.read().entries).toHaveLength(0);
  });

  it("keeps stable entries and rejects conflicting edits from another session", () => {
    const first = new ProjectMemoryStore(cwd);
    const second = new ProjectMemoryStore(cwd);
    const rule = first.add("Use npm");
    expect(second.add(" Use   npm ")).toEqual(rule);
    const other = second.add("Run tests");
    expect(first.edit(rule.id, "Use pnpm", rule.text)).toBe(true);
    expect(second.edit(rule.id, "Use yarn", rule.text)).toBe(false);
    expect(second.edit(rule.id, other.text)).toBe(false);
    const [edited, last] = second.read().entries;
    expect(edited.id).toBe(rule.id);
    expect(edited.text).toBe("Use pnpm");
    expect(last).toEqual(other);
  });

  it("never restores old, removed or disabled rules after primary corruption", () => {
    const store = new ProjectMemoryStore(cwd);
    const file = join(cwd, ".cobun", "memory.json");
    const a = store.add("obsolete");
    store.add("keep this");
    expect(store.edit(a.id, "use staging password=privateValue123")).toBe(true);
    for (const path of [file, file + ".bak"]) {
      const raw = readFileSync(path, "utf8");
      expect(raw).not.toContain("obsolete");
      expect(raw).not.toContain("privateValue123");
    }
    writeFileSync(file, "{");
    expect(store.read().entries[0].text).toContain("use staging");
    store.remove(a.id);
    writeFileSync(file, "{");
    expect(store.read().entries.map(e => e.text)).toEqual(["keep this"]);
    store.setEnabled(false);
    writeFileSync(file, "{");
    expect(store.read().enabled).toBe(false);
    store.clear();
    writeFileSync(file, "{");
    expect(store.read().entries).toEqual([]);
    expect(store.read().enabled).toBe(false);
  });

  it("refuses a contended write and retries against the latest state", () => {
    const store = new ProjectMemoryStore(cwd);
    store.add("original");
    const release = tryAcquireLocalWriterLock(join(cwd, ".cobun", "memory.json.lock"));
    if (!release) throw Error("Failed to acquire fixture lock");
    try {
      expect(() => store.add("retry")).toThrow(/being updated/);
    } finally {
      release();
    }
    store.add("retry");
    expect(store.read().entries.map(e => e.text)).toEqual(["original", "retry"]);
  });

  it("preserves the last known-good backup when the primary is corrupt", () => {
    const store = new ProjectMemoryStore(cwd);
    const first = store.add("first preference");
    store.add("second preference");
    const memoryPath = join(cwd, ".cobun", "memory.json");
    const backupPath = `${memoryPath}.bak`;
    expect(JSON.parse(readFileSync(backupPath, "utf8")).entries).toEqual([
      first,
    ]);

    writeFileSync(memoryPath, "{corrupt", "utf8");
    expect(store.read().entries).toEqual([first]);
    expect(() => store.add("recovered preference")).not.toThrow();
    expect(JSON.parse(readFileSync(backupPath, "utf8")).entries).toEqual([
      first,
    ]);
  });

  it("migrates pre-versioned memory and rejects future schema versions", () => {
    const legacy = {
      enabled: true,
      entries: [],
      updatedAt: new Date(0).toISOString(),
    };
    expect(parseProjectMemory(legacy)).toEqual({
      ...legacy,
      schemaVersion: 1,
    });
    expect(legacy).not.toHaveProperty("schemaVersion");
    expect(() => parseProjectMemory({ ...legacy, schemaVersion: 2 })).toThrow(
      /newer than supported/,
    );
  });

  it("fails closed instead of overwriting future-version memory", () => {
    const memoryPath = join(cwd, ".cobun", "memory.json");
    mkdirSync(join(cwd, ".cobun"));
    writeFileSync(
      memoryPath,
      JSON.stringify({
        schemaVersion: 2,
        enabled: true,
        entries: [],
        updatedAt: new Date().toISOString(),
      }),
      "utf8",
    );

    const store = new ProjectMemoryStore(cwd);
    expect(() => store.read()).toThrow(/newer than supported/);
    expect(() => store.add("must not overwrite")).toThrow(
      /newer than supported/,
    );
    expect(readFileSync(memoryPath, "utf8")).toContain('"schemaVersion":2');
  });
});

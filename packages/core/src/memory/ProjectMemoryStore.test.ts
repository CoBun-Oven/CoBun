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
import { parseProjectMemory, ProjectMemoryStore } from "./ProjectMemoryStore.js";

describe("ProjectMemoryStore", () => {
  let cwd: string;

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), "orbit-memory-"));
  });
  afterEach(() => rmSync(cwd, { recursive: true, force: true }));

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

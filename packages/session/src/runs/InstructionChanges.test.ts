import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import { InstructionChanges } from "./InstructionChanges.js";

describe("instruction changes", () => {
  it("migrates old paths transactionally and retains the first digest across reopens", () => {
    const directory = mkdtempSync(join(tmpdir(), "cobun-changes-"));
    try {
      const db = new DatabaseSync(join(directory, "instruction-changes.sqlite"));
      try {
        db.exec(
          "CREATE TABLE binding(session TEXT NOT NULL); INSERT INTO binding VALUES ('one'); CREATE TABLE changes(instruction TEXT NOT NULL, path TEXT NOT NULL, UNIQUE(instruction,path)); INSERT INTO changes VALUES ('a','old'); PRAGMA user_version=1",
        );
      } finally {
        db.close();
      }
      const store = new InstructionChanges(directory, "one");
      expect(store.read("a")).toEqual(["old"]);
      expect(() => store.record("a", ["uncommitted", "bad"], new Map([["bad", "invalid"]])))
        .toThrow();
      store.record("a", ["file"], new Map([["file", "a".repeat(64)]]));
      store.record("a", ["file"], new Map([["file", "b".repeat(64)]]));
      const reopened = new InstructionChanges(directory, "one");
      expect(reopened.readEvidence("a")).toEqual({
        paths: ["old", "file"],
        originals: new Map([["file", "a".repeat(64)]]),
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("persists distinct instructions, empty evidence, and atomic multi-file updates across opens", () => {
    const directory = mkdtempSync(join(tmpdir(), "cobun-instruction-changes-"));
    try {
      const first = new InstructionChanges(directory, "one");
      expect(first.read("a")).toBeUndefined();
      expect(readdirSync(directory)).toEqual([]);
      first.record("a", ["a.txt", "b.txt", "a.txt"]);
      first.record("b", []);
      expect(() => first.record("a", ["other.txt", "../outside.txt"])).toThrow();
      const reopened = new InstructionChanges(directory, "one");
      expect(reopened.read("a")).toEqual(["a.txt", "b.txt"]);
      expect(reopened.read("b")).toEqual([]);
      expect(reopened.read("c")).toBeUndefined();
      expect(() => new InstructionChanges(directory, "two").read("a")).toThrow(/identity/);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

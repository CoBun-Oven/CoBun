import { mkdtempSync, writeFileSync, rmSync, renameSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import {
  afterEach,
  describe,
  expect,
  it,
  mockTools as vi,
} from "../../../../scripts/testing/support.mjs";
import { SessionHistoryCache } from "./SessionHistoryCache.js";
import type { StoredHistoryMessage } from "../types.js";

const roots: string[] = [];
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "cobun-history-cache-"));
  roots.push(root);
  const snapshot = join(root, "history.json");
  const journal = join(root, "history.jsonl");
  writeFileSync(snapshot, "[]");
  const history: StoredHistoryMessage[] = [
    {
      id: "msg",
      role: "user",
      content: [{ type: "text", text: "original" }],
      createdAt: new Date().toISOString(),
    },
  ];
  const load = vi.fn(() => structuredClone(history));
  return { snapshot, journal, history, load };
}
describe("bounded session history cache", () => {
  afterEach(() => {
    for (const root of roots.splice(0))
      rmSync(root, { recursive: true, force: true });
  });
  it("reuses an unchanged disk generation without exposing mutable cache state", () => {
    const { snapshot, journal, load } = fixture();
    const cache = new SessionHistoryCache();
    const first = cache.read(snapshot, journal, load);
    first[0].content = [];
    expect(cache.read(snapshot, journal, load)[0].content).toHaveLength(1);
    expect(load).toHaveBeenCalledOnce();
  });
  it("invalidates on external journal writes and atomic snapshot replacement", () => {
    const { snapshot, journal, load } = fixture();
    const cache = new SessionHistoryCache();
    cache.read(snapshot, journal, load);
    writeFileSync(journal, "new generation");
    cache.read(snapshot, journal, load);
    writeFileSync(`${snapshot}.tmp`, "replacement");
    renameSync(`${snapshot}.tmp`, snapshot);
    cache.read(snapshot, journal, load);
    expect(load).toHaveBeenCalledTimes(3);
  });
  it("repeats a read crossing a checkpoint rotation and returns only a consistent generation", () => {
    const { snapshot, journal } = fixture();
    const cache = new SessionHistoryCache<string>();
    let reads = 0;
    const load = () => {
      if (++reads === 1) {
        writeFileSync(journal, "new generation");
        return ["mixed"];
      }
      return ["current"];
    };
    expect(cache.read(snapshot, journal, load)).toEqual(["current"]);
    expect(cache.read(snapshot, journal, load)).toEqual(["current"]);
    expect(reads).toBe(2);
    const changing = new SessionHistoryCache<string>();
    expect(() => changing.read(snapshot, journal, () => {
      writeFileSync(journal, "x".repeat(++reads));
      return ["mixed"];
    })).toThrow("changed repeatedly");
  });
  it("does not replay the journal after a successfully committed save", () => {
    const { snapshot, journal, history, load } = fixture();
    const cache = new SessionHistoryCache();
    cache.committed(snapshot, journal, history);
    expect(cache.read(snapshot, journal, load)).toEqual(history);
    expect(load).not.toHaveBeenCalled();
  });
  it("retains a bounded page of an oversized generation and refreshes it on replacement", () => {
    const { snapshot, journal } = fixture();
    const rows = Array.from({ length: 150 }, (_, i) => "row-" + i);
    const load = vi.fn(() => [...rows]);
    const cache = new SessionHistoryCache<string>(128, 1, 5);
    cache.read(snapshot, journal, load);
    expect(cache.read(snapshot, journal, load, [149])).toEqual(["row-149"]);
    expect(load).toHaveBeenCalledOnce();
    expect(cache.read(snapshot, journal, load, [5, 1])).toEqual(["row-5", "row-1"]);
    expect(cache.read(snapshot, journal, load, [1])).toEqual(["row-1"]);
    expect(load).toHaveBeenCalledTimes(2);
    rows[1] = "changed";
    writeFileSync(journal, "updated");
    expect(cache.read(snapshot, journal, load, [1])).toEqual(["changed"]);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it("bounds retained history and evicts least-recently-used sessions", () => {
    const first = fixture();
    const second = fixture();
    const cache = new SessionHistoryCache(1024, 1);
    cache.read(first.snapshot, first.journal, first.load);
    cache.read(second.snapshot, second.journal, second.load);
    cache.read(first.snapshot, first.journal, first.load);
    expect(first.load).toHaveBeenCalledTimes(2);
    const tiny = new SessionHistoryCache(1);
    tiny.read(second.snapshot, second.journal, second.load);
    tiny.read(second.snapshot, second.journal, second.load);
    expect(second.load).toHaveBeenCalledTimes(3);
  });
});

import { mkdtempSync, promises as fs, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect, mockTools as vi } from "../../../../scripts/testing/support.mjs";
import { clearRetrievalCache, saveRetrievalCache } from "./RetrievalCacheFile.js";

it("commits snapshots in request order and lets clear supersede a blocked writer", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "retrieval-cache-"));
  const file = join(cwd, "index.json");
  const rename = fs.rename;
  let start!: () => void;
  const started = new Promise<void>(resolve => {
    start = resolve;
  });
  let release!: () => void;
  const barrier = new Promise<void>(resolve => {
    release = resolve;
  });
  const blocked = vi.spyOn(fs, "rename").mockImplementationOnce(async (from, to) => {
    start();
    await barrier;
    return rename(from, to);
  });
  try {
    const data = { generation: 1 };
    const first = saveRetrievalCache(file, data, 100);
    await started;
    data.generation = 2;
    const second = saveRetrievalCache(file, data, 100);
    data.generation = 3;
    const remove = clearRetrievalCache(file);
    release();
    await Promise.all([first, second, remove]);
    expect(await fs.readdir(cwd)).toEqual([]);
    const saved = saveRetrievalCache(file, data, 100);
    data.generation++;
    await saved;
    await expect(saveRetrievalCache(file, data, 1)).rejects.toThrow("exceeds");
    expect(JSON.parse(await fs.readFile(file, "utf8"))).toEqual({ generation: 3 });
  } finally {
    release();
    blocked.mockRestore();
    rmSync(cwd, { recursive: true, force: true });
  }
});

import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "../../../../scripts/testing/support.mjs";
import { allowedFiles, readLocal } from "./WorkspaceFileAccess.js";

it("shares nested file exclusions and rejects outside, linked or oversized reads", async () => {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), "cb-file-access-")));
  try {
    const root = join(home, "project");
    mkdirSync(join(root, "demo"), { recursive: true });
    writeFileSync(join(root, ".gitignore"), "out/");
    writeFileSync(join(root, "demo", ".gitignore"), "*.txt\n!ok.txt");
    writeFileSync(join(root, "demo", "ok.txt"), "test");
    writeFileSync(join(home, "outside.txt"), "local");
    linkSync(join(home, "outside.txt"), join(root, "linked.txt"));
    expect(
      await allowedFiles(root, [
        "demo/ok.txt",
        "demo/local.txt",
        "out/ignored.js",
        "credentials.json",
        "../outside.txt",
      ]),
    ).toEqual(["demo/ok.txt"]);
    expect((await readLocal(root, "demo/ok.txt", 4)).toString()).toBe("test");
    await expect(readLocal(root, "demo/ok.txt", 3)).rejects.toThrow();
    await expect(readLocal(root, "../outside.txt", 8)).rejects.toThrow();
    await expect(readLocal(root, "linked.txt", 8)).rejects.toThrow();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

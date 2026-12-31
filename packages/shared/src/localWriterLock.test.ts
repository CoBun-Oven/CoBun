import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock } from "node:test";
import { expect, it } from "../../../scripts/testing/support.mjs";
import { tryAcquireLocalWriterLock } from "./localWriterLock.js";

for (const replacement of ["gone", "hardlink", "persistent", "primary"]) {
  it("rechecks only unlinked SQLite sidecars before taking a writer lock: " + replacement, () => {
    const root = fs.mkdtempSync(join(tmpdir(), "cobun-lock-"));
    const file = join(root, "writer.sqlite");
    const journal = replacement === "primary" ? file : file + "-journal";
    const inspect = fs.lstatSync;
    let checks = 0;
    const hook = mock.method(fs, "lstatSync", (...args: Parameters<typeof inspect>) => {
      if (args[0] === journal && (++checks === 1 || replacement === "persistent")) {
        if (replacement === "hardlink") {
          fs.writeFileSync(join(root, "other"), "untouched");
          fs.linkSync(join(root, "other"), journal);
        }
        return { isFile: (): boolean => true, nlink: 0 };
      }
      return Reflect.apply(inspect, fs, args);
    });
    syncBuiltinESMExports();
    try {
      if (replacement === "gone") {
        const release = tryAcquireLocalWriterLock(file);
        expect(release).toBeDefined();
        release?.();
      } else {
        expect(() => tryAcquireLocalWriterLock(file)).toThrow("Invalid CoBun ownership file");
        if (replacement === "hardlink") expect(fs.readFileSync(journal, "utf8")).toBe("untouched");
      }
      expect(checks).toBe(replacement === "primary" ? 1 : 2);
    } finally {
      hook.mock.restore();
      syncBuiltinESMExports();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
}

import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { it, mock } from "node:test";
import { SessionStore } from "./SessionStore.js";
import { planSessionRetention, applySessionRetention } from "./SessionRetention.js";

for (const phase of ["before", "after"]) {
  it(
    "keeps the public session complete or absent when deletion dies " + phase
      + " the directory rename",
    () => {
      const cwd = mkdtempSync(join(tmpdir(), "cobun-retirement-"));
      const sessionPath = ".cobun/custom-history", root = join(cwd, sessionPath);
      try {
        const store = new SessionStore(cwd, sessionPath);
        const session = store.createSession("fixture", "model"),
          survivor = store.createSession("fixture", "model");
        const old = join(root, session.id),
          privateCopy = join(root, ".ownership", "deleting", session.id);
        writeFileSync(join(old, "audit.json"), "original audit");
        const crash = spawnSync(process.execPath, [
          "--import",
          new URL("../../../scripts/testing/register.mjs", import.meta.url).href,
          "--input-type=module",
          "-e",
          `
        import fs from "node:fs";
        import {syncBuiltinESMExports} from "node:module";
        import {resolve} from "node:path";
        const [cwd,path,id,phase]=process.argv.slice(1);
        const original=fs.renameSync;
        fs.renameSync=(a,b)=>{
          if(resolve(a)!==resolve(cwd,path,id))return original(a,b);
          if(phase==="after")original(a,b);
          fs.writeSync(1,"boundary");process.kill(process.pid,"SIGKILL");
        };
        syncBuiltinESMExports();
        const {SessionStore}=await import("@cobun-oven/session");
        new SessionStore(cwd,path).deleteSession(id);
      `,
          cwd,
          sessionPath,
          session.id,
          phase,
        ], { cwd, timeout: 12000, encoding: "utf8" });
        if (crash.error) throw crash.error;
        assert.equal(crash.stdout, "boundary", crash.stderr);
        if (process.platform !== "win32") assert.equal(crash.signal, "SIGKILL");
        else assert.notEqual(crash.status, 0);
        assert.equal(existsSync(old), phase === "before");
        assert.equal(existsSync(privateCopy), phase === "after");
        assert.equal(
          readFileSync(join(phase === "before" ? old : privateCopy, "audit.json"), "utf8"),
          "original audit",
        );
        assert.equal(!!store.getSession(session.id), phase === "before");
        const plan = planSessionRetention(cwd, { maxSessions: 5, keepActive: true }, new Date(), {
          sessionPath,
        });
        assert.equal(plan.candidates.length, 0);
        assert.equal(existsSync(privateCopy), phase === "after");
        applySessionRetention(cwd, plan, { sessionPath });
        assert.equal(existsSync(privateCopy), false);
        assert.equal(!!store.getSession(session.id), phase === "before");
        assert.ok(store.getSession(survivor.id));
      } finally {
        rmSync(cwd, { recursive: true, force: true });
      }
    },
  );
}

it("reports a failed directory move and still processes the other reviewed sessions", () => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-retire-io-"));
  try {
    const store = new SessionStore(cwd);
    const first = store.createSession("fixture", "model"),
      other = store.createSession("fixture", "model");
    const plan = planSessionRetention(
      cwd,
      { olderThanDays: 1, keepActive: false },
      new Date(Date.now() + 3 * 86400000),
    );
    const source = join(cwd, ".cobun", "sessions", first.id), rename = fs.renameSync;
    const hook = mock.method(fs, "renameSync", (from: string, to: string) => {
      if (resolve(from) === resolve(source))
        throw Object.assign(Error("test rename failure"), { code: "EIO" });
      rename(from, to);
    });
    syncBuiltinESMExports();
    try {
      const result = applySessionRetention(cwd, plan);
      assert.deepEqual(result.deleted, [other.id]);
      assert.deepEqual(result.skipped, [{ id: first.id, reason: "failed" }]);
      assert.match(result.plan.warnings.join(" "), /test rename failure/);
    } finally {
      hook.mock.restore();
      syncBuiltinESMExports();
    }
    assert.ok(store.getSession(first.id));
    store.deleteSession(first.id);
    assert.equal(store.getSession(first.id), undefined);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

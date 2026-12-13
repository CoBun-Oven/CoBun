import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "../../../../scripts/testing/support.mjs";
import { SessionStore } from "../SessionStore.js";

it("publishes a fork as one directory and reclaims only dead publishers' private history", async () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-fork-publish-"));
  const store = new SessionStore(root);
  const source = store.createSession("fixture", "model");
  const history = [{
    id: "fixture-user",
    createdAt: new Date().toISOString(),
    role: "user",
    content: [{ type: "text", text: "First instruction" }],
  }];
  store.saveHistory(source.id, history);
  // Pause a real fork between committing the history file and publishing the directory.
  const program = `
    import fs from "node:fs";
    import {basename} from "node:path";
    import {syncBuiltinESMExports} from "node:module";
    import {SessionManager} from "@cobun-oven/session";
    const [root, source] = process.argv.slice(1);
    const rename = fs.renameSync;
    fs.renameSync = (from,to) => {
      rename(from,to);
      if (basename(to) === "history.json") {
        process.send("history-written");
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,30000);
        throw Error("Timed out waiting for owner crash");
      }
    };
    syncBuiltinESMExports();
    new SessionManager(root, ".cobun/sessions", true).forkSessionById(source);
  `;
  const child = spawn(process.execPath, [
    "--import",
    new URL("../../../../scripts/testing/register.mjs", import.meta.url).href,
    "--input-type=module",
    "-e",
    program,
    root,
    source.id,
  ], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
  const exited = once(child, "exit");
  const staging = join(root, ".cobun", "sessions", ".ownership", "creating");
  try {
    expect(
      (await Promise.race([
        once(child, "message", { signal: AbortSignal.timeout(15000) }),
        exited,
      ]))[0],
    )
      .toBe("history-written");
    expect(store.listSessions({ strict: true }).map(row => row.id)).toEqual([source.id]);
    const [pending] = readdirSync(staging);
    const other = store.createSession("second", "model");
    expect(existsSync(join(staging, pending, "history.json"))).toBe(true);
    child.kill("SIGKILL");
    await exited;
    const fork = store.forkSession(source.id, { surface: "task", title: "Recovered copy" })!;
    expect(store.getHistory(fork.id)).toEqual(store.getHistory(source.id));
    expect(fork).toMatchObject({ title: "Recovered copy", forkedFrom: { sessionId: source.id } });
    expect(new Set(store.listSessions({ strict: true }).map(row => row.id))).toEqual(
      new Set([source.id, other.id, fork.id]),
    );
    expect(readdirSync(staging)).toEqual([]);
  } finally {
    child.kill();
    await exited;
    rmSync(root, { recursive: true, force: true });
  }
});

// Outside the command group so the workspace receipt survives owner death and
// remains locked until the inner process group and its resources have retired.
import { spawn } from "node:child_process";
import { lstatSync } from "node:fs";
import { basename, isAbsolute, toNamespacedPath } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { observeCommand } from "./commandLifecycle.mjs";

let command;
let stopping = false;
function stop() {
  stopping = true;
  command?.stop();
}
process.once("disconnect", stop);
process.on("SIGTERM", stop);
process.on("message", message => {
  if (message === "stop") stop();
});
process.once("message", async message => {
  let db;
  let outcome;
  let commissioned = false;
  try {
    const file = message?.guardFile;
    if (
      stopping || !process.connected || typeof file !== "string" || !isAbsolute(file)
      || !/^cmd_[a-f0-9]{32}\.sqlite$/.test(basename(file))
    ) throw Error("Invalid command reservation.");
    for (const suffix of ["", "-journal", "-wal", "-shm"]) {
      // This standalone process must mirror assertPrivateSqliteFiles during journal cleanup.
      let stat = lstatSync(file + suffix, { throwIfNoEntry: false });
      if (suffix && stat?.isFile() && stat.nlink === 0)
        stat = lstatSync(file + suffix, { throwIfNoEntry: false });
      if ((!stat && !suffix) || (stat && (!stat.isFile() || stat.nlink !== 1)))
        throw Error("Invalid command reservation file.");
    }
    db = new DatabaseSync(toNamespacedPath(file));
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=1000; BEGIN IMMEDIATE");
    if (!db.prepare("SELECT 1 FROM command WHERE groupId IS NULL AND retired=0").get())
      throw Error("Command reservation has been revoked.");
    const host = spawn(process.execPath, [
      fileURLToPath(new URL("./processHost.mjs", import.meta.url)),
      ...process.argv.slice(2),
    ], {
      detached: process.platform !== "win32",
      env: process.env,
      windowsHide: true,
      stdio: ["inherit", "inherit", "inherit", "ipc"],
    });
    command = observeCommand(host);
    if (!host.pid) throw Error("Could not start command host.");
    db.prepare("UPDATE command SET groupId=?").run(host.pid);
    db.exec("COMMIT; BEGIN IMMEDIATE");
    if (!db.prepare("SELECT 1 FROM command WHERE groupId=? AND retired=0").get(host.pid))
      throw Error("Command reservation has been revoked.");
    commissioned = true;
    host.send({ ...message, guardFile: undefined }, error => {
      if (error && host.connected) host.disconnect();
    });
    outcome = await command.closed;
    if (!outcome.error) db.exec("UPDATE command SET retired=1; COMMIT");
  } catch (error) {
    // A host waiting for its commissioning message cannot execute on disconnect.
    if (command?.child.connected) command.child.disconnect();
    if (command) await command.closed.catch(() => {});
    outcome = { exitCode: null, signal: null, error, outcomeUnknown: commissioned };
  } finally {
    db?.close();
  }
  if (process.connected) {
    process.send({
      type: "retired",
      code: outcome.exitCode,
      signal: outcome.signal,
      error: outcome.error?.message,
      outcomeUnknown: outcome.outcomeUnknown === true,
    }, () => process.exit());
  } else process.exit();
});

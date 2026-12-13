import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { it } from "node:test";
import { SessionStore, TurnReceiptStore } from "@cobun-oven/session";
import { createProjectBackup, writeProjectBackup } from "./ProjectBackup.js";
import { recoverProjectRestore } from "./ProjectRestoreTransaction.js";

const register = new URL("../../../../../scripts/testing/register.mjs", import.meta.url).href;
const runtime = new URL("./ProjectBackup.ts", import.meta.url).href;
const sessionPath = "history/sess_red-fox-123";
async function fixture() {
  const root = mkdtempSync(join(tmpdir(), "cobun-restore-kill-")), data = join(root, ".cobun");
  const directory = join(data, sessionPath);
  mkdirSync(directory, { recursive: true });
  const first = join(directory, "one"), second = join(directory, "two");
  writeFileSync(first, "new one");
  writeFileSync(second, "new two");
  const bundle = join(root, "backup.json");
  writeProjectBackup(bundle, await createProjectBackup(root));
  writeFileSync(first, "old one");
  writeFileSync(second, "old two");
  return { root, data, first, second, bundle };
}

type Phase = "move" | "link" | "stamp" | "commit" | "undo" | "copy" | "reserve" | "remove";
function crash(root: string, phase: Phase, bundle: string) {
  // Terminate after the real filesystem call has returned, without unwinding JS.
  const child = spawnSync(process.execPath, [
    "--import",
    register,
    "--input-type=module",
    "-e",
    `
    import fs from "node:fs";
    import {basename} from "node:path";
    import {syncBuiltinESMExports} from "node:module";
    const [phase,bundle]=process.argv.slice(1);
    const directories=new Map(), flushed=new Set();
    if(phase==="move" && process.platform!=="win32"){
      const open=fs.openSync, sync=fs.fsyncSync;
      fs.openSync=(path,...args)=>{
        const fd=open(path,...args);
        directories.delete(fd);
        if(typeof path==="string" && fs.statSync(path).isDirectory())directories.set(fd,basename(path));
        return fd;
      };
      fs.fsyncSync=fd=>{
        sync(fd);
        if(directories.has(fd))flushed.add(directories.get(fd));
      };
    }
    for(const method of ["linkSync","renameSync"]){
      const original=fs[method];
      fs[method]=(from,to)=>{
        const name=basename(to);
        if(phase==="move" && method==="renameSync" && name==="one" && process.platform!=="win32"){
          if(!flushed.has("staged") || !flushed.has("journal")) throw Error("Rollback evidence was not flushed before moving the original");
        }
        original(from,to);
        const hit=phase==="move" && method==="renameSync" && name==="one"
          || phase==="link" && method==="linkSync" && name==="one"
          || phase==="stamp" && name==="00000.json" && JSON.parse(fs.readFileSync(to,"utf8")).installed
          || phase==="remove" && method==="renameSync" && name==="history.jsonl"
          || phase==="commit" && name.startsWith(".restore-finished-")
          || phase==="undo" && method==="renameSync" && name==="one";
        if(hit) {fs.writeSync(1,"reached "+phase);process.kill(process.pid,"SIGKILL");}
      };
    }
    if(phase==="copy" || phase==="reserve"){
      fs.linkSync=()=>{throw Object.assign(Error("Link unsupported"),{code:"ENOTSUP"})};
      const write=fs.writeFileSync;
      fs.writeFileSync=(...args)=>{
        if(typeof args[0]==="number" && phase==="reserve"){fs.writeSync(1,"reached "+phase);process.kill(process.pid,"SIGKILL");}
        write(...args);
        if(typeof args[0]==="number" && phase==="copy"){fs.writeSync(1,"reached "+phase);process.kill(process.pid,"SIGKILL");}
      };
    }
    syncBuiltinESMExports();
    const {restoreProjectBackup,readProjectBackup}=await import(${JSON.stringify(runtime)});
    if(phase==="undo"){
      const {recoverProjectRestore}=await import(${
        JSON.stringify(new URL("./ProjectRestoreTransaction.ts", import.meta.url).href)
      });
      recoverProjectRestore(process.cwd());
    } else restoreProjectBackup(process.cwd(),readProjectBackup(bundle),{force:true});
  `,
    phase,
    bundle,
  ], { cwd: root, encoding: "utf8", timeout: 12000 });
  if (child.error) throw child.error;
  assert.equal(child.stdout, "reached " + phase, child.stderr);
  if (process.platform !== "win32") assert.equal(child.signal, "SIGKILL", child.stderr);
  else assert.notEqual(child.status, 0);
}

for (const phase of ["move", "link", "stamp", "commit", "copy", "reserve"] as const) {
  it("recovers a killed backup restore at " + phase, async () => {
    const { root, data, first, second, bundle } = await fixture();
    try {
      crash(root, phase, bundle);
      if (phase === "move") assert.equal(existsSync(first), false);
      else assert.equal(readFileSync(first, "utf8"), phase === "reserve" ? "" : "new one");
      const committed = phase === "commit";
      assert.equal(recoverProjectRestore(root), committed ? 0 : 1);
      assert.equal(readFileSync(first, "utf8"), committed ? "new one" : "old one");
      assert.equal(readFileSync(second, "utf8"), committed ? "new two" : "old two");
      assert.deepEqual(readdirSync(data).filter(name => name.startsWith(".restore-")), []);
      assert.equal(recoverProjectRestore(root), 0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

it("rolls back a killed restore after it moves an obsolete history journal aside", async () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-restore-retire-"));
  try {
    const store = new SessionStore(root, ".cobun/history");
    const session = store.createSession("fixture", "fixture-model");
    const message = (id: string) => ({
      id,
      role: "user" as const,
      content: [{ type: "text" as const, text: id }],
      createdAt: session.createdAt,
    });
    store.saveHistory(session.id, [message("backup")]);
    const bundle = join(root, "backup.json");
    writeProjectBackup(bundle, await createProjectBackup(root));
    store.saveHistory(session.id, [message("before")]);
    store.saveHistory(session.id, [message("current")]);
    const journal = join(root, ".cobun", "history", session.id, "history.jsonl");
    const original = readFileSync(journal, "utf8");
    crash(root, "remove", bundle);
    assert.equal(existsSync(journal), false);
    assert.equal(recoverProjectRestore(root), 1);
    assert.equal(readFileSync(journal, "utf8"), original);
    assert.deepEqual(new SessionStore(root, ".cobun/history").getHistory(session.id), [
      message("current"),
    ]);
    assert.equal(recoverProjectRestore(root), 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("reacquires the custom session writer and resumes a killed rollback", async () => {
  const { root, first, bundle } = await fixture();
  try {
    crash(root, "link", bundle);
    const store = new TurnReceiptStore(root, ".cobun/history", basename(sessionPath));
    const turn = store.claim("live_turn", "a".repeat(64), () => true);
    assert.equal(turn.kind, "accepted");
    try {
      assert.throws(() => recoverProjectRestore(root), /turn is active/);
    } finally {
      turn.finish("completed");
    }
    assert.equal(readFileSync(first, "utf8"), "new one");
    crash(root, "undo", bundle);
    assert.equal(recoverProjectRestore(root), 1);
    assert.equal(readFileSync(first, "utf8"), "old one");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

for (const change of ["edit", "delete", "replace", "replace-copy"]) {
  it(
    "preserves a later " + change + " after process death before the install receipt",
    async () => {
      const { root, data, first, bundle } = await fixture();
      try {
        crash(root, change === "replace-copy" ? "copy" : "link", bundle);
        if (change === "edit") writeFileSync(first, "my edit");
        if (change === "delete") rmSync(first);
        if (change.startsWith("replace")) {
          writeFileSync(first + ".new", "new one");
          renameSync(first + ".new", first);
        }
        assert.throws(() => recoverProjectRestore(root), /requires recovery.*one/);
        const transaction = readdirSync(data).find(name => name.startsWith(".restore-v2-"))!;
        assert.equal(
          readFileSync(join(data, transaction, "previous", sessionPath, "one"), "utf8"),
          "old one",
        );
        if (change === "delete") assert.equal(existsSync(first), false);
        else assert.equal(readFileSync(first, "utf8"), change === "edit" ? "my edit" : "new one");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
}

it("retains the original when an interrupted restore is missing its file record", async () => {
  const { root, data, first, bundle } = await fixture();
  try {
    crash(root, "move", bundle);
    const transaction = join(
      data,
      readdirSync(data).find(name => name.startsWith(".restore-v2-"))!,
    );
    rmSync(join(transaction, "journal", "00000.json"));
    assert.throws(() => recoverProjectRestore(root), /original file remains/);
    assert.equal(existsSync(first), false);
    assert.equal(
      readFileSync(join(transaction, "previous", sessionPath, "one"), "utf8"),
      "old one",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("removes only a newly created destination when undoing an uncommitted restore", async () => {
  const { root, first, second, bundle } = await fixture();
  try {
    rmSync(first);
    crash(root, "link", bundle);
    assert.equal(readFileSync(first, "utf8"), "new one");
    assert.equal(recoverProjectRestore(root), 1);
    assert.equal(existsSync(first), false);
    assert.equal(readFileSync(second, "utf8"), "old two");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("validates journal paths before recovery can touch a destination", async () => {
  const { root, data, first, bundle } = await fixture();
  try {
    crash(root, "move", bundle);
    const transaction = join(
      data,
      readdirSync(data).find(name => name.startsWith(".restore-v2-"))!,
    );
    const record = join(transaction, "journal", "00000.json");
    const outside = join(root, "outside");
    writeFileSync(outside, "preserve");
    const entry = JSON.parse(readFileSync(record, "utf8"));
    for (const path of ["../outside", "secrets.json"]) {
      writeFileSync(record, JSON.stringify({ ...entry, path }));
      assert.throws(() => recoverProjectRestore(root));
      assert.equal(readFileSync(outside, "utf8"), "preserve");
      assert.equal(existsSync(first), false);
    }
    writeFileSync(record, JSON.stringify(entry));
    assert.equal(recoverProjectRestore(root), 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

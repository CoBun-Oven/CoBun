import { mkdtempSync, rmSync } from "node:fs";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, mockTools as vi } from "../../../scripts/testing/support.mjs";
import { DaemonEventStream } from "./DaemonEventStream.js";
import { DaemonStore } from "./DaemonStore.js";

it("catches up after backpressure, including a terminal update written through another store", () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-stream-"));
  const socket = new Socket();
  const store = new DaemonStore(root);
  let stream: DaemonEventStream | undefined;
  try {
    store.initialize();
    const task = store.createTask({
      cwd: root,
      prompt: "follow",
      options: { fullAccess: false, fullAccessConfirmed: false },
    });
    store.appendEvent(task.id, "first");
    store.appendEvent(task.id, "second");
    const response = new ServerResponse(new IncomingMessage(socket));
    const write = vi.spyOn(response, "write").mockReturnValueOnce(false).mockReturnValue(true);
    const closed = vi.fn();
    stream = new DaemonEventStream(
      store,
      task.id,
      response,
      { after: 0, limit: 1, follow: true },
      closed,
    );
    stream.start();
    expect(write).toHaveBeenCalledTimes(1);
    const secondStore = new DaemonStore(root);
    secondStore.initialize();
    secondStore.cancelTask(task.id);
    response.emit("drain");
    expect(write.mock.calls.map(([line]) => String(line).split("\n")[0])).toEqual([
      "id: 1",
      "id: 2",
      "id: 3",
      ": cobun-task-end",
    ]);
    expect(closed).toHaveBeenCalledOnce();
  } finally {
    stream?.close();
    socket.destroy();
    rmSync(root, { recursive: true, force: true });
  }
});

it("keeps a backpressured snapshot fixed when the task gains more committed events", () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-snapshot-"));
  const socket = new Socket();
  let stream: DaemonEventStream | undefined;
  try {
    const store = new DaemonStore(root);
    store.initialize();
    const task = store.createTask({
      cwd: root,
      prompt: "page",
      options: { fullAccess: false, fullAccessConfirmed: false },
    });
    for (let i = 0; i < 35; i++) store.appendEvent(task.id, "step");
    const response = new ServerResponse(new IncomingMessage(socket));
    const write = vi.spyOn(response, "write").mockReturnValueOnce(false).mockReturnValue(true);
    const close = vi.fn();
    stream = new DaemonEventStream(store, task.id, response, {
      follow: false,
      limit: 200,
      after: 0,
    }, close);
    stream.start();
    expect(write).toHaveBeenCalledTimes(1);
    store.cancelTask(task.id);
    response.emit("drain");
    const lines = write.mock.calls.map(([frame]) => String(frame).split("\n")[0]);
    expect(lines).toEqual([
      ...Array.from({ length: 35 }, (_, index) => "id: " + String(index + 1)),
      ": cobun-task-end",
    ]);
    expect(close).toHaveBeenCalledOnce();
  } finally {
    stream?.close();
    socket.destroy();
    rmSync(root, { recursive: true, force: true });
  }
});

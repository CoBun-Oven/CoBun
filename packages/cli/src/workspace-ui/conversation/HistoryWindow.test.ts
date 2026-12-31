import { test } from "node:test";
import assert from "node:assert/strict";
import { createHistoryWindow } from "./HistoryWindow.js";

test("windowing coalesces frames, keeps interactive rows and releases complete ranges", () => {
  const calls: Array<() => void> = [];
  const rows = Array.from({ length: 320 }, (_, i) => ({
    dataset: { messageId: String(i) },
    contains: () => i === 32,
    getBoundingClientRect: () => ({ top: 1200, bottom: 1220.5, height: 20.5 }),
    querySelector: (s: string) => i === 65 && s.includes("video"),
    querySelectorAll: () => i === 98 ? [{ scrollLeft: 9 }] : [],
  }));
  const list = {
    childElementCount: rows.length,
    children: rows,
    ownerDocument: {
      defaultView: {
        getComputedStyle: () => ({ rowGap: "3px" }),
        requestAnimationFrame(fn: () => void) {
          return calls.push(fn);
        },
        cancelAnimationFrame() {
          calls.pop();
        },
      },
      getSelection: () => ({
        rangeCount: 1,
        getRangeAt: () => ({ intersectsNode: (row: unknown) => row === rows[133] }),
      }),
      createElement: () => ({ dataset: {}, style: {}, setAttribute() {} }),
    },
  } as unknown as HTMLElement;
  const viewport = {
    clientHeight: 100,
    getBoundingClientRect: () => ({ height: 100, top: 0, bottom: 100 }),
  } as unknown as HTMLElement;
  let paints = 0;
  const history = createHistoryWindow(list, viewport, () => paints++);
  for (const row of rows) history.include(row.dataset.messageId);
  history.schedule();
  history.schedule();
  assert.equal(calls.length, 1);
  calls.pop()!();
  assert.equal(paints, 1);
  assert.equal(history.spacer("0")?.style.height, "749px");
  assert.equal(history.spacer("31")?.dataset.historyFirst, "0");
  for (const i of [32, 65, 98, 133, 280, 319]) assert.equal(history.spacer(String(i)), undefined);
  assert.ok([...history.ids()].length < 100);
  assert.ok([...history.ids()].includes("0"));
  assert.ok(![...history.ids()].includes("15"));
  assert.equal(history.reveal("15"), true);
  assert.ok([...history.ids()].includes("15"));
  assert.equal(history.reveal("31"), false);
  assert.ok(history.spacer("33"));
  history.schedule();
  history.remove("45");
  assert.ok(![...history.ids()].includes("45"));
  assert.ok([...history.ids()].includes("46"));
  history.reset();
  assert.equal([...history.ids()].length, 0);
  assert.equal(calls.length, 0);
  assert.equal(history.spacer("33"), undefined);
});

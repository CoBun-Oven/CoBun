import assert from "node:assert/strict";
import { it } from "node:test";
import { WebUiEventReplay } from "./WebUiEventReplay.js";

it("binds reconnects to their runtime, including cursors whose sequence would match after restart", () => {
  const previous = new WebUiEventReplay();
  const current = new WebUiEventReplay();
  const before = previous.append({ kind: "old" }).split("\n")[0].slice(4);
  const frame = current.append({ kind: "new" });
  const cursor = frame.split("\n")[0].slice(4);
  assert.equal(current.resume(before), undefined);
  assert.equal(current.resume(cursor), 1);
  assert.equal(current.resume(cursor.replace(/:1$/, ":9")), undefined);
  assert.equal(current.resume("1"), undefined);
  assert.equal(current.resume("0"), 0);
  assert.equal(current.get(1), frame);
});

it("freezes admitted payloads and expires the cursor if either replay budget is exceeded", () => {
  const replay = new WebUiEventReplay();
  const input = { text: "first" };
  const first = replay.append(input);
  input.text = "changed";
  assert.equal(replay.get(1), first);
  const cursor = first.split("\n")[0].slice(4);
  for (let i = 0; i < 257; i++) replay.append({ i });
  assert.equal(replay.resume(cursor), undefined);
  const large = replay.frame(replay.head, {});
  replay.append({ text: "中".repeat(1400000) });
  assert.equal(replay.get(replay.head), undefined);
  assert.equal(replay.resume(large.split("\n")[0].slice(4)), undefined);
});

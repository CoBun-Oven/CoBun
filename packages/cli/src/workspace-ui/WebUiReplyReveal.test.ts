import assert from "node:assert/strict";
import { test } from "node:test";
import { planReplyReveal } from "./WebUiReplyReveal.js";

test("Responses reveal advances by whole graphemes and catches up after a dropped frame", () => {
  const glyphs = ["中", "👩🏽‍💻", "e\u0301", "🇨🇳", "！", "尾"];
  const text = glyphs.join("");
  const at = planReplyReveal(text, 100);
  assert.ok(at);
  for (const [index] of glyphs.entries()) {
    const visible = text.slice(0, at(100 + index * 24));
    assert.equal(visible, glyphs.slice(0, index + 1).join(""));
  }
  assert.equal(at(5000), text.length);
});

test("tiny live deltas and very large pastes bypass playback, longer bursts finish within 640ms", () => {
  for (const text of ["", "hello", "👩🏽‍💻", "x".repeat(8193)])
    assert.equal(planReplyReveal(text, 0), undefined);
  const at = planReplyReveal("a".repeat(8192), 1200);
  assert.ok(at);
  assert.equal(at(1200), 1);
  assert.ok(at(1500) > 1 && at(1500) < 8192);
  assert.equal(at(1840), 8192);
});

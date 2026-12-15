import { test } from "node:test";
import assert from "node:assert/strict";
import { platformError } from "./SupportedPlatform.js";

test("Apple silicon starts at macOS 26 and Intel is unsupported", () => {
  assert.ok(platformError("darwin", "x64", "26.0.0", ""));
  assert.ok(platformError("darwin", "arm64", "24.6.0", ""));
  assert.equal(platformError("darwin", "arm64", "25.0.0", ""), undefined);
});
test("Windows clients require 25H2 and a supported native runtime", () => {
  assert.ok(platformError("win32", "x64", "10.0.26100", "Windows 11 Pro"));
  assert.equal(platformError("win32", "arm64", "10.0.26200", "Windows 11 Pro"), undefined);
  assert.ok(platformError("win32", "arm64", "10.0.26100", "Windows 11 Pro"));
  assert.ok(platformError("win32", "ia32", "10.0.26300", "Windows 11 Pro"));
  assert.equal(platformError("win32", "x64", "10.0.26200", "Windows 11 Pro"), undefined);
  assert.equal(platformError("win32", "x64", "10.0.26100", "Windows Server 2025"), undefined);
});
test("Ubuntu version checks do not compare unrelated Linux distribution numbers", () => {
  const check = (id: string, v: string) =>
    platformError("linux", "x64", "6.8", "ID=" + id + '\nVERSION_ID="' + v + '"');
  assert.ok(check("ubuntu", "22.04"));
  assert.ok(check("ubuntu", "24.03"));
  assert.equal(check("ubuntu", "24.04"), undefined);
  assert.equal(check("ubuntu", "26.04"), undefined);
  assert.equal(check("debian", "13"), undefined);
});

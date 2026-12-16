// Exercise upgrades with the exact published packages, even before the new tag exists.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const packages = new Map([
  ["linux-x64", [
    "Linux-amd64.deb",
    "3a8979f3a59cf12396d500831cdf0b3d1cf56d2176d30194ac2cdac139b892a9",
  ]],
  ["linux-arm64", [
    "Linux-arm64.deb",
    "f01c3f8e6dfaa5734754e8af1e669d52cb6ebdfd94260d5b59ff7cd569ea34db",
  ]],
  ["win32-x64", [
    "Windows-x64-Setup.exe",
    "2b7c020c82bfa75b616aaa544977bfb727ef6ee5c2ee978db0e6298a32ce5bb1",
  ]],
  ["win32-arm64", [
    "Windows-arm64-Setup.exe",
    "f03cc82cd0221257c8bf792141bd066b1451d449ab917c0584683b46b9459d63",
  ]],
  ["darwin-arm64", [
    "macOS-arm64.dmg",
    "5007b2b8ce016cc1f293704f550cf8ee580f32a984d597f26dbd040d865faa41",
  ]],
]);
const artifact = packages.get(process.platform + "-" + process.arch);
assert.ok(artifact, "No previous installer for this platform");
const [name, digest] = artifact;
const file = "output/baseline." + name.split(".").at(-1);
const url = "https://github.com/CoBun-Oven/CoBun/releases/download/cobun-v1.2.0/CoBun-1.2.0-"
  + name;
execFileSync("curl", ["-fsSL", "--retry", "3", "--max-time", "180", "-o", file, url], {
  stdio: "inherit",
});
assert.equal(createHash("sha256").update(readFileSync(file)).digest("hex"), digest);

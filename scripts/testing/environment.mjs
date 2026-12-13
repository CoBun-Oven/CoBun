import { accessSync, constants, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

/** Scope CLI test data and native credential helpers to this test process. */
export function testEnvironment() {
  const root = mkdtempSync(join(tmpdir(), "cb-"));
  process.once("exit", () => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  // Keep the test home outside the temporary directory trusted by path-policy tests.
  const home = join(root, "home");
  const temp = join(root, "tmp");
  mkdirSync(home);
  mkdirSync(temp);
  const env = { ...process.env, HOME: home, TMPDIR: temp, TEMP: temp, TMP: temp };
  if (process.platform === "win32") {
    env.USERPROFILE = home;
  } else {
    // HOME alone does not isolate the logged-in user's Keychain or Secret Service.
    // Simulate missing entries and failed writes, including in child CLIs.
    const bin = join(root, "bin");
    if (bin.includes(delimiter)) throw new Error("Invalid test executable directory");
    mkdirSync(bin);
    for (const [command, status] of [["security", 44], ["secret-tool", 1]]) {
      const file = join(bin, command);
      writeFileSync(file, `#!/bin/sh\nexit ${status}\n`, { mode: 0o700 });
      accessSync(file, constants.X_OK);
    }
    env.PATH = [bin, process.env.PATH].filter(Boolean).join(delimiter);
  }
  return env;
}

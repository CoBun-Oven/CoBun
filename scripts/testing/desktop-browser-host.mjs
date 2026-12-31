import { execFile, execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const scratch = mkdtempSync(join(tmpdir(), "cobun-browser-host-"));
const server = createServer((_request, response) => {
  response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  response.end(
    "<title>Browser fixture</title><style>button{background:#0040ee;color:white;width:180px;height:48px;border:0}</style><main>Visible article <button onclick=\"this.textContent='Completed'\">Continue</button></main>",
  );
});
try {
  // A bundle ID is required for an actual persistent WebKit store. Never use the app's ID.
  const contents = join(scratch, "BrowserHostTests.app", "Contents");
  const binary = join(contents, "MacOS", "BrowserHostTests");
  mkdirSync(join(contents, "MacOS"), { recursive: true });
  mkdirSync(join(contents, "Resources"));
  writeFileSync(
    join(contents, "Info.plist"),
    `<plist version="1.0"><dict>
    <key>CFBundleIdentifier</key><string>com.cobun.tests.browserhost</string>
    <key>CFBundleExecutable</key><string>BrowserHostTests</string>
    <key>LSBackgroundOnly</key><true/>
  </dict></plist>`,
  );
  for (const name of ["Targets.js", "Diagnostics.js"]) {
    copyFileSync(join("native/cobun-browser", name), join(contents, "Resources", name));
  }
  execFileSync("xcrun", [
    "swiftc",
    "native/browser-common/BrowserNavigationTracker.swift",
    "native/browser-common/BrowserPageMetadata.swift",
    "native/browser-common/BrowserSnapshot.swift",
    "native/cobun-browser/CoBunBrowser.swift",
    "native/cobun-browser/BrowserChrome.swift",
    "native/cobun-browser/BrowserCommands.swift",
    "native/cobun-desktop/DesktopBrowserHost.swift",
    "native/cobun-desktop/tests/BrowserHost.swift",
    "-o",
    binary,
  ], { stdio: "inherit" });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { stdout } = await promisify(execFile)(binary, [
    `http://127.0.0.1:${server.address().port}/`,
  ], { timeout: 60_000, env: { ...process.env, CFFIXED_USER_HOME: scratch } });
  process.stdout.write(stdout);
} finally {
  server.close();
  rmSync(scratch, { recursive: true, force: true });
}

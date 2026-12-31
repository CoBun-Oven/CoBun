import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const src = "native/cobun-desktop";
const scratch = mkdtempSync(join(tmpdir(), "cobun-controls-"));
try {
  for (const [test, ...sources] of [
    ["DeskRailTests", "DeskRail", "DeskRailLayout"],
    ["DesktopTitlebarDragTests", "DesktopTitlebarDragView"],
    ["SidebarDragOverlayTests", "SidebarDragOverlay"],
    ["SidebarMaterialTests", "SidebarMaterial"],
    ["ProjectFolderDropTests", "WorkspaceWebView"],
    ["DesktopBackgroundStatusTests", "DesktopBackgroundStatus"],
  ]) {
    const binary = join(scratch, test);
    execFileSync("xcrun", [
      "swiftc",
      ...sources.map(name => join(src, name + ".swift")),
      join(src, "tests", test + ".swift"),
      "-o",
      binary,
    ], { stdio: "inherit" });
    execFileSync(binary, [], { stdio: "inherit", timeout: 30000 });
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

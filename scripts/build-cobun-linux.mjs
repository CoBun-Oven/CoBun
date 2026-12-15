import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { installDesktopRuntime, preparePortableModules } from "./desktop-runtime.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const [archive, destination = "output/linux"] = process.argv.slice(2);
const { version } = JSON.parse(readFileSync(join(root, "packages/cli/package.json"), "utf8"));
const targets = {
  x64: ["amd64", "8cca2e7a67e8e7d21ba7929638b18c5ad1c77a3229c1105b687dd1522b7c3fc6"],
  arm64: ["arm64", "9e5b85bcf94d014fa1790a3215f9d72974ad5832fa9f9b9459fa01d415fd30af"],
};
if (
  !archive || process.platform !== "linux" || !Object.hasOwn(targets, process.arch)
  || !/^\d+\.\d+\.\d+(-preview\.[1-9]\d*)?$/.test(version)
) throw Error("Expected a release archive on Linux x64 or arm64");
const [arch, digest] = targets[process.arch];
const nodeVersion = "v26.15.0";
const runtime = "node-" + nodeVersion + "-linux-" + process.arch;
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const output = resolve(destination);
mkdirSync(output, { recursive: true });
const work = mkdtempSync(join(output, "build-"));
try {
  const response = await fetch(
    "https://nodejs.org/dist/" + nodeVersion + "/" + runtime + ".tar.xz",
    { signal: AbortSignal.timeout(120000) },
  );
  if (!response.ok) throw Error("Node runtime download failed");
  const tar = Buffer.from(await response.arrayBuffer());
  if (hash(tar) !== digest) throw Error("Node runtime checksum mismatch");
  execFileSync("tar", ["-xJf", "-", runtime + "/bin/node", runtime + "/LICENSE"], {
    cwd: work,
    input: tar,
  });
  const pkg = join(work, "package");
  const bin = join(pkg, "usr/lib/cobun-desktop");
  const share = join(pkg, "usr/share");
  const icon = "icons/hicolor/1024x1024/apps";
  for (const dir of [
    bin,
    join(pkg, "DEBIAN"),
    join(pkg, "usr/bin"),
    join(pkg, "etc/apparmor.d"),
    join(share, icon),
    join(share, "applications"),
    join(share, "doc/cobun-desktop"),
  ]) mkdirSync(dir, { recursive: true });
  installDesktopRuntime(resolve(archive), bin);
  preparePortableModules(bin);
  copyFileSync(join(work, runtime, "bin/node"), join(bin, "node"));
  copyFileSync(join(work, runtime, "LICENSE"), join(share, "doc/cobun-desktop/Node-LICENSE.txt"));
  copyFileSync(join(root, "LICENSE"), join(share, "doc/cobun-desktop/copyright"));
  copyFileSync(join(root, "native/linux/desktop.py"), join(bin, "desktop.py"));
  copyFileSync(join(root, "native/cobun-desktop/launch.mjs"), join(bin, "launch.mjs"));
  copyFileSync(
    join(root, "native/cobun-desktop/CoBun-AppIcon.png"),
    join(share, icon, "cobun-desktop.png"),
  );
  const launcher = join(pkg, "usr/bin/cobun-desktop");
  execFileSync("cc", [
    "-Wall",
    "-Wextra",
    "-Werror",
    "-O2",
    "-fPIE",
    "-pie",
    "-Wl,-z,relro,-z,now",
    join(root, "native/linux/launcher.c"),
    "-o",
    launcher,
  ]);
  copyFileSync(join(root, "native/linux/apparmor"), join(pkg, "etc/apparmor.d/cobun-desktop"));
  writeFileSync(join(pkg, "DEBIAN/conffiles"), "/etc/apparmor.d/cobun-desktop\n");
  for (const name of ["postinst", "postrm"]) {
    const file = join(pkg, "DEBIAN", name);
    copyFileSync(join(root, "native/linux", name), file);
    chmodSync(file, 0o755);
  }
  writeFileSync(
    join(share, "applications/cobun-desktop.desktop"),
    [
      "[Desktop Entry]",
      "Name=CoBun",
      "Type=Application",
      "Icon=cobun-desktop",
      "Exec=/usr/bin/cobun-desktop",
      "Terminal=false",
      "Categories=Development;Utility;",
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(pkg, "DEBIAN/control"),
    [
      "Package: cobun-desktop",
      "Version: " + version.replace("-preview.", "~preview.") + "-1",
      "Architecture: " + arch,
      "Maintainer: CoBun <CoBun-Oven@users.noreply.github.com>",
      "Section: devel",
      "Priority: optional",
      "Depends: apparmor (>= 4), libc6 (>= 2.39), libstdc++6, python3 (>= 3.12), python3-gi, gir1.2-gtk-4.0, gir1.2-webkit-6.0, zenity, git, ca-certificates, xdg-utils",
      "Recommends: libsecret-tools",
      "Homepage: https://github.com/CoBun-Oven/CoBun",
      "Description: CoBun local AI workspace for chat and coding tasks",
      "",
    ].join("\n"),
  );
  const filename = "CoBun-" + version + "-Linux-" + arch + ".deb";
  const path = join(output, filename);
  execFileSync("dpkg-deb", ["--root-owner-group", "-Zxz", "-z5", "--build", pkg, path], {
    stdio: "inherit",
  });
  writeFileSync(path + ".sha256", hash(readFileSync(path)) + "  " + filename + "\n");
} finally {
  rmSync(work, { recursive: true, force: true });
}

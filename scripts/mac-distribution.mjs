import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

function run(tool, args) {
  execFileSync("/usr/bin/" + tool, args, { stdio: "inherit" });
}

/** Release-only signing. Local and CI rehearsal builds never submit an artifact. */
export function macDistribution(env, execute = run) {
  const identity = env.COBUN_MAC_IDENTITY?.trim();
  const profile = env.COBUN_NOTARY_PROFILE?.trim();
  if (!identity?.startsWith("Developer ID Application: ") || !profile || profile.startsWith("-"))
    throw Error(
      "Distribution requires a Developer ID Application identity and a notarytool keychain profile.",
    );
  const sign = (target, args = []) =>
    execute("codesign", ["--force", "--sign", identity, "--timestamp", ...args, target]);
  const notarize = (archive, target) => {
    execute("xcrun", ["notarytool", "submit", archive, "--keychain-profile", profile, "--wait"]);
    for (const action of ["staple", "validate"]) execute("xcrun", ["stapler", action, target]);
  };
  return {
    app(app, work) {
      const runtime = ["--options", "runtime"];
      const binaries = join(app, "Contents/MacOS");
      const browser = join(
        app,
        "Contents/Resources/runtime/node_modules/@cobun-oven/cobun/dist/CoBun Browser.app",
      );
      sign(browser, runtime);
      sign(join(binaries, "cobun-updater"), runtime);
      sign(join(binaries, "node"), [
        ...runtime,
        "--entitlements",
        fileURLToPath(new URL("../native/cobun-desktop/Node.entitlements", import.meta.url)),
      ]);
      sign(app, runtime);
      execute("codesign", ["--verify", "--deep", "--strict", app]);
      const zip = join(work, "notary.zip");
      execute("ditto", ["-c", "-k", "--keepParent", app, zip]);
      notarize(zip, app);
      execute("spctl", ["--assess", "--type", "execute", app]);
    },
    image(image) {
      sign(image);
      notarize(image, image);
      execute("spctl", [
        "--assess",
        "--type",
        "open",
        "--context",
        "context:primary-signature",
        image,
      ]);
    },
  };
}

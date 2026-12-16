#!/bin/bash
# Real Swift -> Rust -> replacement app -> connected WebKit workspace.
# Only the old test app sees an ephemeral signing key and mock network responses.
set -euo pipefail
test "${RUNNER_ENVIRONMENT:-}" = github-hosted
image="${1:?missing disk image}"
version="${2:?missing version}"
app=/Applications/CoBun.app
cache="$HOME/Library/Caches/CoBunDesktopUpdates"
fixture="$(mktemp -d)"
mkdir -m 700 "$cache"
cp "$image" "$cache/CoBun.dmg"
mkdir "$fixture/updater"
cp -R native/mac-updater/{Cargo.toml,Cargo.lock,src} "$fixture/updater/"
node --input-type=module - "$fixture" "$cache" "$version" <<'JS'
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
const [fixture, cache, version] = process.argv.slice(2);
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const key = publicKey.export({ type: "spki", format: "der" }).toString("base64");
const source = fixture + "/updater/src/catalog.rs";
writeFileSync(source, readFileSync(source, "utf8").replace(/const PUBLIC_KEY: &str = "[^"]+";/, `const PUBLIC_KEY: &str = "${key}";`));
const path = cache + "/CoBun.dmg";
const data = readFileSync(path);
const hash = createHash("sha256").update(data).digest("hex");
const tag = "cobun-v" + version;
const asset = {name: `CoBun-${version}-macOS-${process.arch}.dmg`, size:data.length, digest:"sha256:" + hash};
const releases = [{tag_name: tag, draft:false, prerelease:false, assets:[asset]}];
const payload = JSON.stringify({format:"CoBun/mac/v1",issued:Date.now(),stable:releases.at(-1).tag_name,releases});
writeFileSync(cache + "/index.json", JSON.stringify({payload, signature: sign(null, Buffer.from(payload), privateKey).toString("base64")}));
const current = "0.9.0";
const check = {currentVersion:current,latestVersion:version,downloadSha256:hash,installation:"desktop",updateAvailable:true};
writeFileSync(fixture + "/current",current);
for (const action of ["stage","check"]) writeFileSync(cache + "/" + action + ".json", JSON.stringify({schemaVersion:1,check,installerPath:action==="stage"?path:null}));
JS
bin="$app/Contents/MacOS"
cargo build --locked --release --manifest-path "$fixture/updater/Cargo.toml" --target-dir "$PWD/native/mac-updater/target"
cp native/mac-updater/target/release/cobun-updater "$bin/apply-fixture"
codesign --force --sign - "$bin/apply-fixture"
mv "$bin/cobun-updater" "$fixture/original-helper"
cat > "$bin/cobun-updater" <<'QUERY'
#!/bin/sh
case "$1" in
  check|stage) cat "$3/$1.json" ;;
  *) exit 1 ;;
esac
QUERY
chmod 755 "$bin/cobun-updater"
/usr/libexec/PlistBuddy -c "Set :CoBunSemanticVersion $(cat "$fixture/current")" "$app/Contents/Info.plist"
swiftc native/cobun-desktop/WorkspaceRecovery.swift native/cobun-desktop/DesktopUpdater.swift native/cobun-desktop/tests/DesktopUpdaterTests.swift -o "$fixture/probe"
mv "$fixture/probe" "$bin/CoBun"
python3 - "$bin/CoBun" <<'PYTHON'
import subprocess, sys
subprocess.run([sys.argv[1]], check=True, timeout=115)
PYTHON
for i in {1..120}; do
  if [ ! -e "$cache/CoBun.dmg" ]; then
    test ! -e "$bin/query-fixture"
    codesign --verify --deep --strict "$app"
    test "$(/usr/libexec/PlistBuddy -c 'Print :CoBunSemanticVersion' "$app/Contents/Info.plist")" = "$version"
    echo "CoBun $version confirmed workspace readiness after restarting"
    exit 0
  fi
  sleep 1
done
echo "Update did not finish or was rolled back" >&2
exit 1

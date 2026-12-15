#!/bin/bash
# Destructive fixture for disposable CI hosts only, after installing the verified baseline.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_OS:-} == macOS && ${RUNNER_ENVIRONMENT:-} == github-hosted ]]
app=/Applications/CoBun.app
shim=/usr/local/bin/cobun
state=/private/var/db/com.cobun-oven.desktop.upgrade
test "$("$shim" --version)" = 1.0.0
fixture="$(mktemp -d "$RUNNER_TEMP/recovery.XXXXXXXX")"
trap 'rm -rf "$fixture"' EXIT
shasum -a 256 "$app/Contents/MacOS/CoBun" "$shim" > "$fixture/baseline"
assert_restored() {
    shasum -a 256 -c "$fixture/baseline"
    codesign --verify --deep --strict "$app"
    test "$("$shim" --version)" = 1.0.0
    test "$(cat "$HOME/.cobun/chats/upgrade-marker")" = "preserve-$GITHUB_RUN_ID"
}

# Interrupt a previous transaction after replacing just one of the two entry points.
sudo native/cobun-desktop/installer/preinstall "$1" / /
sudo test -f "$state/pending"
sudo mv "$shim" "$fixture/interrupted-shim"

# Break only the test copy's manifest. Require an actual postinstall failure after
# recovering the interrupted transaction and installing the new payload.
pkgutil --expand "$1" "$fixture/expanded"
scripts="$fixture/expanded/Scripts"
test -x "$scripts/postinstall"
printf '%064d  Applications/CoBun.app/Contents/MacOS/CoBun\n' 0 > "$scripts/manifest.sha256"
# PackageKit does not reliably forward script stderr to installer -dumplog.
# Record completion in this disposable fixture only, immediately after the restore.
marker=/private/var/db/com.cobun-oven.desktop.test-restored
sudo test ! -e "$marker"
sed -i '' "s|^    restore_previous$|    restore_previous; /usr/bin/touch $marker|" "$scripts/postinstall"
chmod +x "$scripts/postinstall"
grep -Fq "$marker" "$scripts/postinstall"
pkgutil --flatten "$fixture/expanded" "$fixture/broken.pkg"
if sudo installer -pkg "$fixture/broken.pkg" -target / -dumplog > "$fixture/log" 2>&1; then
    echo "Installer unexpectedly accepted a corrupted manifest" >&2
    exit 1
fi
sudo test -f "$marker" || { tail -50 "$fixture/log"; exit 1; }
sudo rm "$marker"
echo "Postinstall rejected the modified manifest and completed recovery"
sudo test ! -e "$state"
assert_restored

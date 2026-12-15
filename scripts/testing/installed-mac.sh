#!/bin/bash
# Read-only checks against the two system entry points on the disposable macOS runner.
set -euo pipefail
version="${1:?missing Mac version}"
app=/Applications/CoBun.app
cli="$(mktemp -d)/cobun"
ln -s "$app/Contents/Resources/cobun" "$cli"
test "$("$cli" --version)" = "$version"
test "$(/usr/libexec/PlistBuddy -c 'Print :CoBunSemanticVersion' "$app/Contents/Info.plist")" = "$version"
test "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$app/Contents/Info.plist")" = "${version%-preview.*}"
test -x "$app/Contents/MacOS/cobun-updater"
test "$(/usr/libexec/PlistBuddy -c 'Print :LSMinimumSystemVersion' "$app/Contents/Info.plist")" = 26.0
for item in CoBun cobun-updater node; do
  test "$(lipo -archs "$app/Contents/MacOS/$item")" = arm64
done
codesign --verify --deep --strict "$app"
node scripts/smoke-cobun-desktop.mjs "$app" "$version"

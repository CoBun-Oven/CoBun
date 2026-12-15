#!/bin/bash
# Read-only checks against the two system entry points on the disposable macOS runner.
set -euo pipefail
version="${1:?missing preview version}"
app=/Applications/CoBun.app
test "$(/usr/local/bin/cobun --version)" = "$version"
test "$(/usr/libexec/PlistBuddy -c 'Print :CoBunSemanticVersion' "$app/Contents/Info.plist")" = "$version"
test "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$app/Contents/Info.plist")" = "${version%-preview.*}"
codesign --verify --deep --strict "$app"
node scripts/smoke-cobun-desktop.mjs "$app" "$version"

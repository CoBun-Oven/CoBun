#!/bin/bash
# Use the real signed app, but never write into a system application directory.
set -euo pipefail
app="${1:?missing source application}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
xcrun swiftc -target arm64-apple-macos26.0 native/cobun-desktop/ImageInstaller.swift \
  native/cobun-desktop/tests/ImageInstallerTests.swift -o "$work/check"
"$work/check" "$app"

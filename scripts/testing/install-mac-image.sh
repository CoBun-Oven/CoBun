#!/bin/bash
# Models dragging the entire application into a clean Applications folder.
# Use a unique mount point and never merge an old bundle's resources.
set -euo pipefail
image="${1:?missing image}"
dest="${2:?missing destination directory}/CoBun.app"
test ! -e "$dest" && test ! -L "$dest" || exit 1
mount="$(mktemp -d)"
hdiutil attach -readonly -nobrowse -noautoopen -mountpoint "$mount" "$image"
trap 'hdiutil detach "$mount"' EXIT
test "$(readlink "$mount/Applications")" = /Applications
test -f "$mount/.DS_Store"
test -s "$mount/.background.tiff"
codesign --verify --deep --strict "$mount/CoBun.app"
ditto "$mount/CoBun.app" "$dest"
codesign --verify --deep --strict "$dest"

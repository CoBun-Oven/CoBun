#!/bin/sh
set -eu

launcher="$0"
if [ -L "$launcher" ]; then
  launcher="$(/usr/bin/readlink "$launcher")"
fi
contents="$(CDPATH= cd -- "$(dirname "$launcher")/.." && pwd)"
exec "$contents/MacOS/node" "$contents/Resources/runtime/node_modules/@cobun-oven/cobun/dist/index.js" "$@"

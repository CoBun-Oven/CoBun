#!/usr/bin/env bash
# Only for a fresh, disposable Ubuntu runner. Run the desktop itself unprivileged.
set -euo pipefail
test "${GITHUB_ACTIONS:-}" = true
test "$(id -u)" != 0
arch=$(dpkg --print-architecture)
cd output/linux
images=(CoBun-*-Linux-"$arch".deb)
test "${#images[@]}" = 1
image=${images[0]}
sha256sum -c "$image.sha256"
test "$(dpkg-deb -f "$image" Architecture)" = "$arch"
test "$(dpkg-deb -f "$image" Package)" = cobun-desktop
version=$(dpkg-deb -f "$image" Version)
profile=$(mktemp -d)
trap 'rm -rf "$profile"' EXIT
export HOME="$profile/home" XDG_DATA_HOME="$profile/data" XDG_CONFIG_HOME="$profile/config" XDG_CACHE_HOME="$profile/cache"
mkdir -p "$HOME" "$XDG_DATA_HOME"
launch() {
  desktop-file-validate /usr/share/applications/cobun-desktop.desktop
  timeout 65s xvfb-run -a -s '-screen 0 1440x900x24' dbus-run-session -- env GDK_BACKEND=x11 LIBGL_ALWAYS_SOFTWARE=1 cobun-desktop --smoke-test
  test -d "$XDG_DATA_HOME/cobun/chats"
  if pgrep -u "$USER" -f '^/usr/lib/cobun-desktop/node ' >/dev/null; then
    echo 'Desktop service survived shutdown'
    exit 1
  fi
}
# First Linux release. Exercise a lower packaging revision of the same app.
dpkg-deb -R "$image" "$profile/baseline"
sed -i 's/^Version: \(.*\)-1$/Version: \1-0/' "$profile/baseline/DEBIAN/control"
dpkg-deb --root-owner-group -Zgzip -z1 --build "$profile/baseline" baseline.deb
dpkg --compare-versions "$(dpkg-deb -f baseline.deb Version)" lt "$version"
sudo apt-get install -y ./baseline.deb
launch
sentinel="$XDG_DATA_HOME/cobun/chats/user-data"
printf '%s' 'keep-me' > "$sentinel"
sudo apt-get install -y "./$image"
test "$(dpkg-query -W -f='${Version}' cobun-desktop)" = "$version"
launch
test "$(cat "$sentinel")" = keep-me
sudo apt-get purge -y cobun-desktop
test ! -e /usr/bin/cobun-desktop
test ! -e /usr/lib/cobun-desktop
test "$(cat "$sentinel")" = keep-me

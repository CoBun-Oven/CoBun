# Sourced only by package scripts. State lives outside both the app and the user's cache.
PATH=/usr/bin:/bin:/usr/sbin:/sbin
export PATH
umask 077
state=/private/var/db/com.cobun-oven.desktop.upgrade
app=/Applications/CoBun.app
shim=/usr/local/bin/cobun

validate_destinations() {
    for path in /Applications /usr/local /usr/local/bin "$app" "$shim" "$state"; do
        [ ! -L "$path" ] || exit 1
    done
    [ ! -e "$app" ] || [ -d "$app" ] || exit 1
    [ ! -e "$shim" ] || [ -f "$shim" ] || exit 1
    [ ! -e "$state" ] || [ "$(/usr/bin/stat -f '%u:%Lp' "$state")" = "0:700" ] || exit 1
}

clear_snapshot() {
    /bin/rm -rf "$state"
}

# Retain the original snapshot through both restores. An interrupted repair can run again.
restore_previous() {
    validate_destinations
    [ -f "$state/pending" ] || exit 1
    for name in CoBun.app cobun; do
        if [ "$name" = CoBun.app ]; then
            destination=$app
        else
            destination=$shim
        fi
        /bin/rm -rf "$state/recover" "$state/rejected"
        if [ -f "$state/$name" ]; then
            /bin/cp -p "$state/$name" "$state/recover"
        elif [ -d "$state/$name" ]; then
            /usr/bin/ditto "$state/$name" "$state/recover"
        fi
        if [ -e "$destination" ]; then
            /bin/mv "$destination" "$state/rejected"
        fi
        if [ -e "$state/recover" ]; then
            /bin/mv "$state/recover" "$destination"
        fi
    done
    rm "$state/pending"
    clear_snapshot
}

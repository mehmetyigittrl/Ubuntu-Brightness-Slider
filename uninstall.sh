#!/usr/bin/env bash
# Undo install.sh: stop and remove the background pieces, take the wheel
# tweak back out of the extension, and restore the extension's own settings.
# The extension itself and ddcutil stay installed.
#
#   ./uninstall.sh          ask first
#   ./uninstall.sh --yes    do not ask
set -euo pipefail

UUID='display-brightness-ddcutil@themightydeity.github.com'
SCHEMA='org.gnome.shell.extensions.display-brightness-ddcutil'
UNITS=(ddc-brightness-fast.service ddc-brightness-fast-tweak.path ddc-brightness-fast-tweak.service)

DEST="${XDG_DATA_HOME:-$HOME/.local/share}/ddc-brightness-fast"
UNITS_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
EXTENSION="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/$UUID"
STATE_DIR="${XDG_CACHE_HOME:-$HOME/.cache}/ddc-brightness-fast"

assumed_yes=false
for option in "$@"; do
    case "$option" in
        -y|--yes) assumed_yes=true ;;
        *) printf 'usage: %s [--yes]\n' "$0" >&2; exit 2 ;;
    esac
done

if ! $assumed_yes; then
    if [ ! -t 0 ]; then
        printf 'refusing to remove anything without --yes when not interactive\n' >&2
        exit 1
    fi
    read -r -p "Remove $DEST, the background services and the wheel tweak? [y/N] " answer
    case "$answer" in
        [yY]*) ;;
        *) echo "cancelled"; exit 1 ;;
    esac
fi

echo "==> Background services"
if systemctl --user show-environment >/dev/null 2>&1; then
    systemctl --user disable --now "${UNITS[@]}" 2>/dev/null || true
fi
for unit in "${UNITS[@]}"; do
    rm -f "$UNITS_DIR/$unit"
done
if systemctl --user show-environment >/dev/null 2>&1; then
    systemctl --user daemon-reload
fi

echo "==> GNOME extension"
if [ -x "$DEST/reapply-tweak" ]; then
    "$DEST/reapply-tweak" --remove | while IFS= read -r line; do echo "    $line"; done ||
        echo "    could not take the tweak out everywhere, see above"
fi
schemas="$EXTENSION/schemas"
if [ -f "$schemas/gschemas.compiled" ]; then
    path="$(gsettings --schemadir "$schemas" get "$SCHEMA" ddcutil-binary-path)"
    args="$(gsettings --schemadir "$schemas" get "$SCHEMA" ddcutil-additional-args)"
    if [ "$path" = "'$DEST/ddcutil-fast'" ]; then
        gsettings --schemadir "$schemas" reset "$SCHEMA" ddcutil-binary-path
    fi
    if [ "$args" = "'--noverify'" ]; then
        gsettings --schemadir "$schemas" reset "$SCHEMA" ddcutil-additional-args
    fi
fi

rm -rf "$DEST"
rm -f "$STATE_DIR/tweak-status"
rmdir "$STATE_DIR" 2>/dev/null || true

echo
echo "Done. Log out and back in to make GNOME load the extension without the tweak."

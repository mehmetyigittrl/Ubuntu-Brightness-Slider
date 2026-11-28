#!/usr/bin/env bash
# Install or update everything this repository holds.
#
#   ./install.sh            install or update
#   ./install.sh --dry-run  only show what would happen
#   ./install.sh --with-extension   also fetch and install the GNOME extension if it is missing
#
# Needs no administrator rights and can be run again at any time; after a
# "git pull" is exactly how an update is applied. The settings in wheel.json
# are kept.
set -euo pipefail

UUID='display-brightness-ddcutil@themightydeity.github.com'
SCHEMA='org.gnome.shell.extensions.display-brightness-ddcutil'
UNITS=(ddc-brightness-fast.service ddc-brightness-fast-tweak.path ddc-brightness-fast-tweak.service)
PYTHON=/usr/bin/python3

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEST="${XDG_DATA_HOME:-$HOME/.local/share}/ddc-brightness-fast"
UNITS_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
EXTENSION="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/$UUID"

DRY_RUN=false
with_extension=false
for option in "$@"; do
    case "$option" in
        --dry-run) DRY_RUN=true ;;
        --with-extension) with_extension=true ;;
        *) printf 'usage: %s [--dry-run] [--with-extension]\n' "$0" >&2; exit 2 ;;
    esac
done

step() { printf '\n==> %s\n' "$*"; }
note() { printf '    %s\n' "$*"; }
run() {
    if $DRY_RUN; then
        printf '    would run:'
        printf ' %q' "$@"
        printf '\n'
    else
        "$@"
    fi
}
has_user_services() { systemctl --user show-environment >/dev/null 2>&1; }

[ -x "$PYTHON" ] || { printf 'needs %s\n' "$PYTHON" >&2; exit 1; }

daemon_changed=false
fresh_extension=false
tweak_output=''
tweak_failed=false

step "Files -> $DEST"
run install -d "$DEST"
for name in daemon.py ddcutil-fast reapply-tweak fineScroll.js; do
    mode=755
    case "$name" in *.js) mode=644 ;; esac
    if [ -f "$DEST/$name" ] && cmp -s "$HERE/bin/$name" "$DEST/$name"; then
        continue
    fi
    run install -m "$mode" "$HERE/bin/$name" "$DEST/$name"
    if [ "$name" = daemon.py ]; then daemon_changed=true; fi
done
if [ -e "$DEST/wheel.json" ]; then
    note "keeping the settings in $DEST/wheel.json"
else
    run install -m 644 "$HERE/config/wheel.json" "$DEST/wheel.json"
fi

step "Background services -> $UNITS_DIR"
run install -d "$UNITS_DIR"
for unit in "${UNITS[@]}"; do
    if [ -f "$UNITS_DIR/$unit" ] && cmp -s "$HERE/systemd/$unit" "$UNITS_DIR/$unit"; then
        continue
    fi
    run install -m 644 "$HERE/systemd/$unit" "$UNITS_DIR/$unit"
done
if has_user_services; then
    run systemctl --user daemon-reload
    run systemctl --user enable --now "${UNITS[@]}"
    if $daemon_changed && systemctl --user is-active --quiet "${UNITS[0]}"; then
        note "the helper itself changed, so it is restarted"
        run systemctl --user restart "${UNITS[0]}"
    fi
else
    note "no user service manager here, so this part was skipped"
fi

# GNOME Shell loads an extension's code only at login, so a fresh install
# needs one log out and back in before it shows up.
fetch_extension() {
    note "the extension is not installed; fetching it from extensions.gnome.org"
    if $DRY_RUN; then
        note "would download it and run: gnome-extensions install"
        fresh_extension=true
        return
    fi
    local major info download work
    major="$(gnome-shell --version | awk '{print $3}' | cut -d. -f1)"
    info="$(curl -fsSL --max-time 30 \
        "https://extensions.gnome.org/extension-info/?uuid=$UUID&shell_version=$major")" || {
        note "could not reach extensions.gnome.org"
        return 1
    }
    download="$(printf '%s' "$info" |
        "$PYTHON" -c 'import json, sys; print(json.load(sys.stdin)["download_url"])')"
    work="$(mktemp -d)"
    if ! curl -fsSL --max-time 60 -o "$work/extension.zip" "https://extensions.gnome.org$download"; then
        rm -rf "$work"
        note "could not download the extension"
        return 1
    fi
    mkdir -p "$(dirname "$EXTENSION")"    # gnome-extensions does not create the folder itself
    # this function runs as part of an "or", where bash does not stop on errors by itself
    if ! gnome-extensions install --force "$work/extension.zip"; then
        rm -rf "$work"
        note "GNOME's own installer refused; try installing the extension from the website"
        return 1
    fi
    rm -rf "$work"
    fresh_extension=true
}

# The extension only needs two settings: use the fast stand-in, and skip its
# own read-back (the helper has a better one). Anything else was set on
# purpose and is left alone.
configure_extension() {
    local schemas="$EXTENSION/schemas" path args
    if [ ! -f "$schemas/gschemas.compiled" ]; then
        run glib-compile-schemas "$schemas"
    fi
    if $DRY_RUN; then
        note "would point the extension at $DEST/ddcutil-fast and run $DEST/reapply-tweak"
        return
    fi
    path="$(gsettings --schemadir "$schemas" get "$SCHEMA" ddcutil-binary-path)"
    args="$(gsettings --schemadir "$schemas" get "$SCHEMA" ddcutil-additional-args)"
    case "$path" in
        "'/usr/bin/ddcutil'"|"'$DEST/ddcutil-fast'")
            gsettings --schemadir "$schemas" set "$SCHEMA" ddcutil-binary-path "$DEST/ddcutil-fast"
            ;;
        *) note "the extension already uses $path as its ddcutil; leaving that alone" ;;
    esac
    case "$args" in
        "''"|"'--noverify'")
            gsettings --schemadir "$schemas" set "$SCHEMA" ddcutil-additional-args '--noverify'
            ;;
        *) note "the extension already passes $args to ddcutil; leaving that alone" ;;
    esac
    if tweak_output="$("$DEST/reapply-tweak" --no-notify)"; then
        :
    else
        tweak_failed=true
    fi
    printf '%s\n' "$tweak_output" | while IFS= read -r line; do note "$line"; done
}

step "GNOME extension"
if ! command -v gnome-shell >/dev/null 2>&1 || ! command -v gnome-extensions >/dev/null 2>&1; then
    note "GNOME Shell is not installed here, so this part was skipped"
elif [ ! -d "$EXTENSION" ]; then
    if $with_extension; then
        fetch_extension || exit 1
        configure_extension
    else
        # never replace an extension unasked: this is opt-in, see --with-extension
        note "the extension is not installed here. Either install it from"
        note "    https://extensions.gnome.org/extension/2645/brightness-control-using-ddcutil/"
        note "or run: $0 --with-extension"
        note "then log out and back in, and run $0 again"
    fi
else
    configure_extension
fi

step "Result"
if $DRY_RUN; then
    note "dry run: nothing was changed"
    exit 0
fi
if $tweak_failed; then
    note "the wheel tweak could not be added; the sliders still work, with 2 levels per wheel click"
fi
if $fresh_extension || printf '%s\n' "$tweak_output" | grep -q 'tweak added'; then
    note "files of the extension changed on disk: log out and back in to make GNOME load them"
else
    note "nothing in the extension changed, so no logout is needed"
fi
if has_user_services; then
    for unit in "${UNITS[@]}"; do
        printf '    %-36s %s\n' "$unit" "$(systemctl --user is-active "$unit" 2>/dev/null || true)"
    done
fi
if command -v ddcutil >/dev/null 2>&1; then
    found="$(timeout 20 ddcutil detect --brief 2>/dev/null | grep -c '^Display' || true)"
    note "monitors that answer to ddcutil: $found"
    if [ "$found" = 0 ]; then
        note "none found: the monitor's own menu must have DDC/CI enabled, see the README"
    fi
else
    note "ddcutil is not installed: sudo apt install ddcutil"
fi
[ "$tweak_failed" = false ]

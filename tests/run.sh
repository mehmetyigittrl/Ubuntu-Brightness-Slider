#!/usr/bin/env bash
# Run every test. Safe to run at any time: nothing here touches the installed
# helper, the real extension or a monitor.
set -u

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
status=0

echo "== helper: request handling"
/usr/bin/python3 -IS "$HERE/daemon.test.py" || status=1

echo
echo "== wheel logic, in GNOME's own JavaScript engine"
if [ -x /usr/bin/gjs ] && ls -d /usr/lib/x86_64-linux-gnu/mutter-*/ >/dev/null 2>&1; then
    MUTTER="$(ls -d /usr/lib/x86_64-linux-gnu/mutter-*/ | sort -V | tail -1)"
    SCRATCH="$(mktemp -d)"
    output="$(env -u DISPLAY -u WAYLAND_DISPLAY XDG_DATA_HOME="$SCRATCH" \
        GI_TYPELIB_PATH="${MUTTER}:/usr/lib/gnome-shell" LD_LIBRARY_PATH="${MUTTER}" \
        /usr/bin/gjs -m "$HERE/fine-scroll.test.js" 2>&1)"
    code=$?
    rm -rf "$SCRATCH"
    # keep the test's own verdict, not the filter's
    printf '%s\n' "$output" | grep -v -E 'GLib-GIRepository-WARNING|^\s*$|fine scroll unavailable \(already destroyed\)'
    [ "$code" -eq 0 ] || status=1
else
    echo "   skipped: needs gjs and GNOME's type descriptions, which come with GNOME Shell"
fi

echo
echo "== wheel tweak: putting it in and taking it out"
bash "$HERE/reapply.sh" || status=1

echo
echo "== installer: GNOME's list of enabled extensions"
bash "$HERE/extension-list.sh" || status=1

exit "$status"

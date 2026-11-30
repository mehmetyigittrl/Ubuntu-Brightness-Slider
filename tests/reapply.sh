#!/usr/bin/env bash
# Exercises bin/reapply-tweak on scratch copies. Nothing here touches the real
# extension: the script is pointed at a throw-away data folder.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
SCRIPT="$ROOT/bin/reapply-tweak"
FIXTURE="$HERE/fixtures/minimal-extension.js"
UUID='display-brightness-ddcutil@themightydeity.github.com'
MARKER='attachFineScroll(slider) {'

SCRATCH="$(mktemp -d)"
trap 'rm -rf "$SCRATCH"' EXIT
export XDG_DATA_HOME="$SCRATCH/data" XDG_CACHE_HOME="$SCRATCH/cache"
INSTALLED="$XDG_DATA_HOME/gnome-shell/extensions/$UUID"
DOWNLOADED="$XDG_DATA_HOME/gnome-shell/extension-updates/$UUID"
failures=0
output=''
status=0

make_copy() {    # make_copy DIRECTORY [main file]
    mkdir -p "$1"
    cp "${2:-$FIXTURE}" "$1/extension.js"
    printf '{"version": 1}\n' > "$1/metadata.json"
}
run() { output="$("$SCRIPT" --no-notify "$@")" && status=0 || status=$?; }
expect() {       # expect DESCRIPTION EXPECTED ACTUAL
    if [ "$2" = "$3" ]; then
        echo "PASS  $1"
    else
        echo "FAIL  $1"
        echo "      got      $3"
        echo "      expected $2"
        failures=$((failures + 1))
    fi
}
yesno() { if eval "$1"; then echo yes; else echo no; fi; }

make_copy "$INSTALLED"
run
expect "an untouched extension gets the tweak" "installed extension: tweak added" "$output"
expect "...and that succeeds" 0 "$status"
expect "the edits are in the file" yes "$(yesno "grep -q '$MARKER' '$INSTALLED/extension.js'")"
expect "fineScroll.js is placed next to it" yes "$(yesno "[ -f '$INSTALLED/fineScroll.js' ]")"
expect "the untouched original is kept in the cache folder, not beside the code" yes \
    "$(yesno "cmp -s '$XDG_CACHE_HOME/ddc-brightness-fast/extension.js.upstream-1' '$FIXTURE'")"
expect "nothing is written next to the script" 0 \
    "$(find "$ROOT/bin" -name 'extension.js*' -o -name '__pycache__' | wc -l)"
env -u DISPLAY -u WAYLAND_DISPLAY gjs -m "$INSTALLED/extension.js" >/dev/null 2>&1
expect "the result runs" 0 "$?"
cp "$INSTALLED/extension.js" "$SCRATCH/patched.js"

run
expect "a second run changes nothing" "installed extension: tweak already present" "$output"
cmp -s "$INSTALLED/extension.js" "$SCRATCH/patched.js"
expect "...and leaves the file alone" 0 "$?"

printf '// an outdated copy\n' > "$INSTALLED/fineScroll.js"
run
expect "an outdated fineScroll.js is replaced, and that is reported" \
    "installed extension: tweak already present, fineScroll.js updated" "$output"
cmp -s "$INSTALLED/fineScroll.js" "$ROOT/bin/fineScroll.js"
expect "...with the project's copy" 0 "$?"

make_copy "$DOWNLOADED"
run
expect "a downloaded update gets the tweak too" \
    "$(printf 'installed extension: tweak already present\ndownloaded update: tweak added')" "$output"
cmp -s "$DOWNLOADED/extension.js" "$SCRATCH/patched.js"
expect "both copies are identical afterwards" 0 "$?"

# a version whose code has moved
grep -v '^let monitorSignals = {};$' "$FIXTURE" > "$SCRATCH/one-line-missing.js"
make_copy "$DOWNLOADED" "$SCRATCH/one-line-missing.js"
cp "$DOWNLOADED/extension.js" "$SCRATCH/before.js"
run
expect "a copy whose code moved is not patched" 1 "$status"
cmp -s "$DOWNLOADED/extension.js" "$SCRATCH/before.js"
expect "...and stays exactly as it was" 0 "$?"
case "$output" in *'tweak NOT applied'*) said=yes ;; *) said=no ;; esac
expect "...and says so" yes "$said"
case "$output" in *'installed extension: tweak already present'*) said=yes ;; *) said=no ;; esac
expect "the good copy is not held back by it" yes "$said"

{ cat "$FIXTURE"; printf 'let monitorSignals = {};\n'; } > "$SCRATCH/one-line-twice.js"
make_copy "$DOWNLOADED" "$SCRATCH/one-line-twice.js"
run
expect "a line that appears twice is not guessed" 1 "$status"

# taking it back out
make_copy "$DOWNLOADED"
run --remove
expect "the tweak can be taken out" \
    "$(printf 'installed extension: tweak taken out\ndownloaded update: tweak taken out')" "$output"
expect "...and that succeeds" 0 "$status"
cmp -s "$INSTALLED/extension.js" "$FIXTURE"
expect "the file is exactly the original again" 0 "$?"
expect "fineScroll.js is gone" no "$(yesno "[ -e '$INSTALLED/fineScroll.js' ]")"

run --remove
expect "taking it out again is harmless" 0 "$status"
run
expect "and it can be added again" \
    "$(printf 'installed extension: tweak added\ndownloaded update: tweak added')" "$output"
cmp -s "$INSTALLED/extension.js" "$SCRATCH/patched.js"
expect "with the same result as before" 0 "$?"

# the real thing: round-trip a copy of the installed extension, if it is there
REAL="${HOME}/.local/share/gnome-shell/extensions/$UUID"
if [ -f "$REAL/extension.js" ] && grep -q "$MARKER" "$REAL/extension.js"; then
    rm -rf "$INSTALLED" "$DOWNLOADED"
    mkdir -p "$INSTALLED"
    cp -r "$REAL/." "$INSTALLED/"
    run --remove
    expect "the real installed extension: tweak taken out of a copy" 0 "$status"
    run
    expect "the real installed extension: added back" "installed extension: tweak added" "$output"
    cmp -s "$INSTALLED/extension.js" "$REAL/extension.js"
    expect "and identical to the file in use, byte for byte" 0 "$?"
else
    echo "SKIP  round trip of the real extension (it is not installed here)"
fi

if [ "$failures" -ne 0 ]; then
    echo
    echo "$failures FAILED"
    exit 1
fi
echo
echo "ALL PASSED"

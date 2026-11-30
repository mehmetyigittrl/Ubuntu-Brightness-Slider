#!/usr/bin/env bash
# Exercises bin/extension-list, which edits GNOME's list of enabled extensions.
set -u

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$HERE/../bin/extension-list"
failures=0
output=''
status=0

run() {    # run CURRENT-LIST ACTION UUID
    output="$(printf '%s\n' "$1" | "$SCRIPT" "$2" "${3-}" 2>/dev/null)" && status=0 || status=$?
}
expect() { # expect DESCRIPTION EXPECTED ACTUAL
    if [ "$2" = "$3" ]; then
        echo "PASS  $1"
    else
        echo "FAIL  $1"
        echo "      got      $3"
        echo "      expected $2"
        failures=$((failures + 1))
    fi
}

run "@as []" add u@x
expect "an empty list gets the extension" "['u@x']" "$output"
run "['a@b']" add u@x
expect "so does a list that has others" "['a@b', 'u@x']" "$output"
run "['a@b', 'u@x']" add u@x
expect "a list that already has it is left alone" "" "$output"
expect "...and that is not an error" 0 "$status"
run "['u@x']" add u@x
expect "the same when it is the only one" "" "$output"
run "['a@b', 'u@x']" remove u@x
expect "it can be taken out" "['a@b']" "$output"
run "['a@b']" remove u@x
expect "taking out what is not there changes nothing" "" "$output"
run "@as []" remove u@x
expect "the same for an empty list" "" "$output"

run "not a list" add u@x
expect "something that is not a list is refused" 1 "$status"
expect "...and nothing is printed that could be set" "" "$output"
run "[1, 2]" add u@x
expect "a list of other things than names is refused" 1 "$status"
run "" add u@x
expect "no input at all is refused" 1 "$status"
run "['a@b']" toggle u@x
expect "an unknown action is refused" 2 "$status"
run "['a@b']" add ""
expect "an empty extension name is refused" 2 "$status"
run "['a@b']" add "no-at-sign"
expect "a name without the usual shape is refused" 2 "$status"
run "['a@b']" add "u@x';Injected: 1"
expect "and one with other characters in it" 2 "$status"

if [ "$failures" -ne 0 ]; then
    echo
    echo "$failures FAILED"
    exit 1
fi
echo
echo "ALL PASSED"

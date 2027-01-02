#!/bin/bash
# The workers use isolated fixture directories and the Swift store uses its own local relay.
set -eu
cd "$(dirname "$0")"

bash ../ios/tests/store.sh &
store=$!
node --test test/*.test.mjs &
tests=$!

# Always join both children and propagate failures from every check.
status=0
vp run build || status=$?
wait "$tests" || status=$?
wait "$store" || status=$?
exit "$status"

#!/usr/bin/env bash
# Test only the synthetic profile, on a private session bus and ephemeral HOME.
set -euo pipefail
binary=$(cargo test --locked -p second-brain --lib --no-run --message-format=json | python3 -c '
import json,sys
for line in sys.stdin:
    v=json.loads(line)
    if v.get("target",{}).get("name")=="second_brain_lib" and v.get("executable"):
        print(v["executable"])')
test -x "$binary"
sandbox=$(mktemp -d)
trap 'rm -rf -- "$sandbox"' EXIT
mkdir -m 700 "$sandbox/run"
env -i HOME="$sandbox" XDG_RUNTIME_DIR="$sandbox/run" PATH=/usr/bin:/bin CORTEX_DISPOSABLE_KEYRING=1 \
 dbus-run-session -- bash -ec '
   printf "%s" "synthetic-only" | gnome-keyring-daemon --unlock --components=secrets >/dev/null
   "$1" --ignored --exact google::store::isolated_secret_service_roundtrip
 ' test "$binary"

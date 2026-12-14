#!/bin/bash
# Exercise the Swift client against a throwaway vault and an isolated Serve config.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ ! -x target/debug/cortex || ! -f dist/index.html ]]; then
    echo "Build the host with cargo build -p cortex-cli and npm run build first." >&2
    exit 1
fi
root=$(mktemp -d)
pid=
cleanup() {
    if [[ -n "$pid" ]]; then
        kill -INT "$pid" 2>/dev/null || true
        wait "$pid" || true
    fi
    rm -rf "$root"
}
trap cleanup EXIT
HOME="$root" target/debug/cortex init "$root/Fieldnotes"
HOME="$root" target/debug/cortex --vault "$root/Fieldnotes" serve --port 0 --token >"$root/serve.log" 2>&1 &
pid=$!
for ((i=0; i<100; i++)); do
    if grep -q 'pairing ' "$root/serve.log"; then break; fi
    sleep 0.1
done
port=$(sed -n 's/^Serving Fieldnotes at http:\/\/127\.0\.0\.1://p' "$root/serve.log")
code=$(awk '$1 == "pairing" {print $2}' "$root/serve.log")
if [[ -z "$port" || -z "$code" ]]; then
    echo "The temporary Cortex server did not start." >&2
    exit 1
fi
CORTEX_TEST_PORT="$port" CORTEX_TEST_CODE="$code" swift test --package-path ios

#!/bin/sh
# Installs Latch into a temporary folder and checks the installed copy works on its own.
set -eu
cd "$(dirname "$0")/.."
work=$(mktemp -d)
pid=
cleanup() { [ -z "$pid" ] || kill "$pid" 2>/dev/null || true; rm -rf "$work"; }
trap cleanup EXIT
# Keep the checkout's dependencies: this runs from a development tree.
LATCH_KEEP_DEPS=1 LATCH_PREFIX="$work/prefix" ./install.sh
latch="$work/prefix/bin/latch"
"$latch" --version
"$latch" help | grep -q 'latch connect'
port=$((20000 + $$ % 20000))
(cd "$work" && LATCH_HOME="$work/home" exec "$latch" start --allow-loopback --origin "http://127.0.0.1:$port" --port "$port" >"$work/log" 2>&1) &
pid=$!
for _ in $(seq 1 50); do curl -fs "http://127.0.0.1:$port/" -o "$work/page" && break; sleep 0.2; done
grep -q '<div id=' "$work/page"
# The trimmed terminal library must still start a real program.
(cd "$work/prefix/lib/node_modules/latch-terminal" && node -e '
const shell = require("node-pty").spawn("/bin/echo", ["latch-pty-ok"], {});
let out = "";
shell.onData(data => { out += data; });
shell.onExit(() => setTimeout(() => process.exit(out.includes("latch-pty-ok") ? 0 : 1), 100));
')
echo "Package smoke test passed."

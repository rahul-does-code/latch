#!/bin/sh
# Builds Latch from this folder and installs the `latch` command for your user. Safe to run again to upgrade.
set -eu
cd "$(dirname "$0")"

fail() { printf '\n%s\n' "$1" >&2; exit 1; }

[ "$(uname)" = Darwin ] || fail "Latch runs on macOS only."
[ "$(id -u)" != 0 ] || fail "Run ./install.sh as your normal user, without sudo."
command -v node >/dev/null 2>&1 || fail "Node.js is not installed. Get version 22 or newer from https://nodejs.org, then run ./install.sh again."
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' ||
  fail "Node.js $(node -v) is too old. Install version 22 or newer from https://nodejs.org."
command -v npm >/dev/null 2>&1 || fail "npm is not installed. It comes with Node.js from https://nodejs.org."

prefix=${LATCH_PREFIX:-$(npm prefix -g)}
mkdir -p "$prefix" 2>/dev/null || true
if [ -d "$prefix/lib" ]; then target="$prefix/lib"; else target="$prefix"; fi
[ -w "$target" ] || fail "npm cannot install into $prefix without administrator rights.
Install into your home folder instead:
  LATCH_PREFIX=\"\$HOME/.local\" ./install.sh"

echo "Downloading dependencies..."
npm ci --no-audit --no-fund --loglevel=error
npm ci --prefix daemon --no-audit --no-fund --loglevel=error
echo "Building..."
npm run build --loglevel=error >/dev/null
npm run build --prefix daemon --loglevel=error >/dev/null

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
(cd daemon && npm pack --pack-destination "$work" --loglevel=error >/dev/null)
echo "Installing..."
npm install -g --prefix "$prefix" --no-audit --no-fund --loglevel=error "$work"/latch-terminal-*.tgz

# Drop what only other systems and compiling need; the terminal library ships all of it.
pty="$prefix/lib/node_modules/latch-terminal/node_modules/node-pty"
rm -rf "$pty"/prebuilds/win32-* "$pty/third_party" "$pty/deps" "$pty/src"
# The build downloads are far bigger than Latch itself. LATCH_KEEP_DEPS=1 keeps them for development.
[ "${LATCH_KEEP_DEPS:-}" = 1 ] || rm -rf node_modules daemon/node_modules dist daemon/dist

echo
echo "Installed Latch $("$prefix/bin/latch" --version)."
echo
"$prefix/bin/latch" doctor || true
case ":$PATH:" in
  *":$prefix/bin:"*) ;;
  *) printf '\nAdd Latch to your PATH, then open a new Terminal window:\n  echo '\''export PATH="%s/bin:$PATH"'\'' >> ~/.zshrc\n' "$prefix" ;;
esac

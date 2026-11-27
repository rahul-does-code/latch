#!/bin/sh
# Every check a change must pass before merging. CI (.github/workflows/ci.yml) runs the same steps.
set -eu
cd "$(dirname "$0")/.."
npm run lint
npm run typecheck
npm test
npm run build
npm run typecheck --prefix daemon
npm test --prefix daemon
npm run build --prefix daemon
echo "All checks passed."

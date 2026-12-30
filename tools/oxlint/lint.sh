#!/usr/bin/env bash
# Lints and type-checks this repo and our agent extensions, or only the files given.
set -euo pipefail
cd "$(dirname -- "$0")/../.."
bun install --cwd tools/oxlint --frozen-lockfile --ignore-scripts --silent
# The Effect build of Oxlint looks for oxlint from here; it is installed in tools/oxlint.
export NODE_PATH="$PWD/tools/oxlint/node_modules"
[ $# -gt 0 ] || set -- src home
exec "$NODE_PATH/.bin/effect-tsgo" oxlint --type-check "$@"

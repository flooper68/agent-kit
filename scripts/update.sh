#!/bin/sh
# Brings what is merged to the services of all machines: `bun run update`. On a
# Mac `bun run update:mac` brings the app too. Takes the options of
# `agent-kit update --all`. It waits while a thread works on one of them.
set -eu
cd "$(dirname "$0")/.."
stop() {
  echo "$1" >&2
  exit 1
}
# Inside a thread it would wait for its own turn: the service runs this again
# when that turn has ended, and tells the thread how it went.
[ -z "${AGENT_KIT_THREAD:-}" ] || exec agent-kit update --all "$@"
[ -z "${AGENT_KIT_HOME:-}" ] || stop "AGENT_KIT_HOME is set: this updates the installed services only. Unset it first."
[ -z "$(git status --porcelain)" ] || stop "There are changes here that are not committed."
[ "$(git branch --show-current)" = main ] || stop "This is not the branch main."
git pull --ff-only
[ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || stop "main has commits here that are not merged."

bun install --frozen-lockfile
bun run check
node apps/service/dist/agent-kit.js update --all "$@"
echo "Updated to $(git rev-parse --short HEAD)."

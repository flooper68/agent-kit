#!/bin/sh
# Brings what is merged to the app on this Mac and to the services of all
# machines: `bun run update:mac`. Takes the options of `agent-kit update --all`.
# It waits while a thread works on one of them.
set -eu
cd "$(dirname "$0")/.."
stop() {
  echo "$1" >&2
  exit 1
}
[ "$(uname)" = Darwin ] || stop "This builds the Mac app. Run it on a Mac."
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
bun run --cwd apps/desktop package

# Waits while a thread works on one of the machines. The app follows.
node apps/service/dist/agent-kit.js update --all "$@"

new="apps/desktop/dist/mac-arm64/Agent Kit.app"
app="/Applications/Agent Kit.app"
running() { pgrep -f "^$app/Contents/MacOS/" >/dev/null; }
pkill -TERM -f "^$app/Contents/MacOS/" || true
for _ in 1 2 3 4 5 6 7 8 9 10; do
  running || break
  sleep 1
done
running && stop "The app does not close. Quit it, then copy $new to /Applications."
rm -rf "$app"
ditto "$new" "$app"
open "$app"
echo "Updated to $(git rev-parse --short HEAD). macOS may ask for your password: choose Always Allow."

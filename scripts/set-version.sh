#!/bin/sh
# Gives the service, the app and the command a new version, when a version of
# Agent Kit closes: `bun run set-version 0.3.0`. They all read it from their
# package.json.
set -eu
cd "$(dirname "$0")/.."
echo "$1" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || {
  echo "A version looks like 0.3.0." >&2
  exit 1
}
for file in package.json apps/*/package.json packages/*/package.json; do
  node -e '
    const fs = require("node:fs");
    const [file, version] = process.argv.slice(1);
    const json = JSON.parse(fs.readFileSync(file, "utf8"));
    json.version = version;
    fs.writeFileSync(file, JSON.stringify(json, null, 2) + "\n");
  ' "$file" "$1"
done
echo "Agent Kit is $1 now. Commit it, and update the machines on the owner's word."

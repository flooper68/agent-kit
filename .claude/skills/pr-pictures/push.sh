#!/bin/bash
# push.sh <pull request number> <picture or recording>...
# Adds the pictures to the orphan branch pr-evidence under pr-<number>/ through a
# temporary index, so the working tree and the current branch stay as they are.
set -euo pipefail
n=$1; shift
files=()
for f in "$@"; do files+=("$(realpath "$f")"); done
twice=$(for f in "${files[@]}"; do basename "$f"; done | sort | uniq -d)
[ -z "$twice" ] || { echo "two files have the same name, give each its own: $twice" >&2; exit 1; }
for f in "${files[@]}"; do
  case $f in
    *.mp4 | *.webm | *.mov | *.gif) most=10000000 ;;
    *) most=300000 ;;
  esac
  [ "$(wc -c < "$f")" -le "$most" ] || { echo "larger than $most bytes: $f" >&2; exit 1; }
done
cd "$(dirname "$0")"
cd "$(git rev-parse --show-toplevel)"
repo=$(gh repo view --json nameWithOwner --jq .nameWithOwner)
export GIT_INDEX_FILE=$(mktemp -u)
trap 'rm -f "$GIT_INDEX_FILE"' EXIT
parent=$(git ls-remote origin refs/heads/pr-evidence | cut -f1)
if [ -n "$parent" ]; then
  git fetch -q origin pr-evidence
  git read-tree "$parent"
else
  git read-tree --empty
fi
for f in "${files[@]}"; do
  blob=$(git hash-object -w "$f")
  git update-index --add --cacheinfo "100644,$blob,pr-$n/$(basename "$f")"
done
tree=$(git write-tree)
msg="chore: pictures of pull request $n"
if [ -n "$parent" ]; then
  commit=$(git commit-tree "$tree" -p "$parent" -m "$msg")
else
  commit=$(git commit-tree "$tree" -m "$msg")
fi
git push -q origin "$commit:refs/heads/pr-evidence"
for f in "${files[@]}"; do
  echo "https://github.com/$repo/raw/pr-evidence/pr-$n/$(basename "$f")"
done

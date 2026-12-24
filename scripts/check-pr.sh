#!/bin/bash
# check-pr.sh [<base ref>]
#
# Checks a pull request (docs/processes/git.md, or docs/process.md in a small repository):
#   1. PR_TITLE, when set, has the form type(scope): outcome and at most 72 characters;
#   2. no commit since <base ref> (default origin/main) credits an AI agent;
#   3. PR_BODY, when set, does not credit an AI agent.
# Run by .github/workflows/pull-request.yml. The same file in every repository that uses the
# process: change it in the Cloudflare Starter first.
set -uo pipefail
export LC_ALL=C # the same character classes on macOS and Linux

base=${1:-origin/main}
agents='claude|anthropic|codex|openai|chatgpt|copilot|gemini|antigravity|cursor|devin'
failed=0
fail() {
  echo "::error::$1"
  failed=1
}

# Prints the lines of standard input that credit an agent: a co-author line, a "Generated with"
# line, a sentence such as "This commit was written by <agent>", or a link to a session. The first
# two may follow a sentence, a list mark, a quote mark, an emoji or an HTML tag.
credits() {
  local lead='(^|[.!?][[:space:]]+)([^[:alnum:]<]|<[^>]*>)*'
  local made='(generated|written|created|authored) (with|by|using) [^[:alnum:]]*((the )?(help|assistance) of )?((github|google) )?[^[:alnum:]]*'
  local work='(pull request|pr|commit|change|patch|code|description|message)s?( (was|were|is|are))?'
  grep -iE "${lead}co-authored-by:.*($agents|[^[:alpha:]]agent([^[:alpha:]]|$))|${lead}${made}($agents)|(^|[^[:alpha:]])${work} ${made}($agents)|^[[:space:]]*(claude|codex)-session:|claude\.ai/code/session|chatgpt\.com/codex/"
}

if [ -n "${PR_TITLE:-}" ]; then
  PR_TITLE=$(printf '%s' "$PR_TITLE" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')
  # The outcome starts in lower case or with a name in capitals, such as MCP or D1.
  form='^(feat|fix|docs|refactor|test|chore|ci)(\([a-z0-9-]+(,[a-z0-9-]+)*\))?!?: ([a-z0-9`]|[A-Z][A-Z0-9]).*[^.]$'
  if ! printf '%s\n' "$PR_TITLE" | grep -Eq "$form"; then
    fail "The title must look like 'feat(web): the outcome in lower case', without a full stop."
  fi
  # Bytes that do not continue a UTF-8 character: one per character.
  length=$(printf '%s' "$PR_TITLE" | tr -d '\200-\277' | wc -c | tr -d ' ')
  if [ "$length" -gt 72 ]; then
    fail "The title has $length characters; at most 72."
  fi
fi

if ! commits=$(git rev-list "$base..HEAD" 2>&1); then
  echo "::error::Cannot read the commits since $base: $commits"
  exit 2
fi
for sha in $commits; do
  short=$(git log -1 --format=%h "$sha")
  people=$(git log -1 --format='%an <%ae>%n%cn <%ce>' "$sha")
  if printf '%s\n' "$people" | grep -iqE "$agents|(^|[^[:alpha:]])agent([^[:alpha:]]|$)"; then
    fail "Commit $short names an AI agent as its author or committer."
  fi
  if git log -1 --format=%B "$sha" | credits >/dev/null; then
    fail "The message of commit $short credits an AI agent."
  fi
done

if [ -n "${PR_BODY:-}" ] && printf '%s\n' "$PR_BODY" | credits >/dev/null; then
  fail "The description credits an AI agent."
fi

if [ "$failed" = 0 ]; then
  echo "The title and the authorship are in order."
fi
exit "$failed"

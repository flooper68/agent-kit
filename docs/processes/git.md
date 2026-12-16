# Git and pull requests

Read this before any commit, branch, pull request or merge.

## Titles

Commits and pull requests:

```
<type>(<scope>): <outcome>
```

- **type:** `feat` new behaviour; `fix` a correction; `docs` documentation
  only; `refactor` no change in behaviour; `test` tests only; `chore` tooling
  and upkeep; `ci` the checks.
- **scope:** the part that changes, from the table below. When a change touches
  two parts, use the one that matters most. When it touches everything, leave
  the scope out: `feat: …`.
- **outcome:** what is true after the change. Lower case, present tense, no
  full stop. Say what a person or agent gets, not what was edited. At most 72
  characters for the whole title.
- **`!`** after the scope when an older app or service no longer works with the
  new one, for example a required protocol field: `feat(protocol)!: …`. The
  body says what breaks.

| Scope                            | Part                                                             |
| -------------------------------- | ---------------------------------------------------------------- |
| `desktop`                        | The Electron app, `apps/desktop`                                 |
| `service`                        | The service on each machine, `apps/service`, except the adapters |
| `claude`, `codex`, `antigravity` | One adapter of the service                                       |
| `protocol`                       | `packages/protocol`                                              |
| `ui`                             | `packages/ui` and `apps/storybook`                               |
| `cli`                            | The `agent-kit` command                                          |
| `site`                           | `apps/site`                                                      |
| `docs`                           | `docs/`, README, AGENTS.md                                       |
| `ci`                             | `.github/`                                                       |
| `deps`                           | Dependencies only                                                |
| `release`                        | Closing a version: `chore(release): 0.3.0`                       |

Examples:

- `feat(desktop): the composer shows the threads that run below it`
- `fix(codex): a web search keeps the pages it opened`
- `feat(protocol)!: a thread says which agent of a project it belongs to`
- `docs: how to pair a second machine`

The CI check `title` enforces the form and the length.

## The step

Agent Kit has no issue tracker; the plan is in Brain. A change that belongs to
a planned feature or step names it on the `Step:` line of the pull request,
under "What and why". At the merge that line becomes the last line of the
squashed commit:

```
Step: 0.3/lineage-card
```

The value is the version and the slug of the feature's Brain page. A fix found
in QA names its finding: `Step: qa/QA-27`, and the owner's ticket its number:
`Step: ticket/T-5`. Work outside any plan deletes the
line. No Brain links in this repository: the slug is enough to find the page.

## Branches

```
<type>/<version>-<slug>      feat/0.3-lineage-card
<type>/<slug>                fix/codex-web-pages
```

Lower case, words joined by `-`, at most about 40 characters. The version is
there when the branch belongs to a planned step. The commits inside a branch
may stay small and plain; only the pull request title reaches `main`.

## Pull requests

- One pull request per feature or large slice.
- The title follows the rule above. It becomes the squashed commit's title.
- Open it ready for review. Use a draft only when the owner asked to see
  unfinished work.
- Fill every section of the template. Write "none" with a reason where one
  does not apply.
- A visible change has pictures: [pictures.md](pictures.md).
- Before the merge, one independent review: [review.md](review.md). Its
  findings go under "Review".

## Merging

- **Squash only**, pinned to the head commit that was checked:

  ```
  gh pr merge <n> --squash --match-head-commit <sha> --body "<the What and why paragraph, the Step: line, a blank line, then the Co-Authored-By line>"
  ```

  The commit becomes `type(scope): outcome (#n)` with a short body, the
  `Step:` line and the agent's `Co-Authored-By` line.

- Merge when the CI checks are green, no Must fix finding is open, and the
  template is filled.
- The owner's word is needed first for a title with `!` and for a database
  change.
- Branches are deleted on merge.

## Checks

One GitHub Actions workflow, `.github/workflows/checks.yml`, runs on every pull
request. It has no secrets and runs no tests: the tests run on the developer's
machine ([develop.md](develop.md)).

1. **`title`:** the title has the form above and at most 72 characters. It runs
   again when the title is edited.
2. **`authorship`:** warns when a commit of the pull request has no
   `Co-Authored-By` trailer, or its description no "Generated with" line. It
   only warns, so a commit the owner makes by hand still passes the check. On an
   agent's pull request the warning matters: the ruleset still asks for the
   owner's approval.

## Attribution

The work of an agent says so. GitHub asks for an extra approval of changes
that are not attributed, so an unsigned commit blocks the merge.

- Every commit an agent makes ends with its `Co-Authored-By` trailer. Claude
  uses the line its harness gives it, such as
  `Co-Authored-By: Claude <noreply@anthropic.com>` with its model's name;
  Codex and other agents use their own.
- Every pull request description ends with the agent's "Generated with" line,
  such as `🤖 Generated with [Claude Code](https://claude.com/claude-code)`.
- The squash commit of a merge carries the trailer too: put it at the end of
  `--body`, after a blank line, or git does not read it as a trailer.

## Rules for agents

- Commit, push, open or merge only when the task includes it.
- Title: `type(scope): outcome`, lower case, at most 72 characters. Add `!`
  when an older app or service breaks.
- Branch: `type/version-slug` or `type/slug`.
- Fill every section of the template. Add `Step: <version>/<slug>` when the
  work belongs to a planned step.
- A visible change has pictures with invented data. Look at each before it is
  uploaded.
- Before the merge, one independent review by a fresh agent. Settle every
  finding.
- Merge with squash and `--match-head-commit`, after the checks pass.
- Sign your work: see [Attribution](#attribution).
- No private names, addresses or company details anywhere in the repository:
  it is public.

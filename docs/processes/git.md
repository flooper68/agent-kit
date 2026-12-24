# Git and pull requests

How commits, branches, pull requests and merges look. Use before any of them. Shared page: change it in the [Cloudflare Starter](https://github.com/flooper68/cloudflare-starter/blob/main/docs/processes/git.md) first.

## Titles

Pull request titles, and commits that go directly to `main`:

```
<type>(<scope>): <outcome>
```

- **type:** `feat` new behaviour; `fix` a correction; `docs` documentation only; `refactor` no change in behaviour; `test` tests only; `chore` tooling and upkeep; `ci` the checks.
- **scope:** the part that changes. [project.md](project.md) lists the scopes of this repository. Leave it out when the change touches everything.
- **outcome:** what is true after the change, in lower case, without a full stop. Say what somebody gets, not what was edited.
- **`!`** before the colon when something that worked before stops working: `feat(api)!: …`. The description says what breaks.
- At most 72 characters for the whole title.

Examples: `feat(web): the library can be exported to a file`, `fix(api): a repeated import no longer creates duplicates`.

The commits inside a branch may stay small and plain. Only the title of the pull request reaches `main`.

## Branches and worktrees

`<type>/<slug>`, in lower case with hyphens, for example `fix/duplicate-import`. One branch per pull request.

- Start from the latest `origin/main`.
- An agent that changes code works in its own worktree, in a folder that git ignores or outside the repository.
- No `git stash`: all worktrees share one stash. Commit to your branch instead.
- Remove the worktree and the branch after the merge.

## Keeping up with `main`

Merge `main` into the branch when they conflict or touch the same files, then run the affected checks again. Do not rebase or force-push a branch that is already on GitHub: the squash merge makes one commit of it anyway, and review comments keep their place.

## Pull requests

- One pull request per change that can ship on its own.
- Fill every section of the template. Write "none" with a reason where one does not apply.
- Open it ready for review. Use a draft only for work the owner wants to see unfinished.
- A change to `AGENTS.md` or the process pages is named under "What and why".

## Merging

Merge when the checks are green, no Critical, High or Medium finding is open and the owner's yes covers it. **Squash only**, pinned to the commit that was checked and reviewed:

```bash
gh pr merge <number> --squash --match-head-commit <full sha> --subject "<title> (#<number>)" --body "<the What and why, in a few sentences>"
```

Always give `--body`. Without it GitHub may add co-author lines from the branch.

After the merge, look at the checks on `main`. When `main` is red, revert the pull request that broke it, then fix it in a new one. Nobody deploys from a red `main`.

## Authorship

The person who asked for the work is the author. No AI agent is credited anywhere: no `Co-Authored-By` line, no "Generated with" line and no session link in a commit, a squash body, a pull request, release notes or code, and no agent as author or committer. When a tool adds such a line by default, remove it before the commit.

## The check

`.github/workflows/pull-request.yml` runs `scripts/check-pr.sh` on every pull request, and again when the title or description is edited. It fails when the title does not have the form above, or when a commit or the description credits an agent. Run it before a push:

```bash
PR_TITLE="fix(api): a repeated import no longer creates duplicates" bash scripts/check-pr.sh
```

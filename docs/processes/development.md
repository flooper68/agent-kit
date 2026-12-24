# Development process

The loop every change follows, by a person or an agent, and what "done" means. Use when you start any change, and again before you say it is finished.

This page, [git.md](git.md), [code-review.md](code-review.md), [pictures.md](pictures.md) and [documentation.md](documentation.md) are the same in every repository that uses this process. What is special about this repository is in [project.md](project.md): its commands, risky areas, places to search and where plans live. Change a shared page in the [Cloudflare Starter](https://github.com/flooper68/cloudflare-starter/tree/main/docs/processes) first, then copy it.

## The loop

| Step         | What happens                                                                                                 |
| ------------ | ------------------------------------------------------------------------------------------------------------ |
| 1. Plan      | For anything that is not trivial, write a plan and settle the open questions with the owner                  |
| 2. Implement | Follow the plan, with tests. Stop at the [unexpected-problem gate](#unexpected-problem-gate)                 |
| 3. Verify    | Run the narrowest check that gives real evidence, then the full one. Record command and result               |
| 4. Evidence  | Capture what changed for users: pictures, a recording or captured output                                     |
| 5. Docs      | Find everything the change touches that someone could notice, and update the docs that mention it            |
| 6. Review    | Review the diff as [code-review.md](code-review.md) says. A risky change also gets an independent reviewer   |
| 7. Ship      | Commit, push, open a pull request, merge or deploy only when the owner has said yes to it ([git.md](git.md)) |

### 1. Plan

A trivial change (a typo, a one-line fix with an obvious test) needs no written plan. Everything else gets one, in the place [project.md](project.md) names. The plan with the owner's answers is the task contract that the reviewer gets.

Questions to the owner:

- Ask only questions whose answer changes the implementation.
- Ask in plain text, a few at a time, ordered scope, behaviour, trade-offs.
- Give each question a recommended answer and the reason, so the owner can reply "yes".
- Record the answers in the plan.

A plan for work handed to an agent has these parts. Leave out a row that does not apply.

| Part                  | Content                                                                           |
| --------------------- | --------------------------------------------------------------------------------- |
| Goal                  | What the owner or a user can do afterwards, in one or two sentences               |
| Approach              | The chosen design, and the options rejected with one-line reasons                 |
| Out of scope          | What this does not do, so nobody adds it                                          |
| Blast radius          | Files, features, routes, environments and users affected; effect on existing data |
| Tests                 | The tests this change needs, by layer                                             |
| Evidence              | Which screens, flows or calls will be captured                                    |
| Docs to update        | Guides, READMEs, skills, example configuration                                    |
| Closest existing code | The files to imitate                                                              |
| Key shapes            | Types, table columns, tool names, tied to the real files they extend              |
| Risks and assumptions | Each with the default to take if it turns out wrong                               |
| Decision record       | Needed (title) or not needed, with the reason                                     |

One pull request per item. Split work that a reviewer could not check in one sitting into items that each ship on their own.

### 2. Implement

Imitate the closest existing code the plan names. Write the tests with the code, not after it. A fix gets a test that fails without the fix.

### 3. Verify

- Start with the narrowest check that proves the change, then run the full one. The commands are in [project.md](project.md).
- Record each command and its result (pass or fail, counts, the relevant line of output) in the pull request.
- Never hide a failure: no skipped tests, no weakened assertions, no `--no-verify`, no check deleted to get green. A failure you cannot fix is reported as a failure.
- Say what you did not check.

### 4. Evidence

Evidence is part of done, before asking to ship.

- A visible change: pictures of each changed screen and state ([pictures.md](pictures.md)).
- A flow of several steps: pictures of each step, or a short recording when pictures cannot show it.
- An API or agent flow: the captured output of the request or the tool call.
- Say how each piece was made (command, address, browser, kind of account), so the reviewer can repeat it.

### 5. Docs

1. List what the change touches that someone could notice: commands, settings, secrets, routes, tools, file paths, checks, deploy steps, behaviour on screen.
2. Search for each old and new name in the places [project.md](project.md) lists.
3. Update every hit in the same pull request, following [documentation.md](documentation.md).
4. Write "nothing to update" only after the search, and say what you searched.
5. When a user would notice the change, add a line under `## [Unreleased]` in `CHANGELOG.md` ([release.md](release.md)). Internal refactors, test-only changes and typo fixes need none.

### 6. Review

Follow [code-review.md](code-review.md): pick the tier, run the checklists, settle every finding, check again what you fixed.

### 7. Ship

These need the owner's yes: commit, push, open a pull request, merge, deploy, create or change resources in an account, set secrets, change GitHub settings. A request that names the action ("build X and open a pull request") is that yes, and a brief written from it passes the yes on to the agent doing the work. Anything the request does not name waits for a yes of its own. Try a dry run first where there is one.

## Unexpected-problem gate

When the work hits something the plan did not settle (an assumption that fails, a missing API, a test that cannot pass as specified, a conflict with a principle), stop and ask the owner, with the options and a recommendation. Continue without asking only when there is one safe, documented answer that changes neither scope nor approach, and note it in the pull request.

On an unexpected error, search the docs and skills for the exact text first.

## Several agents at once

- **One agent writes a given set of files.** A second one may write at the same time only when it touches other files. Several writers cost more in conflicts than they save.
- **Reading runs in parallel.** Reviews, research, QA and design checks may run beside the writer.
- **Each writer has its own worktree** ([git.md](git.md#branches-and-worktrees)), its own ports and its own names for scratch files.
- **Some files always collide:** the changelog, indexes, generated files, database migrations. The first branch to land keeps its version; the next one merges `main` and generates its own again. On lists, keep the lines of both sides.

## Definition of done

- [ ] The change does what the plan says and nothing outside it.
- [ ] Every test the change needs exists and fails without the change.
- [ ] The checks in [project.md](project.md) pass; commands and results are in the pull request.
- [ ] A visible change has its pictures, and somebody looked at them.
- [ ] The docs that mention what changed are updated, and a user-visible change has its changelog line.
- [ ] A decision others will build on is recorded, or the pull request says why none is needed.
- [ ] The review is done, and every finding is settled.
- [ ] The machine is clean (below).
- [ ] The owner said yes before anything was shipped.

## Machine hygiene

- Stop every server, watcher, tunnel and browser session you started, and only those.
- Scratch files, pictures and logs go outside the repository, never into a commit. Delete them at the end.
- `git status` shows only the files the change is about.
- Never print, copy into a chat or commit a secret. Never change the local secrets file of the main checkout from a worktree.

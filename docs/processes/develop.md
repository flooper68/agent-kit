# How to develop

The working loop for anyone, person or agent, who changes Agent Kit. What to
record in Brain, and when to stop and ask the owner, is in Brain's page
`processes/develop.md`. How to run things is in [running.md](../running.md).

## The loop

1. **Find your place.** Read the current state in Brain and the plan of your
   task: the page of a feature, or a step and its first slice that is not done.
2. **Check the ground.** Read the code the slice touches. If the plan depends
   on a fact marked unverified or second-hand, check it now.
3. **Write the check first** where it is cheap: the test for a thread-manager
   rule, the fixture for a mapping. For interface work, decide what you will
   look at to know it works.
4. **Build the slice.** Nothing outside it.
5. **Verify.** See the table below. Fix what fails. Do not move on with a
   failing check.
6. **Open the pull request** as [git.md](git.md) says, with visually inspected
   light and dark pictures ([pictures.md](pictures.md)) and the independent
   review pass ([review.md](review.md)).
7. **Merge, clean up and record.** After CI passes and review findings are
   settled, squash-merge with `--match-head-commit`, remove the worktree and
   branch, and update Brain (tick the feature in its plan, update current state
   and journal).
8. **Keep moving on an approved plan.** When a release plan has several
   approved pull requests, move straight to the next pull request without
   pausing between them (pausing only for an unapproved `!` breaking protocol
   or database change, or before installing and deploying a finished release).
   Before closing a release, update the public docs (`apps/docs/`),
   `README.md`, and `apps/site/` and verify with `bun run build:site`.

## Your own worktree

Several agents work on one machine at once. Each agent that changes code works
in its own git worktree, outside the repository folder, so that the build and
the tests never pick it up:

```
git fetch origin main
git worktree add -b feat/0.x-slug ../agent-kit-worktrees/feat-0.x-slug origin/main
cd ../agent-kit-worktrees/feat-0.x-slug && bun install
```

- No `git stash`: all worktrees share one stash. Commit to your branch instead.
- Temporary files go outside the repository, for example under `/tmp`, and are
  deleted when you are done.
- Stop every process you started: services, test runs, watchers.
- After the merge, remove the worktree and its branch:
  `git worktree remove <path>` and `git branch -D <branch>`.
- Disk space is short on some machines. `bun install` reuses bun's cache, so a
  worktree costs little, but remove each one promptly.
- One heavy run at a time on a machine: all window tests or packaging slow down
  everything else.

## Verification

| You changed                                                  | Run                                                                                                                           |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| Anything                                                     | `bun run check`                                                                                                               |
| Thread manager, database, HTTP or WebSocket interface        | The service tests against the fake adapter                                                                                    |
| An adapter's mapping                                         | Its fixture tests. Add a recording for the new case.                                                                          |
| An adapter's process handling or options                     | One tiny real turn with that agent                                                                                            |
| The app's interface                                          | The window tests that touch it, and visually inspect light and dark pictures from the window tests                            |
| Public docs, `README.md`, or the static site                 | `bun run build:site` (Astro build, Pagefind index, and local reference verification; `bun run check` also runs `astro check`) |
| Title bar, menu bar icon, notifications, keychain, packaging | Only a Mac shows it. Say in the pull request that it was not seen.                                                            |
| Installation, start at login, restart recovery               | For real, when the owner asks for the update, and read the logs                                                               |
| A whole step                                                 | All window tests, and the step's acceptance list with real agents                                                             |

Say what you ran and what you saw. "Tests pass" with the command and the count.
"Looked at it" with what you looked at. If you did not check something, say so.

Run long tests with `nice`. The window tests build first with
`bun run --cwd apps/desktop test:e2e`; `npx playwright test <files>` from
`apps/desktop` reuses the last build.

## Done

A change is done when every line holds, and the pull request shows it:

- [ ] `bun run check` passes, and the other checks of the table above ran. The
      commands and their results are in the pull request.
- [ ] A changed rule has a test that fails without the change.
- [ ] A visible change has its pictures, before and after, light and dark,
      visually inspected for layout issues and private data before upload.
- [ ] The review pass is settled ([review.md](review.md)), with all Must fix
      and Should fix findings addressed (or a written reason for a Should fix).
- [ ] The docs that describe what changed are updated (and public docs,
      `README.md`, and `apps/site` are verified with `bun run build:site`
      before a release), and `CHANGELOG.md` has its line under `Unreleased`, or
      the pull request says why none.
- [ ] Brain is updated: the current state, and the feature ticked in its
      version plan after the merge.
- [ ] The machine is clean: your processes stopped, temporary files deleted,
      the worktree removed after the merge.

## A development service

A service you start for development has its own data folder and port, never
those of an installed service:

```
bun run --cwd apps/service build
AGENT_KIT_HOME=<a temporary folder> AGENT_KIT_PORT=<a free port> node "$PWD/apps/service/dist/agent-kit.js" run
```

Give the absolute path, so that you can find the process again by its command
line, and stop it by its process id.

Stop only what you started, and delete its folder afterwards.

## Real agent turns

Real turns use the owner's subscriptions. Keep them few and short.

- A live check is one small prompt in a scratch folder, with a permission level
  that cannot do harm, on a development service.
- Never start a loop of real turns and walk away.
- Never run real turns on another machine without the owner's word for that
  machine.
- Record once, replay many times: turn a real session into a fixture instead of
  repeating it.

## Code conventions

- TypeScript, strict. ES modules. Prettier and ESLint as configured in the
  repository.
- Plain functions and `async`/`await`. Classes only where there is real state
  with a lifecycle, such as an agent session.
- Types shared between service and app live in `packages/protocol` and nowhere
  else. A new protocol field is optional, so that older apps and services keep
  working.
- The agent's raw messages never leave its adapter. Everything else sees Agent
  Kit events.
- Every action in the app has an MCP tool and an `agent-kit` command that use
  the same service routes.
- Errors a person will read say what happened and what to do, in plain words.
- No secret in a log line, an error message, a test or a fixture.
- A comment explains why, when the code cannot. Not what.
- A dependency is added when it replaces more than about a hundred lines of our
  own, and is named in the pull request.

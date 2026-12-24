# This repository

What is special about how Agent Kit is worked on. The general process is in
[development.md](development.md) and is the same in every repository that uses
it. Use when you start a change here and need the commands, the risky areas, or
the place for a plan.

| Question                              | Answer here                                                                                                                                                                                               |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Where do plans live?                  | In Brain, project `agent-kit` ([AGENTS.md](../../AGENTS.md)): the page of a feature, or a step and its first slice that is not done. This repository names only the [step](#the-step), never a Brain link |
| Where do I start reading?             | The [docs index](../README.md), then [architecture.md](../architecture.md). How to run things is in [running.md](../running.md)                                                                           |
| Which code may I imitate?             | The closest existing code, with the [conventions](#code-conventions) below                                                                                                                                |
| Where are decisions recorded?         | In Brain, project `agent-kit`                                                                                                                                                                             |
| How are the agents' programs updated? | [upgrades.md](upgrades.md)                                                                                                                                                                                |
| How is it released?                   | [release.md](release.md). A merge installs and deploys nothing                                                                                                                                            |

**This repository is public.** No private names, machine names, addresses,
company details, tokens or real data in code, commits, pull requests or
pictures.

## Checks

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

One heavy run at a time on a machine: all window tests or packaging slow down
everything else. Run long tests with `nice`. The window tests build first with
`bun run --cwd apps/desktop test:e2e`; `npx playwright test <files>` from
`apps/desktop` reuses the last build.

CI runs no tests. It checks only the title and the authorship, so the pull
request says which of the checks above ran, and with what result. The branch
rules of `main` require the jobs `title` and `authorship` of
`.github/workflows/checks.yml`; `title` also knows the list of scopes below.

If the plan depends on a fact marked unverified or second-hand, check it before
you build on it. After the merge, update Brain: the current state, and the
feature ticked in its version plan. What to record, and when to stop and ask
the owner, is in its page `processes/develop.md`.

## Where docs live

| Kind           | Folder                                   |
| -------------- | ---------------------------------------- |
| Architecture   | `docs/architecture.md`                   |
| Guide          | `docs/running.md`; for users `apps/docs` |
| Process        | `docs/processes/`                        |
| Decision, plan | Brain, project `agent-kit`               |
| README         | next to code (`apps/*/README.md`)        |
| Changelog      | `CHANGELOG.md` at the root               |
| Skill          | `.claude/skills/<name>/SKILL.md`         |

## Titles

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

Add `!` when an older app or service no longer works with the new one, for
example a required protocol field: `feat(protocol)!: …`.

## The step

Agent Kit has no issue tracker; the plan is in Brain. A change that belongs to
a planned feature or step names it on a `Step:` line at the end of "What and
why" in the pull request. At the merge, that line is also the last line of the
squash body:

```
Step: 0.3/lineage-card
```

The value is the version and the slug of the feature's Brain page. A fix found
in QA names its finding: `Step: qa/QA-27`, and the owner's ticket its number:
`Step: ticket/T-5`. Work outside any plan has no such line. A branch that
belongs to a planned step has the version in its name: `feat/0.3-lineage-card`.

## Merging

The owner's word is needed before the merge for a title with `!` and for a
database change. On an approved release plan with several approved pull
requests, go straight on to the next one after a merge.

## Risky areas

In addition to the list in [code-review.md](code-review.md#risk-tiers): the
protocol between app and service, how an adapter starts and stops an agent,
permission levels, pairing of machines, the keychain, installation, start at
login and restart recovery.

## Pictures

Take them from the window tests or the storybook, at the same window size before
and after. The "before" pictures come from `main`, with the same test. The
window tests write pictures when `SHOTS` names a folder:

```
SHOTS=<folder> bun run --cwd apps/desktop test:e2e e2e/<file>.spec.ts
```

Invented data looks like this: machine names such as `studio-mac`, folders such
as `~/projects/garden`, threads and agents made up for the test. Never the
owner's real threads, machines, folders or user name, and no pairing codes.
Older pictures are on the branch `pr-media`; new ones go to `pr-evidence`.

## Where to search in the docs step

```
grep -rn "<name>" docs README.md AGENTS.md apps/docs apps/site apps/*/README.md .claude scripts
```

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

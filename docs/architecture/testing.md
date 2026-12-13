# Verification matrix

Run commands from the repository root with Node 24 and Bun 1.3. Install both lockfiles with `bun install --frozen-lockfile` and `bun install --cwd platform --frozen-lockfile` in a clean checkout. Use the smallest relevant test first.

| Change                              | Evidence                                                                                                                                                                                                 |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Agent files, skills or process docs | `bun run check:docs` checks links and catalogue coverage. Walk the task from both entry points.                                                                                                          |
| Release scripts                     | `node --test platform/scripts/release.test.mjs` uses disposable Git repositories. `bun run --cwd platform release:check` reports the real source state without deploying.                                |
| Thread, approval, queue or limits   | `bun run --cwd platform test`. Cover denial, successful state transition, duplicate delivery, cancellation, stale completion and usage as applicable.                                                    |
| Controller                          | `node --test platform/controller/session.test.mjs` for offline events and continuity. Use the [controller guide](../../platform/controller/README.md) for fixtures.                                      |
| Web, console or shared UI           | `bun run typecheck:web` and `bun run --cwd platform typecheck`. Build both browser entries with `bun run --cwd platform dry-run`. Exercise desktop, mobile, reload and failures using an isolated owner. |
| Compute                             | From `platform/compute`, run `../apps/web/node_modules/.bin/wrangler deploy --dry-run` with Docker. Test checkout separately from Claude access.                                                         |
| D1 or binding changes               | Use an isolated local config and persistence directory per [platform setup](../../platform/README.md#local-development). Check old rows after migration, failure handling and the generated bindings.    |
| Root or legacy packages             | `bun run check` runs lint, format check, typecheck and build. Run affected package tests as well.                                                                                                        |

Run `bun run --cwd packages/sessions test` for offline session storage tests. The Haiku integration test is skipped by default. Only for a separately approved live run, set `AK_APPROVE_LIVE_HAIKU=1` for that single command.

Run `bun run verify` for the shared offline checks before integration. It includes docs, film type and timeline checks, release tests, controller tests, platform tests and both platform and React typechecks. The build, browser, remote and subscription checks are separate. Report failures and skipped coverage explicitly.

For the full local Chat and OAuth test, build the platform, run `bun run film:serve` and wait for port 8896. In a separate terminal run `node platform/scripts/acceptance.cjs 8896 --film`. The simulator exercises private service callbacks, real D1 transitions and a disposable OAuth client with environment and credential tools. Check the provider screen on desktop and mobile, automatic cloud sends, inactive legacy clients, checkout without a provider and GitHub isolation across revisions. The CLI acceptance step uses an isolated home, approves browser login on loopback, compares CLI and MCP actions, issues a temporary key and verifies revocation. The agent, credential bindings and checkout are simulated. Test expiry, unavailable bindings, queued rotation and cross-user isolation with the feature suite. Restart with fresh state for a new run.

Use synthetic data and local bindings for tests. Keep screenshots, logs and recordings in ignored scratch space. Label evidence as simulated, real local, hosted or live provider and state exactly which parts ran. A successful dry run establishes packaging only.

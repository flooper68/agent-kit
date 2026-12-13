# Agent Kit documentation

Start with the task you have. Procedures apply to the current checkout. Check [workflow readiness](workflow-readiness.md) and the [Brain handoff](processes/brain.md) before assuming a capability is live.

## Working with agents

| When                                          | Read                                                                                                     |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Starting a thread or resuming work            | [How to use Brain](processes/brain.md) for the published handoff, relevant brief, evidence and writeback |
| Planning, delegating or coordinating branches | [Agent workflow](processes/agentic-workflow.md) for roles, scope, approvals and a brief template         |
| Choosing or maintaining a skill or reviewer   | [Agent catalogue](processes/agent-skills.md)                                                             |
| Asking for an independent review              | [Review criteria](processes/code-review.md) and the [reviewer brief](../.claude/agents/reviewer.md)      |

## Processes

| When                                              | Read                                                                                   |
| ------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Making any change                                 | [Development](processes/development.md) for the loop from source inspection to handoff |
| Reviewing findings and changes to a PR            | [Code review](processes/code-review.md)                                                |
| Changing behavior, commands, names or docs        | [Documentation](processes/documentation.md) and [changelog](../CHANGELOG.md)           |
| Choosing or reversing a shared design             | [ADR process](processes/adrs.md) and [decision index](decisions/README.md)             |
| Adding packages or updating pinned tools          | [Dependencies](processes/dependencies.md)                                              |
| Reconciling untracked source or shipping a commit | [Source and release](processes/release.md)                                             |

## Product and operations

- [Record a walkthrough](guides/how-to-record-walkthrough-videos.md) — rehearse locally, capture the console and deliver a checked film.
- [Platform guide](../platform/README.md) — run the Cloudflare app, understand the owner console, verify a deployment or roll back.
- [Management CLI](../platform/cli/README.md) — use OAuth or an API key to manage threads, environments, roles and credential aliases.
- [Implement with review](guides/mac-cloud-review.md) — run Codex on a paired Mac, request independent Claude reviews and verify the resulting draft PR.
- [Controller guide](../platform/controller/README.md) — pair a Mac or SSH host, approve a turn or run a fixture.
- [Cloud review guide](../platform/compute/README.md) — prepare a checkout, select a subscription profile and approve read-only Claude Code turns.
- [Architecture](architecture/overview.md) — choose the code path, data store and trust boundary for a change.
- [Testing](architecture/testing.md) — choose commands and evidence for each path.
- [Workflow criteria](workflow-demos.md), [delivery phases](delivery-phases.md) and [release audit](workflow-readiness.md) — distinguish goals, historical checks and open gaps.

## Other workspaces

[Root README](../README.md#legacy-workspace) covers the original Fastify and Clerk application. Use [server](../apps/server/README.md), [local agent](../apps/local-agent/README.md), [session management](session-management.md) and [client tool relaying](architecture/client-tool-relaying.md) for that stack. The [shared UI](../packages/ui/README.md) also serves the Cloudflare console. [Application skills](skills.md) describe runtime features. Repository automation has its own catalogue above.

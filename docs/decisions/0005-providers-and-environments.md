# 0005. Separate providers, environment secrets and permission to run

- Status — Proposed
- Date — 2026-12-13

## Context

A checkout should work before a model is connected. A user can choose the same Claude account for Chat and multiple repositories. Private GitHub credentials must stay within the intended revision. Older clients were told that sending a message could never start a model.

## Decision

Store owner provider accounts separately from revision-specific GitHub links. Keep existing Claude aliases, leave old GitHub links unassigned and reserve each GitHub binding for its revision even after unlinking. An empty Chat has no repository access. Use one explicit subscription or API billing source per provider account. A test checkout gets no Claude credential.

The owner authorizes future cloud runs by configuring the environment and provider. A direct message starts a turn automatically under the selected account. Require fresh OAuth consent for clients that predate automatic execution. API keys receive only selected permissions. Forwarded messages, schedules, stale UI requests and existing messages cannot initiate a run. Keep foreground approvals for local devices.

## Consequences

A second private revision needs a fresh GitHub binding. A failed setup or rotation can leave a message waiting for correction. Keep lease limits, stop, expiry, usage accounting and duplicate protection. See the [migration plan](../processes/release.md#upgrade-from-release-21).

## Alternatives considered

A shared GitHub alias could grant a copied revision access to a private repository. Putting a subscription on every environment would couple checkout tests to billing and duplicate setup. Per-message confirmation interrupts direct conversation and gives connected agents a different execution path.

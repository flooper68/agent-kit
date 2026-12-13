# 0007. Coordinate independent review through durable thread state

- Status — Proposed
- Date — 2026-12-13

## Context

A Mac developer needs to yield its execution slot during cloud review, preserve native history and avoid treating an infrastructure failure as a verdict.

## Decision

Use an owner-authorized workflow tied to one registered Mac workspace, one cloud revision and one provider identity. A signed controller result records the draft PR and checks, puts the parent to sleep and creates a review child atomically. The queued phase survives delivery failure. The cloud worker verifies the SHA and diff, validates structured findings and wakes the parent by inserting the next message in the same transaction. The watcher resumes Codex for changes. A separate local verification job checks the reviewed head and reruns the tests before reporting approval.

## Consequences

The trusted Mac keeps its own credentials, worktrees and native session IDs. Ordinary cloud threads store a successful filesystem checkpoint and resume their native session. Independent review children never inherit a previous verdict or a developer session. Revocation, stale heads and invalid output fail closed. There is no automatic merge. See [the workflow guide](../guides/mac-cloud-review.md) for limits and [the rollout plan](../processes/release.md#upgrade-from-the-compact-console) for compatibility.

## Alternatives considered

Keeping a Codex process blocked through review would consume the Mac slot. Inferring approval from prose could accept ambiguous feedback. Routing between shared filesystems would couple the two hosts and leave the reviewed revision uncertain.

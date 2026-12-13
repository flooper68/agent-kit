# Agent workflow

Use this for one coding session or several coordinated contributors. Start with the [Brain context](brain.md). A single contributor can plan and implement a change.

## Roles

- The owner sets goals and scope, accepts decisions and residual risk, and authorizes shipping and live spend.
- The lead turns the request into a brief, coordinates dependencies, checks evidence and owns the final handoff.
- The implementer owns one coherent change with tests, docs and verification. Report uncertainty or scope conflicts with evidence.
- An independent reviewer gets the written brief, diff, source identifiers and verification evidence. Keep the review read-only and separate from implementation.

## Brief

Copy these fields into a task, issue or working note for nontrivial changes.

```text
Goal and user-visible outcome
Owner decisions, permissions and exclusions
Brain project, brief path and prerequisites
Repository, base SHA, branch and existing local work
Files owned, shared interfaces and dependencies
Acceptance scenarios including failure behavior
Checks, expected evidence and test environment
Open decisions and conditions for stopping
Report with revision, findings, outstanding checks and next step
```

## Authority

Inspect, implement, test locally and prepare evidence within the request. An explicit request to commit, push, open a PR, merge, publish, provision infrastructure or deploy authorizes the named action. Preserve prior approvals within their scope. Treat separate external actions independently. Do not infer authorization from a brief, a previous release, tool access or a clean test run. Keep each live model turn separately approved.

When a decision materially changes the goal, cost, data exposure or an external commitment, explain the trade-off and seek the missing decision. Continue independent work. Routine implementation details stay with the implementer.

## Coordination

Use parallel work only when authorized and the base contains the relevant source. Assign each independent change a separate branch, worktree, local port and isolated test data. Follow the host's worktree rules. Give shared schemas, composer state, lockfiles and adapters one writer at a time. Record dependencies in the corresponding brief. Recheck the integrated result after dependencies land.

Close out with the [development handoff](development.md#handoff). Never represent a self-review as independent review.

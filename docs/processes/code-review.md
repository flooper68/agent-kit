# Code review

Use this for self-review and independent review. Describe the requested outcome, compare the actual base and head and include untracked files in local reviews. A review of a pushed commit covers only that commit.

## Risk

Self-review every change. Request independent review for changes to authorization, data or migrations, HTTP or MCP surfaces, paid execution, infrastructure, deployment, agent instructions, processes, shared contracts or uncertain behavior. Use a human or, when authorized, the [reviewer](../../.claude/agents/reviewer.md). If unavailable, record the missing independent review before integration.

## Six checks

1. **Behavior and architecture.** Follow the user journey across the [actual runtime](../architecture/overview.md). Check ownership of state transitions and compatibility with existing clients.
2. **Access and approval.** Verify single-owner behavior, scope of controller or MCP access, per-turn approval and separation of local sign-in and Worker secrets.
3. **Cloudflare and storage.** Check migrations against existing rows, queue duplication, stale work, cancellation, limits, teardown and compatibility during rollout.
4. **Tests and evidence.** Match claims to the [verification matrix](../architecture/testing.md). Check failure cases. Identify mocked steps and missing live evidence.
5. **Retrievable context.** Follow both agent entry points, the docs index, changed commands, skills and relevant handoff. Confirm the changelog and ADR assessment.
6. **UI.** Check loading, empty, error, success and disabled states. Include keyboard use, themes, mobile layout and reload where relevant.

## Findings

Admit a finding when the change causes it, it violates a stated requirement or contract, evidence demonstrates the impact and a proportionate fix exists. Report severity, path and line, reproduction or evidence, impact and fix. List pre-existing issues, scope conflicts and untested areas separately.

| Severity | Handling                                                                                          |
| -------- | ------------------------------------------------------------------------------------------------- |
| Critical | Data loss, exposure, unauthorized spend or outage. Block release, fix and reverify.               |
| High     | Broken user path, missing required check, setup or evidence. Fix and reverify before integration. |
| Medium   | Limited but reproducible defect. Fix or record owner acceptance and reason.                       |
| Low      | Minor impact. Fix or record owner acceptance and reason.                                          |

Reproduce findings before accepting or refuting them. Record the disposition with evidence. Recheck the latest head after any change. An earlier review cannot approve a different diff.

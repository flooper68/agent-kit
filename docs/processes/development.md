# Development

Use this loop for changes to Agent Kit. It adapts the Cloudflare Starter process to this repository's two Bun workspaces, owner-only product and squash merges.

1. **Establish the source.** Read the [Brain handoff and selected brief](brain.md). Inspect `git status --short --branch`, `git rev-parse HEAD`, staged and unstaged diffs, and untracked paths. Record pre-existing edits. Use [source recovery](release.md#recover-a-missing-baseline) if required files are absent from Git.
2. **Plan.** For substantial work write the [brief](agentic-workflow.md#brief) in the task or working notes. Identify the observable outcome, constraints and evidence. Resolve material scope conflicts with the owner. Look up unexpected failures before changing the approach.
3. **Implement.** Work on one coherent change and its tests. Follow the [architecture map](../architecture/overview.md). Use a topic branch from a verified base for new work. Follow the host's branch convention, such as `codex/<topic>` in Codex or `feat/<topic>` otherwise.
4. **Verify and capture evidence.** Follow the [matrix](../architecture/testing.md). Keep command results, failures, environment and reproduction steps. For UI work capture changed states in light and dark themes, before and after where applicable, and a short walkthrough for multi-step flows. For APIs and agents retain redacted inputs and outputs. Attach approved evidence to the PR, keeping test artifacts out of source.
5. **Audit docs.** Search old and new names, update their [canonical homes](documentation.md), add a changelog entry when behavior changes and assess the [ADR criteria](adrs.md).
6. **Review.** Inspect the entire scoped diff, including new files. Apply the [review checklist](code-review.md), address findings and re-run affected checks. Record any independent review still needed.
7. **Ship within scope.** Follow the [approval boundaries](agentic-workflow.md#authority). Stage reviewed paths or hunks explicitly. Check `git diff --cached --stat` and `git diff --cached --check`. Use conventional commits such as `feat:`, `fix:`, `docs:`, `test:`, `refactor:` and `chore:`. Omit AI attribution and co-author trailers. Push the topic branch and use the [PR template](../../.github/pull_request_template.md) when authorized. Check the current head, required checks and review before an authorized squash merge. Follow the [release process](release.md) separately.

## Handoff

Stop test processes you started. Report the exact source state, changes, evidence, remaining risks and next dependency. Distinguish local edits, committed work, pushed branch, merged PR and live Worker versions. Update [Brain](brain.md) within scope. When shipping is outside the request, leave the reviewed work intact and identify precisely what remains local.

# How to use Brain

Use the private Brain project `agent-kit` to resume work, coordinate briefs and record verified outcomes. A Brain page can describe a goal, a published release or a local experiment. Check which one before acting.

## Start a thread

1. Read Brain's `docs` first. Use `list_projects` to confirm the slug and your access. If the project is missing, use `list_workspaces` and an explicit `workspaceId` to narrow the lookup. Keep the active workspace unchanged.
2. Call `docs` with `project: "agent-kit"` for the published [front page](https://brain.flooper.me/app/projects/agent-kit/d/index.md). Use `read_artifact` for `handoff.md`, `threads/index.md` and the selected brief. Read only the prerequisites and related decisions needed for the task. Use `search` scoped to this project with `drafts: false` for gaps.
3. Compare the brief with the checkout and relevant tests. Check `current-state.md` for the code map and `releases.md` for actual Worker versions. If a capability exists only on disk, label it local. If a new clone lacks required files, start with `threads/00-source.md`.
4. Record the base revision, relevant open checks and intended outcome in the [brief](agentic-workflow.md#brief). If Brain is unavailable, use the [repository audit](../workflow-readiness.md), report the gap and continue work that can be verified locally.

For example, for a Claude review in Cloudflare, read `threads/03-accounts.md`, `threads/04-cloud-setup.md` and `threads/05-cloud-turn.md` as relevant. Compare their acceptance criteria with the [compute guide](../../platform/compute/README.md). A successful checkout and a simulated answer leave live model access unverified.

## Where each update belongs

| Brain page                               | Keep here                                                                                                                     |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `index.md`                               | Navigation, active milestone and links to the current handoff                                                                 |
| `threads/index.md` and `threads/NN-*.md` | Ownership, prerequisites, scenario, branch and head, results, unresolved work and next dependency                             |
| `handoff.md`                             | What the next session should do, what changed status and what still needs proof                                               |
| `current-state.md`                       | Verified implementation map, distinguishing local work, merged source and deployed behavior                                   |
| `architecture.md` and `delivery.md`      | Product direction and open choices. Link to the [repository decisions](../decisions/README.md) for accepted engineering rules |
| `releases.md`                            | Chronological deployment and rollback evidence only. Include SHA, Worker versions, migrations and checks                      |

Keep the existing project paths. The repository owns commands, config, tests, process rules and guides. Brain links to them by path or by a pushed commit URL. When source and deployment differ, record both. Avoid copying manuals into the wiki.

## Write back safely

- For an authorized update, read the current published revision and check for a shared draft. Preserve other editors' changes. Save an existing page with `save_artifact` as a draft by default, using the current `baseRevisionId` and any existing `draftVersion`. If another editor saved or published, reread, merge and retry against the new versions. Never discard an unrelated draft.
- Use `publish` only with authority to publish that revision. Permission in another Brain project does not transfer. Use `append` for an authorized release log entry after checking for duplicates. Append publishes immediately. A later correction belongs in a new entry.
- Update the relevant brief first, then the handoff if status changed. Update the index when navigation changes. Link evidence and state what remains untested. Report the affected paths and whether each is a local proposal, shared draft or published revision. If writeback was outside scope, provide the proposed handoff locally.
- Keep secrets, login codes, private prompts, customer data and raw tool logs out of Brain. Name bindings only. Check the audience before including private links in a public PR.

A useful handoff fits in a few lines.

```text
Date and brief
Source — branch, SHA, local differences, PR if available
Scope — files and exact scenario
Evidence — environment, command or run ID, result, simulated components
Unverified — remaining checks, blocker and next dependency
Deployment — only if performed, link to releases.md
```

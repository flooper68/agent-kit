# Implement on a Mac and review on Cloudflare

One task runs in one Codex session and a dedicated Git worktree. Each successful implementation round pushes a new commit to a draft PR. Claude independently reviews that exact SHA in a fresh read-only child thread. The Mac releases its execution slot during review. A changes request wakes the same Codex session. Approval wakes a verification step that reruns checks and compares the local, remote and PR heads without calling Codex. The workflow never merges.

## Register a trusted Mac

Use a paired [Mac controller](../../platform/controller/README.md), Node 24, Git, GitHub CLI with draft PR access, and a GitHub origin with a main branch. Sign in to ChatGPT for the separate local provider. Existing personal CLI sessions and old profiles.json paths are never used. Restart old conversations in the new profile.

```sh
node platform/controller/ak.mjs provider login default codex
node platform/controller/ak.mjs provider status default codex
node platform/controller/ak.mjs probe
node platform/controller/ak.mjs workspace "Agent Kit" . default medium - bun run check:docs
node platform/controller/ak.mjs watch --workflows-only
```

Registration arguments are name, local repository path, provider alias, reasoning effort, model (or `-` for the installed default), then the check program and its arguments. Choose a real test command for your project. The example runs the documentation check. Configure dependencies on the Mac before launching. The checkout needs to work as a fresh worktree.

**Trust boundary.** Only register repositories you trust. Running the watcher with a registered workspace allows the owner and explicitly authorized clients to trigger Codex edits, local checks as your Mac user, Git pushes and draft PR creation. Review feedback and repository files are untrusted model inputs. Worktrees share the host and Git metadata. They do not isolate host credentials, installed programs or local networking. Use a dedicated machine or account if necessary. Only the local registration chooses the path and check program. Never put secrets in prompts, configuration arguments or tracked files. Use `watch --workflows-only --thread UUID` to limit the foreground watcher to one implementation. Ctrl+C stops polling. Use **Stop workflow** in the UI for a running task.

## Send one task

1. Configure a [Claude provider and Cloudflare review revision](../../platform/compute/README.md) for the same GitHub repository. Use a private revision with its own read-only binding if needed.
2. Select **New thread → Implement with review**. Select the Mac workspace, Cloudflare reviewer, Claude account and round limit. Describe the change and acceptance criteria. Start the task.
3. Keep the watcher running. Open a review in the progress panel or the sidebar to see the exact SHA and findings. The browser can notify you of completion while the thread stays open in a background tab with notification permission.
4. Approval applies only to the displayed SHA at verification. Recheck the PR head and any required CI before making a merge decision. A moved head, unavailable environment, invalid verdict, failed checkout, failed tests or incomplete turn needs attention. Inspect the worktree and PR before retrying. No infrastructure failure counts as approval.

The controller uses `~/.agent-kit/providers/<alias>/codex` or `~/.agent-kit/providers/<alias>/claude`, stores conversation references in `~/.agent-kit/sessions/<thread>`, and keeps local registrations in `~/.agent-kit/workspaces/`. The Git branch is `codex/ak-<thread>` and the worktree is under `~/.codex/worktrees/ak-<thread>/<repo>`. Worktrees and drafts remain for inspection. Removing a local registration disables future execution for that ID. Revoke the workspace revision in Settings to stop new claims.

## CLI and MCP

Use fresh OAuth consent for implementation access. Keys need the separate `workflows` permission to start or stop workflows and `read` for inspection. The initiating grant must remain valid while the task runs.

```sh
bun run ak workflows list
bun run ak environments list
bun run ak workflows start '{"workspace":"MAC_UUID","reviewEnvironment":"CLOUD_UUID","reviewAccount":"default","reviewLimit":3,"message":"Implement the feature and cover empty input."}'
bun run ak workflows status '{"thread":"PARENT_UUID"}'
bun run ak workflows cancel '{"thread":"PARENT_UUID"}'
```

MCP names are `list_workspaces`, `start_implementation`, `workflow_status` and `cancel_implementation`. Supply a unique request UUID for each start and reuse it only to retry delivery. The CLI generates it when omitted. Local registration and native authentication stay on the Mac.

## Bounds

The current flow supports one Mac Codex developer and one independent Cloudflare Claude reviewer per round. Choose 1–5 rounds. The default is three. Each review compares the original base to the latest pushed commit. Binary or empty changes and diffs exceeding 120,000 bytes stop before model execution. Verdict JSON must have the exact head, an approved or changes_requested verdict and nonempty findings. Scheduled messages and ordinary handoffs cannot advance a workflow. Credential rotations keep the same account identity. Replacement accounts require a new workflow.

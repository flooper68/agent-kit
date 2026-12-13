# Agent Kit workflow audit · Release 17

13 December 2026 · Source review of the local checkout and previous release evidence. No new provider calls or external actions were made for this audit.

The owner can coordinate threads. The release does not yet deliver the core workflow of launching a coding agent against a chosen repository and obtaining a reviewed change. A successful fixture, deployed page, or health check proves only the operation it exercised. Compare [release exit tests](delivery-phases.md) with the [original workflow acceptance criteria](workflow-demos.md).

## Local implementation after the Release 17 audit

[Cloudflare repository reviews](../platform/compute/README.md) now support environment publication, a no-model checkout test and owner-approved Claude Code turns. Local Wrangler and Docker checked out flooper68/agent-kit at b455672 by branch and commit. Browser testing used a simulated compute response for the model turns. Live subscription access, private GitHub access and production deployment remain unverified. The audit below describes the earlier release.

## Start with one reproducible run

1. **Establish the source.** At review time the local main and tracked origin/main references were b455672. The working tree contained untracked platform/, packages/sessions/ and apps/web/src/console/. A clean clone of that revision omits the deployed control plane. Review and version the intended source, then verify a clean checkout builds. Record the exact commit and deployed version.
2. **Choose a workspace.** In an owner thread, select a repository and ref, machine, environment revision, harness, model and account. Record the resolved commit, tool versions and setup result. Start with a disposable copy. For Agent Kit, check Node 24, Git, pnpm and Bun. Use the repository's Bun lockfiles for installation.
3. **Prove real execution.** With explicit approval, have the native harness reproduce one failing test, modify one file and run the test again. Capture the patch, exit codes, usage, machine and approval. The test must fail if a fixture script made the edit instead of the selected harness.
4. **Prove portability.** Repeat the same task on a fresh Cloudflare sandbox. Verify the approved credential model, network policy and cleanup. Stop and resume, verify the expected workspace and conversation, and prove that retrying delivery cannot double-charge or duplicate a change.
5. **Prove orchestration.** Start from the owner's actual Claude Code MCP client. The manager delegates to a worker. A different harness reviews the exact diff, requests changes, wakes the worker and approves the new revision. Change the head again and verify approval expires. Use disposable local Git until an external destination is designated. Mark hosted PR, CI, merge and ticket updates unverified until individually demonstrated.

## Findings by workflow

| Workflow | Current evidence | Missing completion test or implementation |
| --- | --- | --- |
| Start work on this Mac | Explicit approvals, per-thread session directories and partial output. [Native adapter](../platform/controller/session.mjs) | Repository selection, isolated checkout, initialization, bounded file edits and tests. Claude uses one turn with built-in tools off. Codex is read-only with its shell disabled. |
| Launch on Cloudflare | [Node image](../platform/compute/Dockerfile) and a [fixed Linux check](../platform/compute/index.ts). [Thread creation](../platform/packages/features/src/threads.ts) excludes cloud targets. | Real per-run provisioning, repo setup, harness execution, interactive approval, outputs, cancellation, recovery and teardown. No VM-backed Kubernetes placement. |
| Use multiple accounts and native capabilities | [Local profile aliases](../platform/controller/README.md) and [four scoped gateway reads](../platform/controller/bridge.mjs). | Supported account onboarding and switching, profile-specific limits, explicit model selection, environment-specific native tools, browser testing, computer use and speech generation. Distinguish native subscription login from gateway billing. Do not assume a subscription token can be brokered. |
| Control from Claude Code | [OAuth/MCP tools](../platform/apps/web/src/pages/mcp.ts) exercised by a [synthetic client](../platform/scripts/acceptance.cjs). | Exercise actual client consent, role setup, machine selection, run dispatch and result retrieval. The current tool set cannot configure and run the complete environment or mission. |
| Delegate across machines | Thread messages, wake, archive, split panes and approval records work. [Approved child creation](../platform/packages/features/migrations/0011_roles.sql) queues work. | Approval creates a child without assigning a controller. Prove compatible placement, native peer communication, conflict handling and result return without owner message relaying. Test remote SSH, cross-host recovery, Pi and Antigravity on real targets. |
| Deliver a reviewed PR | [Mission sequence](../platform/packages/features/migrations/0013_missions.sql) routes text results through a manager, worker and reviewer. The [development fixture](../platform/fixtures/development.mjs) uses temporary Git. | Dynamic fan-out, independent model and host choices, head-bound review, CI checks, authorized merge and ticket transition. Owner acceptance currently records a decision. |
| Trigger a workflow | [Scheduled messages and internal failure polling](../platform/packages/features/src/automation.ts), signed event intake, deduplication and [business signals](../platform/packages/features/src/business.ts). | An external poll or script should recover a dropped webhook, select the correct workflow, provision one worker and wait for approval before any model spend. |
| Run a marketing campaign | [Local Blender and editing fixture](../platform/fixtures/marketing.mjs) exercised real tools. | Assign an arbitrary brief to a GPU-capable machine, verify device and isolation, resume on interruption, produce approved narration, and deliver the actual cut for review. |
| Resolve support and incidents | [Playbooks](../platform/packages/features/src/business.ts), manual decisions and local test scenarios. | Link a real report to a fix and verified deployment before preparing an unsent reply. Separately demonstrate an incident probe, approval-gated remediation and fresh health evidence. |
| Control cost and investigate failures | [Usage admission](../platform/packages/features/migrations/0016_limits.sql), thread and ancestor totals, some gateway requests and activity. | Per-account and per-run enforcement, physical resource accounting, independent reconciliation of model, tool and network attempts, and explicit coverage gaps. A turn can exceed a soft target. |

## Evidence rule

Record each workflow as implemented, exercised with a fixture, exercised with a live provider, or blocked at a named step. Track these dimensions separately. Keep manual approval for model turns. External tickets, hosted PRs, publication, customer communications and production remediation remain outside the isolated acceptance scope.

# Source and release

Use this before creating a release branch, verifying a baseline or deploying either Worker. The [source decision](../decisions/0001-release-source.md) explains the provenance gap.

## Recover a missing baseline

If Git omits required platform files, stay in the original working directory for the inventory. Check the [Brain source brief](https://brain.flooper.me/app/projects/agent-kit/d/threads/00-source.md).

```sh
git status --short --branch
git diff --stat
git diff --cached --stat
git ls-files --others --exclude-standard
git ls-files platform apps/web/src/console packages/sessions
```

Separate prior edits, release source, subsequent work and generated artifacts. Review both lockfiles, landing assets and shared UI. Preserve all unrelated changes. Avoid blanket staging, reset or cleanup. Keep secrets, databases, recordings and build output out of source.

When authorized, capture reviewed paths in scoped commits, then verify the proposed baseline in a fresh checkout. Install both lockfiles, run the [checks](../architecture/testing.md), build and confirm both public and console entries exist. Record the SHA and test result. Only a pushed revision can be fetched by a GitHub-backed guest. A recovered baseline does not prove which files built a historical Worker.

## Prepare a release

1. Confirm the authorized target, reviewed PR, merged SHA and passing checks for that revision. Refresh `origin/main` with `git fetch origin main` when remote access is available. Use a clean checkout of that exact commit.
2. From the root run `bun run --cwd platform release:check`. The guard checks local Git status including untracked files and compares HEAD with the cached `origin/main`. It cannot verify freshness, PR approval, ignored files or CI. If the cached ref is missing or stale, refresh and recheck. Preserve any dirty checkout and build separately.
3. Follow the [verification matrix](../architecture/testing.md) and [platform guide](../../platform/README.md#verify-and-deploy). Inspect the generated Worker name, route, bindings, private compute service and reviewed migration list. Confirm the compute image if changed. Record the current Worker versions for rollback.

## Roll out and verify

Proceed only within the approved release. From `platform/`, use the [compute guide](../../platform/compute/README.md) for precise setup and migration commands. Apply additive D1 migrations first unless the release below specifies a coordinated upgrade. For the CLI upgrade from release 20, apply `0020_cli_keys.sql` before deploying web. Compute stays unchanged. For the credential upgrade from release 19, retain the existing ChatTools entrypoint, verify the Secrets Store bindings and deploy private compute before web. See the compute guide for version compatibility. Check required binding names and deployment order against the compute guide. The web command rebuilds both site entries and checks the same SHA again before upload. The package scripts enforce the local Git checks. Direct Wrangler and dashboard operations sit outside this guard.

### Upgrade from the compact console

Drain turns and pause sends. Apply `0023_review_workflows.sql` before deploying private compute and then web. The new web requires compute capability version 1 for native checkpoints and review diffs. Restart the Mac watcher with the new controller, sign in to a dedicated local profile and register trusted workspaces separately. Verify public routes and checkout before any authorized live workflow. To roll back, stop the watcher and workflows, drain turns and restore web before compute. Retain the additive tables and snapshot metadata. Earlier Workers cannot resume new sessions or handle implementation jobs. Do not start legacy watchers against unfinished workflows.

### Upgrade from release 21

Migration `0021_environment_access.sql` rebuilds the credential table to scope GitHub aliases by revision. Verify a populated local upgrade first. Confirm a D1 recovery point, pause writes and model starts, and drain turns. Deploy the new compute Worker first so old requests without a scope fail closed. Apply 0021, deploy web and verify both services before resuming. Never pair a legacy web Worker with legacy compute against the new schema. It ignores credential scopes. For rollback, keep requests paused and restore the matching pre-upgrade data and Worker pair together or roll forward. No historical messages should start on upgrade.

Existing Claude aliases remain provider accounts. Assign legacy GitHub links explicitly to their private revision. Reconnect existing OAuth clients for owner-authorized model runs. Replace legacy API keys only if they need new permissions.

Run `bun run smoke` from `platform/` for public verification. Follow the authenticated checks in the platform guide when available. Model turns require separate approval. On failure pause further rollout, record the affected version and follow [rollback guidance](../../platform/README.md#rollback) within authorization.

For an authorized release record, append the UTC time, full Git SHA, PR, web and compute version IDs, migration identifiers, smoke and authenticated results, open risks and rollback target to [Brain](brain.md). Distinguish partial releases, failed checks and unchanged services. Update the handoff if status changed. Dry runs belong in the brief.

## Compact console upgrade

After migration 0021, check a backup of D1 and rehearse [0022](../../platform/packages/features/migrations/0022_simplify.sql) against isolated data. Apply it immediately before the web rollout. It disables the mission transitions and token ceilings, preserves the single active turn per controller and copies schedules with their delivery keys. Review any existing integration that depended on an automatic cutoff. Recreate desired webhook subscriptions with the generic event format in the [platform guide](../../platform/README.md).

The old UI assumes removed triggers and enforcement still exist. A Worker rollback alone cannot restore those behaviors. Prefer a forward fix or coordinate a compatible database recovery with reconciliation of work received since the backup.

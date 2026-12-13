# Chat and GitHub reviews on Cloudflare

This private Worker runs repository-free Chat, checkout tests and read-only reviews with isolated per-thread containers and disposable checkout tests. It also retains the offline machine check. The web Worker is the only service caller. Sending a cloud message as the owner, a freshly authorized OAuth client or an API key with threads and runs permissions starts Claude automatically. Device controllers retain foreground approval.

## Prepare a release

Use Node 24, Bun and Docker. Install both workspaces as described in the [platform guide](../README.md). From `platform/`, run the local checks first.

```sh
bun run test
bun run typecheck
bun run dry-run
(cd compute && ../apps/web/node_modules/.bin/wrangler deploy --dry-run)
```

Follow the [source and release process](../../docs/processes/release.md). For the provider upgrade, drain active turns and deploy private compute first. It rejects older unscoped requests. Apply migration `0021_environment_access.sql`, then deploy web. Keep provisioning and model use paused until both versions agree. See the [release notes](../../docs/processes/release.md) for rollback constraints.

```sh
(cd apps/web && bunx wrangler d1 migrations apply DB --remote)
bun run deploy:compute
# Apply the D1 migration as described in the platform guide.
bun run deploy
```

## Connect your Claude subscription

1. On a trusted machine, run `claude setup-token` and complete [Anthropic’s own flow](https://code.claude.com/docs/en/authentication#generate-a-long-lived-token). Use your own subscription with the unmodified Claude Code client. This is a private single-owner deployment. See [Anthropic’s credential rules](https://code.claude.com/docs/en/legal-and-compliance). Never paste a token into Chat, MCP, a profile field, a setup script, a source file or a release record.
2. In [Cloudflare Secrets Store](https://developers.cloudflare.com/secrets-store/integrations/workers/), create a secret with Workers scope. For a private repository use a separate fine-grained GitHub credential with read-only Contents access for the intended repositories. Public checkout needs none.
3. Attach each secret to **agent-kit-compute** through a named Secrets Store binding. Keep binding definitions in the reviewed compute Wrangler configuration so deployments retain them. The [production configuration](wrangler.jsonc) references the owner’s subscription through `AK_OWNER_CLAUDE_BLUE`. Create the corresponding Secrets Store entry before deployment. For another account, use the appropriate store and binding names. An example block follows. Substitute the store ID and secret names. Never add a value to this file.

```json
{
  "secrets_store_secrets": [
    {
      "binding": "AK_OWNER_CLAUDE_BLUE",
      "store_id": "<store-id>",
      "secret_name": "personal-blue"
    },
    {
      "binding": "AK_OWNER_CLAUDE_GREEN",
      "store_id": "<store-id>",
      "secret_name": "personal-green"
    },
    {
      "binding": "AK_OWNER_GITHUB_READ",
      "store_id": "<store-id>",
      "secret_name": "github-read"
    }
  ]
}
```

4. In **Settings → Providers**, link a Claude subscription or an Anthropic API key by binding name, choose an alias and set the UTC expiration. Use `default` or select a named provider account in the composer. Anthropic API keys use the separate `AK_OWNER_ANTHROPIC_` prefix and API billing. A rotation cannot switch billing methods. Never supply values to the app or MCP.
5. In **Settings → Environments**, publish your workspace independently. For a private repository, open **Environment credentials** and link a dedicated GitHub read binding to that revision. Revisions never inherit GitHub access. Removed or rotated slots remain reserved for the original revision. A new revision needs a fresh binding. Legacy GitHub links require explicit assignment.
6. Use **Check again** on the first-run screen or `ak setup status`. Readiness checks the binding without a model call. The actual provider verifies access on the first message. Store only the raw credential on one line. Private compute can join terminal-wrapped lines of one Claude subscription token without modifying the stored value. It never evaluates shell syntax. GitHub and API keys receive no line joining. Authentication errors distinguish credential rejection, access denial and missing login. Inspect the selected provider before rotating a secret. The runner discards upstream error text. A thread pins its account identity when the run starts.

The owner binding prefixes are `AK_OWNER_CLAUDE_` and `AK_OWNER_GITHUB_`, followed by an uppercase letter and up to 47 uppercase letters, digits or underscores. The [binding rules](../packages/features/src/credential-ref.ts) reserve a separate namespace for each user. Existing single-owner Worker secrets named `CLAUDE_CODE_OAUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN_<ALIAS>` and `GITHUB_READ_TOKEN` can be linked explicitly with an expiry. There is no implicit fallback to these secrets. Local controllers retain their native sign-in and local profiles.

### Rotation and removal

Create a fresh Cloudflare binding for the same provider account. Select **Rotate credential** and assign it to the existing alias with a new expiration. **Rotate all credentials** applies a complete set in one database statement. A stale version, duplicate or omitted replacement rejects the set. Avoid overwriting an active binding directly because that bypasses the application’s revision checks.

Rotation and expiry edits invalidate queued runs. Removing a link blocks future use. Recreating the same alias does not reopen a thread pinned to a deleted credential. Bulk removal requires typing `REMOVE ALL` and affects the links on that settings page. The management action without a provider filter covers all of the owner’s links. Credentials already supplied to a running process cannot be recalled. Stop active turns and revoke old tokens at the provider, then remove unused bindings and values in Cloudflare. Application infrastructure secrets and local accounts are outside this page.

### Credential tools

Authenticated MCP clients have these tools with ordinary consent. Hosted and paired Chat agents get only provider alias metadata from `list_credentials`. Reference changes are restricted to the signed-in UI, authenticated external MCP clients and the [management CLI](../cli/README.md).

| Tool                       | Purpose                                                                                                                               |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `get_setup`                | Check Chat or an environment and get the next configuration step.                                                                     |
| `list_providers`           | List accounts and billing methods independently of workspaces.                                                                        |
| `list_credentials`         | Read status, expiry, version and ID for this user’s aliases.                                                                          |
| `list_credential_bindings` | Discover eligible private compute bindings by name, without their values.                                                             |
| `manage_credentials`       | Submit a strict `change` object. Supported actions are `link`, `assign`, `expiry`, `rotate`, `rotate_all`, `remove` and `remove_all`. |

For example, after attaching a Cloudflare binding, use these arguments with `manage_credentials`. Replace the expiration with the actual cutoff.

```json
{
  "change": {
    "action": "link",
    "provider": "claude",
    "alias": "personal",
    "slot": "AK_OWNER_CLAUDE_BLUE",
    "expiresAt": "2027-06-01T10:00:00Z"
  }
}
```

For a rotation use `id` and `version` from the latest list, the replacement `slot` and `expiresAt`. Bulk rotation takes a `replacements` array of those four fields for every credential. Expiry edits use ID, version and expiry. Removal uses ID and version, or `confirm` equal to `REMOVE ALL` for bulk removal. To choose a subscription independently of an environment, pass `account` to `start_environment_thread`.

Finish the release with the [production checks](../README.md#verify-and-deploy). Keep the compute service private.

## Start with Chat

1. Open a new thread at `/app`. **Chat** starts without a checkout or environment revision. Choose a linked Claude account. Chat uses Opus 5.5 and medium effort. If the hosted profile is missing, choose a [paired controller](../controller/README.md) with a signed-in Claude Code or Codex client and keep the Chat role.
2. Type a request, or use **Set up a cloud environment** to fill an editable example. For instance, “Set up a Cloudflare environment called Video review for flooper68/agent-kit on main. Install jq and verify package.json, Node, pnpm, Bun, FFmpeg and jq.”
3. Send the message. On a controller use its foreground RUN prompt. Chat can test a public checkout. Configure private access from the owner console or an authorized management client. A failed setup leaves a failure receipt and publishes no revision.
4. Check the receipt in the thread. **Start thread** opens a new composer with that exact revision. An agent-created revision uses the resolved commit as its ref. Request a new revision to pick up a moving branch. The link starts no model work.
5. Send the actual review question. Sending starts the review. Checkout only verifies the workspace.

## Environment tools

The Chat guest receives a stdio MCP server. Its network interceptor routes only the environment tool calls to the private `ChatTools` entrypoint. A paired controller instead signs requests for its assigned turn. Access is limited to direct owner messages on active approved Chat turns. Repository review guests have no management tools.

For external clients, connect through `/mcp` or use the [CLI](../cli/README.md). Environment access is included automatically with valid OAuth consent, including existing connections. Refresh cached tool lists. Disconnect a client in **Settings → Connections → CLI & MCP** to block further calls. New OAuth consent includes running Claude. Older clients need fresh consent.

| Tool                       | Effect                                                                                                                                                                     |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_environments`        | Read available image names, binding availability and active cloud revisions.                                                                                               |
| `create_environment`       | Test and publish a public revision. Private setup first reserves a revision for linking GitHub access and returns `verified: false`. The same name creates a new revision. |
| `test_environment`         | Retest an existing revision by environment ID without a model call.                                                                                                        |
| `start_environment_thread` | External clients only. Supply a title and optional environment ID to create an empty review thread or plain Chat.                                                          |

Example arguments for `create_environment` follow.

```json
{
  "name": "Video review",
  "repository": "flooper68/agent-kit",
  "ref": "main",
  "privateRepo": false,
  "image": "runner",
  "packages": ["jq"],
  "setup": "test -f package.json && ffmpeg -version && jq --version",
  "model": "claude-opus-5-5",
  "effort": "medium"
}
```

Setup costs compute. Each Chat turn permits three tests, or three per minute for a connected client. The setup path rechecks access after testing before it publishes. Stopping a turn blocks publication of an unfinished test. An already started test may finish using compute.

## Runtime definition

- The [Dockerfile](Dockerfile) provides Node 24, pnpm, Bun, FFmpeg, Git, ripgrep and Claude Code. Put additional trusted base images under the [Wrangler image map](wrangler.jsonc) and deploy them with the same shim, users and executable contract. MCP selects an installed image name. It cannot deploy an arbitrary Dockerfile.
- Optional extra package names (up to 12) are passed as arguments to apt before checkout, using the image's Debian bookworm repositories. Package versions follow that repository at each run. Bake versions into a trusted image for reproducible toolchains.
- Optional Bash runs after checkout as the unprivileged `setup` user. It must exit successfully within 90 seconds, leave tracked files unchanged and preserve HEAD. No arbitrary package registries, interactive input, credentials or background services are provided. The script text is stored in the environment. Never include secret values. Output is discarded and the receipt reports success or failure.
- Each independent review child gets a fresh workspace for its commit. Normal threads reuse a workspace. The setup step and the subsequent Claude process run under separate users. Keep the approved image and setup code within the owner's trust boundary. The owner can inspect setup before sending a message.

## Run one review

1. In **Settings → Environments → Cloudflare review**, choose a GitHub owner/repository, branch, tag or full commit, model and effort. The defaults are `flooper68/agent-kit`, `main`, Opus 5.5 and medium. Select private access only when needed. Publish the revision.
2. Expand the revision and select **Test checkout**. Verify the commit, Node, pnpm, Git and Claude Code versions. This uses Cloudflare compute and makes no model request. It cannot verify plan entitlements. Only pushed files can be reviewed. Use a full SHA to review exactly the tested commit even if the branch advances.
3. Choose **Start review thread**, or select **Cloudflare** and the revision in the new thread composer. Send a question such as “Review the codebase for correctness regressions. Rank findings by impact and cite file paths and line numbers.”
4. Sending shares source context with Claude and consumes Cloudflare compute and the chosen subscription or Anthropic API billing. Review the reply and **Activity** receipt. Stop requests guest termination and fences late replies. If compute cannot confirm, retry Stop. The turn keeps its slot until confirmed, finished or expired. Usage already incurred may still count.
5. The first successful thread checkout pins its commit. The next message resumes Claude’s native session. An older thread uses its last four completed exchanges once to migrate to a new native session. Choose another account by starting a new thread on the same revision. Changing the ref, model or effort requires a new revision.

## Thread persistence

New Chat and ordinary review turns use the thread UUID as their native Claude session ID. The worker snapshots a successful turn’s filesystem before publishing its reply. D1 advances the checkpoint pointer only on settlement. A matching warm container can resume immediately. After three idle minutes it may stop. The next turn restores the committed checkpoint, including native history and checked-out files. Controller workspaces and one-shot review children use separate execution paths.

[Cloudflare container snapshots](https://developers.cloudflare.com/containers/guides/snapshots/) contain the full filesystem, including private checkout content and native transcripts. Cloudflare documents a 30-day retention period refreshed on restore and image compatibility constraints. Treat snapshots as private data. If a snapshot expires or cannot be restored, start a new thread. Setup commands must never write secrets to disk. A stopped or failed turn cannot replace the last successful checkpoint.

## Execution limits

- Review uses Read, Glob and Grep. The model cannot invoke repository hooks, custom settings, MCP, shell, edits or dependency installation. The checkout is shallow and omits submodule contents and Git LFS downloads.
- Container internet access is off. [HTTPS intercepts](https://developers.cloudflare.com/containers/configuration/outbound-traffic/) allow scoped GitHub reads, signed Debian package downloads when requested and the Anthropic API for the model. Chat uses a separate private HTTP interception for MCP. The unmodified CLI receives the selected provider credential only during model execution. Setup runs without it. There is no billing fallback.
- One active cloud model turn at a time shares the workspace and ancestor token limits. The CLI has a 32-step and nine-minute bound. Replies beyond 8,000 characters are marked truncated. The UI shows checkout and review progress, then the final reply. Reported usage includes cache reads and creation. Missing or interrupted receipts cannot establish total billing.
- A queue redelivery cannot repeat a started turn. After failure inspect Activity, correct configuration, and send a new question. Revoke a revision to block future turns. Use Stop for a running turn.

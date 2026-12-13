# Chat and GitHub reviews on Cloudflare

This private Worker runs repository-free Chat, checkout tests and read-only reviews in separate disposable containers. It also retains the offline machine check. The web Worker is the only service caller. Only the signed-in owner can approve a turn. A message, webhook, schedule or MCP call alone cannot start Claude.

## Prepare a release

Use Node 24, Bun and Docker. Install both workspaces as described in the [platform guide](../README.md). From `platform/`, run the local checks first.

```sh
bun run test
bun run typecheck
bun run dry-run
(cd compute && ../apps/web/node_modules/.bin/wrangler deploy --dry-run)
```

Follow the [source and release process](../../docs/processes/release.md) first. For the upgrade from release 18, apply migrations through `0018_chat_setup.sql`. Deploy web first to expose the named `ChatTools` entrypoint to the private service binding, then deploy compute. The existing web Worker already binds to compute. Chat approval waits for the new compute version. Verify the Cloudflare account and resource names before using these production commands.

```sh
(cd apps/web && bunx wrangler d1 migrations apply DB --remote)
bun run deploy
bun run deploy:compute
```

## Connect your Claude subscription

Use your own [Claude Code sign-in](https://code.claude.com/docs/en/authentication#generate-a-long-lived-token) on a trusted terminal. Run `claude setup-token` and complete Anthropic's browser flow. Supply the result directly at Wrangler's hidden prompt for the private compute Worker. Keep it out of the web Worker, repository, chat, shell history and controller profiles.

```sh
(cd compute && ../apps/web/node_modules/.bin/wrangler secret put CLAUDE_CODE_OAUTH_TOKEN)
```

The `default` profile uses this secret. A named profile such as `work` requires its own `CLAUDE_CODE_OAUTH_TOKEN_WORK`. An absent alias fails closed. Rotate an expired token at the same prompt. Published revisions pin the alias, so replacing its secret affects existing threads. Use a new alias and revision when switching accounts. This is a personal, single-owner installation of the unmodified CLI. Review [Anthropic's hosted usage conditions](https://code.claude.com/docs/en/legal-and-compliance) before offering it to anyone else.

Public repositories need no GitHub credentials. For private access, provision `GITHUB_READ_TOKEN` on compute using the same Wrangler command with that secret name. Limit the fine-grained token to read-only Contents access for the intended repository. The network handler adds GitHub authentication only to the selected repository's Git read requests. The checkout receives no GitHub token.

Finish the release with the [production checks](../README.md#verify-and-deploy). Keep the compute service private.

## Start with Chat

1. Open a new thread at `/app`. **Chat** starts without a checkout or environment revision. It uses the default Claude subscription, Opus 5.5 and medium effort. If the hosted profile is missing, choose a [paired controller](../controller/README.md) with a signed-in Claude Code or Codex client and keep the Chat role.
2. Type a request, or use **Set up a cloud environment** to fill an editable example. For instance, “Set up a Cloudflare environment called Video review for flooper68/agent-kit on main. Install jq and verify package.json, Node, pnpm, Bun, FFmpeg and jq.”
3. Send and approve one chat turn. On a controller use its foreground RUN prompt. The agent can test a public checkout or use the preconfigured GitHub read binding. It can never create a GitHub grant. A failed setup leaves a failure receipt and publishes no revision.
4. Check the receipt in the thread. **Start thread** opens a new composer with that exact revision. An agent-created revision uses the resolved commit as its ref. Request a new revision to pick up a moving branch. The link starts no model work.
5. Send the actual review question. Review approval is separate. A passed checkout confirms tools and source, not a valid subscription or model entitlement.

## Environment tools

The Chat guest receives a stdio MCP server. Its network interceptor routes only the environment tool calls to the private `ChatTools` entrypoint. A paired controller instead signs requests for its assigned turn. Access is limited to direct owner messages on active approved Chat turns. Repository review guests have no management tools.

For external clients, connect through `/mcp`, then enable **Allow environment access** for the selected client under **Settings → Connections → MCP clients**. Refresh the client's tool list. Existing grants do not receive these tools automatically. Removing access or disconnecting blocks further calls.

| Tool                       | Effect                                                                                                            |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `list_environments`        | Read available image names, binding availability and active cloud revisions.                                      |
| `create_environment`       | Test and publish an immutable revision. The same name creates a new revision.                                     |
| `test_environment`         | Retest an existing revision by environment ID without a model call.                                               |
| `start_environment_thread` | External clients only. Supply a title and optional environment ID to create an empty review thread or plain Chat. |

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
  "profile": "default",
  "model": "claude-opus-5-5",
  "effort": "medium"
}
```

Setup costs compute. Each Chat turn permits three tests, or three per minute for a connected client. The setup path rechecks access after testing before it publishes. Stopping a turn blocks publication of an unfinished test. An already started test may finish using compute.

## Runtime definition

- The [Dockerfile](Dockerfile) provides Node 24, pnpm, Bun, FFmpeg, Git, ripgrep and Claude Code. Put additional trusted base images under the [Wrangler image map](wrangler.jsonc) and deploy them with the same shim, users and executable contract. MCP selects an installed image name. It cannot deploy an arbitrary Dockerfile.
- Optional extra package names (up to 12) are passed as arguments to apt before checkout, using the image's Debian bookworm repositories. Package versions follow that repository at each run. Bake versions into a trusted image for reproducible toolchains.
- Optional Bash runs after checkout as the unprivileged `setup` user. It must exit successfully within 90 seconds, leave tracked files unchanged and preserve HEAD. No arbitrary package registries, interactive input, credentials or background services are provided. The script text is stored in the environment. Never include secret values. Output is discarded and the receipt reports success or failure.
- Each review recreates the workspace. The setup step and the subsequent Claude process run under separate users. Keep the approved image and setup code within the owner's trust boundary. The owner can inspect setup before approving a review.

## Run one review

1. In **Settings → Environments → Cloudflare review**, choose a profile, GitHub owner/repository, branch, tag or full commit, model and effort. The defaults are `flooper68/agent-kit`, `main`, Opus 5.5 and medium. Select private access only when needed. Publish the revision.
2. Expand the revision and select **Test checkout**. Verify the commit, Node, pnpm, Git and Claude Code versions and subscription secret presence. This uses Cloudflare compute and makes no model request. It cannot verify plan entitlements. Only pushed files can be reviewed. Use a full SHA to review exactly the tested commit even if the branch advances.
3. Choose **Start review thread**, or select **Cloudflare** and the revision in the new thread composer. Send a question such as “Review the codebase for correctness regressions. Rank findings by impact and cite file paths and line numbers.”
4. Check the repository and profile, then click **Approve one review**. This sends source context to Claude and may consume subscription usage and Cloudflare compute. Review the reply and **Activity** receipt. Stop requests guest termination and fences late replies. If compute cannot confirm, retry Stop. The turn keeps its slot until confirmed, finished or expired. Usage already incurred may still count.
5. Approve follow-ups individually. The first successful thread checkout pins its commit. Each turn starts fresh with the last four completed exchanges from that thread. To change the commit, account, model or effort, publish a revision and start another thread.

## Execution limits

- Review uses Read, Glob and Grep. The model cannot invoke repository hooks, custom settings, MCP, shell, edits or dependency installation. The checkout is shallow and omits submodule contents and Git LFS downloads.
- Container internet access is off. [HTTPS intercepts](https://developers.cloudflare.com/containers/configuration/outbound-traffic/) allow scoped GitHub reads, signed Debian package downloads when requested and the Anthropic API for the model. Chat uses a separate private HTTP interception for MCP. The unmodified CLI receives the owner's subscription credential only during the approved review. No API key fallback is configured.
- One active cloud model turn at a time shares the workspace and ancestor token limits. The CLI has a 32-step and nine-minute bound. Replies beyond 8,000 characters are marked truncated. The UI shows checkout and review progress, then the final reply. Reported usage includes cache reads and creation. Missing or interrupted receipts cannot establish total billing.
- A queue redelivery cannot repeat a started turn. After failure inspect Activity, correct configuration, and send a new question for a fresh approval. Revoke a revision to block future turns. Use Stop for a running turn.

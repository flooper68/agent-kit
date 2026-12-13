# Review a GitHub repository on Cloudflare

This private Worker runs the existing offline machine check and a separate read-only review in a disposable Linux container. The web Worker is the only service caller. Only the signed-in owner can approve a turn. A message, webhook, schedule or MCP call alone cannot start Claude.

## Prepare a release

Use Node 24, Bun and Docker. Install both workspaces as described in the [platform guide](../README.md). From `platform/`, run the local checks first.

```sh
bun run test
bun run typecheck
bun run dry-run
(cd compute && ../apps/web/node_modules/.bin/wrangler deploy --dry-run)
```

Follow the [source and release process](../../docs/processes/release.md) first. For a release, apply the additive D1 migrations including `0017_cloud_review.sql`, deploy compute, provision the owner secret, then deploy the web build. Verify the Cloudflare account and resource names before using these production commands.

```sh
(cd apps/web && bunx wrangler d1 migrations apply DB --remote)
bun run deploy:compute
```

## Connect your Claude subscription

Use your own [Claude Code sign-in](https://code.claude.com/docs/en/authentication#generate-a-long-lived-token) on a trusted terminal. Run `claude setup-token` and complete Anthropic's browser flow. Supply the result directly at Wrangler's hidden prompt for the private compute Worker. Keep it out of the web Worker, repository, chat, shell history and controller profiles.

```sh
(cd compute && ../apps/web/node_modules/.bin/wrangler secret put CLAUDE_CODE_OAUTH_TOKEN)
```

The `default` profile uses this secret. A named profile such as `work` requires its own `CLAUDE_CODE_OAUTH_TOKEN_WORK`. An absent alias fails closed. Rotate an expired token at the same prompt. Published revisions pin the alias, so replacing its secret affects existing threads. Use a new alias and revision when switching accounts. This is a personal, single-owner installation of the unmodified CLI. Review [Anthropic's hosted usage conditions](https://code.claude.com/docs/en/legal-and-compliance) before offering it to anyone else.

Public repositories need no GitHub credentials. For private access, provision `GITHUB_READ_TOKEN` on compute using the same Wrangler command with that secret name. Limit the fine-grained token to read-only Contents access for the intended repository. The network handler adds GitHub authentication only to the selected repository's Git read requests. The checkout receives no GitHub token.

Finish the release from `platform/` with `bun run deploy` and the [production checks](../README.md#verify-and-deploy). Keep the compute service private.

## Run one review

1. In **Settings → Environments → Cloudflare review**, choose a profile, GitHub owner/repository, branch, tag or full commit, model and effort. The defaults are `flooper68/agent-kit`, `main`, Opus 5.5 and medium. Select private access only when needed. Publish the revision.
2. Expand the revision and select **Test checkout**. Verify the commit, Node, pnpm, Git and Claude Code versions and subscription secret presence. This uses Cloudflare compute and makes no model request. It cannot verify plan entitlements. Only pushed files can be reviewed. Use a full SHA to review exactly the tested commit even if the branch advances.
3. Choose **Start review thread**, or select **Cloudflare** and the revision in the new thread composer. Send a question such as “Review the codebase for correctness regressions. Rank findings by impact and cite file paths and line numbers.”
4. Check the repository and profile, then click **Approve one review**. This sends source context to Claude and may consume subscription usage and Cloudflare compute. Review the reply and **Activity** receipt. Stop requests guest termination and fences late replies. If compute cannot confirm, retry Stop. The turn keeps its slot until confirmed, finished or expired. Usage already incurred may still count.
5. Approve follow-ups individually. The first successful thread checkout pins its commit. Each turn starts fresh with the last four completed exchanges from that thread. To change the commit, account, model or effort, publish a revision and start another thread.

## Execution limits

- The image provides Node.js 24, pnpm 10, Git, ripgrep and Claude Code. Review uses Read, Glob and Grep. Repository hooks, custom settings, MCP, shell, edits and dependency installation are disabled. The checkout is shallow and omits submodule contents and Git LFS downloads.
- Container internet access is off. [HTTPS intercepts](https://developers.cloudflare.com/containers/configuration/outbound-traffic/) allow GitHub Git reads and the Anthropic API. The unmodified CLI receives the owner's subscription credential only during the approved review. No API key fallback is configured.
- One active cloud review at a time shares the workspace and ancestor token limits. The CLI has a 32-step and nine-minute bound. Replies beyond 8,000 characters are marked truncated. The UI shows checkout and review progress, then the final reply. Reported usage includes cache reads and creation. Missing or interrupted receipts cannot establish total billing.
- A queue redelivery cannot repeat a started turn. After failure inspect Activity, correct configuration, and send a new question for a fresh approval. Revoke a revision to block future turns. Use Stop for a running turn.

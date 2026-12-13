# Agent Kit on Cloudflare

Production runs at [agent-kit.flooper.me](https://agent-kit.flooper.me). The site is public. The [console](https://agent-kit.flooper.me/app) requires the single pre-provisioned owner. Signup, invitations and sample accounts are disabled. MCP clients can register through a rate-limited endpoint. Access still requires owner consent.

## After signing in

Use the [management CLI](cli/README.md) with `bun run ak login` or create an expiring Agent Kit API key in [Connections](https://agent-kit.flooper.me/connections). Follow the [deployment sequence](../docs/processes/release.md) for migration 0021.

New conversations open in [Chat](compute/README.md#start-with-chat). Ask the agent to create and test a cloud environment, check its receipt and choose **Start thread**. The first chat has no repository. The next thread uses the tested commit. Choose a provider for each thread. Cloud messages run on send.

[Start a thread](https://agent-kit.flooper.me/app) by typing a task. Choose the machine above the composer and the harness beside Send. **+** opens optional settings for the role, title, environment and token target. Sending creates the thread and queues its first message. Manual delivery to the owner inbox works without a machine. Controller turns need approval on the device. For [Cloudflare code reviews](compute/README.md), choose **Cloudflare** above the composer and select the environment and provider account.

In an existing thread, choose **+ → New child thread** to delegate or **+ → Send to thread** to route a message. The destination appears above your draft. Select the destination chip to cancel a handoff. Click the thread title to see assignments, related threads, controls, budget and activity.

Open the split icon for a second conversation or Shift-click a thread in the sidebar. Drag the divider to resize, double-click to reset, or use the arrow keys while the divider has focus. The pane menu lets you stack or swap the two panes. They become tabs on a phone. Pane layout is in the URL. Drafts are stored in the browser tab until sent or cleared on sign-out.

The profile menu at the bottom of the sidebar contains **Profile**, [Settings](https://agent-kit.flooper.me/settings), **Help** and **Log out**. Search Settings for machines, SSH or MCP clients under [Connections](https://agent-kit.flooper.me/machines). **Back to app** restores your previous pane layout. Theme, display name, send shortcut and preferred split orientation are browser preferences. Use **⌘K** or **Ctrl+K** to find any thread, action or page.

See [the Mac controller guide](controller/README.md) to pair a device and approve a turn. Workflow rules generate inbox messages, not model authorizations. The signed webhook endpoint stays off until a dedicated WEBHOOK_SECRET is provisioned. The five-minute Cron Trigger evaluates enabled schedules and checks for newly failed pipeline jobs. The owner can test duplicate delivery with the same reference on the poll and webhook buttons. Live upstream integrations are unverified.

[Cases](https://agent-kit.flooper.me/cases) queues a named fixture on an approved device. [Activity](https://agent-kit.flooper.me/activity) shows controller turns, timeline, reported token totals and local fixture evidence. It does not claim to observe provider-internal network calls.

## What runs

This is a focused adoption of the adjacent Cloudflare Starter at commit `a664071832907b2aff2eedcf3e4b068d70178abe`. See [its license](LICENSE.starter). The workspace retains the starter's Astro adapter, custom Worker, Drizzle D1 adapter, Better Auth core tables and server database cache, Cloudflare email port and adapter, scheduled handler, Queue and R2 architecture. Astro serves the workspace pages. A separate React entry renders the thread workspace, using the Agent Kit command palette and theme. Management pages keep their server-rendered forms. Product-specific authentication, policy and the pipeline check replace the starter signup and demo features.

- `apps/web/src/worker.ts` serves Astro, runs the consumer and expires old auth records hourly. Deployment metadata, Worker logs and traces are enabled.
- `apps/web/src/server/auth.ts` creates Better Auth for the current request. The only login form accepts an owner email and a short-lived code delivered through Cloudflare Email Service. Auth runs server-side. Only the allowlisted OAuth discovery, registration, grant, revocation and token endpoints are exposed alongside the login form. The owner ID, verified email and active status are checked before private access.
- `packages/features` contains schema, D1 migrations, adapters and job logic. **Run check** enqueues one no-model job, verifies the private R2 object and records transitions in D1. No subscription or model key is required.
- `scripts/site.mjs` builds the existing React site with Vite from the parent checkout. The public site and the console have separate entry points. Run this script before testing a console change if building Astro directly. The old Clerk, Fastify, Postgres and Redis runtime remains in the parent checkout and is excluded from production. No legacy data migration has run.
- The workspace has its own Bun lockfile so the starter's Worker build and the existing desktop SDK work can evolve independently.

## Verify and deploy

Start with the [source and release process](../docs/processes/release.md). Both deployment scripts require clean Git status and a HEAD matching the cached upstream main branch. Dry runs stay available during development.

Use Node 24 and Bun 1.3. Install the parent dependencies first, then from this directory run:

```sh
bun install --frozen-lockfile
bun run typecheck
bun run test
bun run dry-run
```

From apps/web use the pinned Wrangler binary for D1 migrations. Test new migrations with `bunx wrangler d1 migrations apply DB --local`, then apply reviewed additive migrations with `--remote`. Check the generated dist/server configuration has the production name, intended hostname and resource bindings. From `platform/` use `bun run deploy:compute` for the private service and `bun run deploy` for web. The web command rebuilds before deploying. Do not initialize the owner or rotate the signing secret during normal releases.

Initial provisioning only used a newly generated Better Auth secret and one owner row in D1. The first-deploy helper refuses to operate on an existing Worker. The owner mailbox is not in source control. Recovery requires authenticated administrative access to the Cloudflare account. Keep workers.dev and preview URLs disabled.

Verify the homepage, an actual demo video, GET /health/ready returning pass, /app redirecting to /sign-in without a session, /sign-up returning 404 and /api/receipt returning 401. For an authenticated smoke test, sign in, run a check, wait for the receipt, inspect the event timeline, then sign out. Never put a code or session token in an issue, log or deployment record.

## Local development

Use a separate local D1 database and a synthetic owner such as owner@example.test. Generate an independent dev-only BETTER_AUTH_SECRET of at least 32 characters. Keep it in ignored local vars and set APP_URL to the exact local origin. Run Astro dev after building the site. For built-Worker tests, remove production routes in a separate local-only copy of dist/server/wrangler.json and set its APP_URL to the local origin. Use Wrangler's local simulation with the same D1 persistence directory used for local migrations. Ensure the email binding stays local. Use the resulting simulated message for the synthetic account only.

## Rollback

Each release records the Worker version in Brain. If a later deployment regresses, restore the previous compatible Worker version using Wrangler rollback. Cloudflare resource state is separate from code. Keep prior readers compatible until new data, queues and artifact checks have passed. Do not roll back a database by dropping tables or replaying owner provisioning.

## Owner workflows

- [Roles](https://agent-kit.flooper.me/roles) stores draft, published and retired revisions. Publish a worker and a reviewer, then publish a manager explicitly allowed to delegate to those two revisions. A request to delegate outside the list is refused. Owner approval creates the child. An approved child result returns a message to the parent.
- [Missions](https://agent-kit.flooper.me/missions) creates a manager, worker and reviewer thread with a pinned brief. Discovery queues work. The candidate goes to independent review. A review starting with CHANGES: returns work to the worker. APPROVE: opens owner review. An unclear reply or three failed rounds blocks progress until owner direction. Accepting a result records a decision. It does not merge a live PR, roll back infrastructure, publish a campaign or send mail to a customer.
- [Environments](https://agent-kit.flooper.me/environments) defines profile aliases, placement and permitted gateway reads. The optional CONNECTOR_CONFIG Worker secret is a map keyed by connector name. Each configured entry holds an origin and a bearer credential. The server accepts fixed operations only, rejects redirects and logs operation metadata. Do not copy the configuration to controller machines. The allowlist does not establish a general egress boundary on trusted hosts.
- [Connections](https://agent-kit.flooper.me/connections) describes the HTTP MCP setup. The owner must grant access in the browser. The agent can list or read threads, queue messages, list roles, draft a role, start a thread and request delegation. OAuth consent includes [environment tools](compute/README.md#environment-tools) and [credential reference management](compute/README.md#credential-tools). New OAuth consents include automatic model usage. API keys require explicit permissions. Disconnecting removes consent. The access token is also bound to the authorizing owner session.
- [Providers](https://agent-kit.flooper.me/providers) manages Claude subscriptions and Anthropic API billing. [Environment credentials](https://agent-kit.flooper.me/credentials) assigns GitHub bindings to private revisions. Both support expiry, rotation and removal. See [setup](compute/README.md#connect-your-claude-subscription).
- [Limits](https://agent-kit.flooper.me/limits) lists profile usage and policy decisions. Rate and token totals are based on reported receipts. Provider-internal traffic and missing receipts remain unknown.
- The [private compute Worker](compute/README.md) runs Chat, isolated checks and read-only Claude Code reviews. Build the Linux image and dry-run its Wrangler config there before deploying a new version. The web Worker binds to the service as COMPUTE. Initial deployment uses no prewarmed guests.
- Run `node platform/scripts/acceptance.cjs PORT` from the repository root against an isolated, migrated Wrangler simulator with a synthetic owner and test-only email delivery. This checks missions, manual handoffs, limits, private artifacts, policy pinning and a disposable OAuth client including revocation. Use a fresh simulation directory with a distinct development signing key and no production services binding. Run the existing controller fixture suite separately. Never test a local code against a real mailbox.

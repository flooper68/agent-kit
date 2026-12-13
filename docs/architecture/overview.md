# Architecture and ownership

Use this map to find the runtime that owns a behavior. Follow a thread from the browser to the execution boundary before changing it.

| Area                            | Source and contract                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Public site and private console | [Site builder](../../platform/scripts/site.mjs) bundles separate entries from [React](../../apps/web/src/) and [shared UI](../../packages/ui/). The [console router](../../apps/web/src/console/navigation.ts) keeps React mounted across authenticated routes. See [ADR 0006](../decisions/0006-console-navigation.md). Never embed owner data in static assets. |
| Web Worker                      | [Astro pages](../../platform/apps/web/src/pages/) handle owner forms, API routes and MCP. [Auth](../../platform/apps/web/src/server/auth.ts) owns the single-owner session. Check origin on owner browser mutations. Keep controller signatures and scoped MCP access separate.                                                                                   |
| Data and work                   | [Features](../../platform/packages/features/src/) owns D1 transitions. [Migrations](../../platform/packages/features/migrations/) define constraints and triggers. The [Worker](../../platform/apps/web/src/worker.ts) consumes queues and runs scheduled tasks. R2 holds private artifacts.                                                                      |
| Execution                       | [Local controller](../../platform/controller/README.md) uses foreground approval on a trusted host. [Private compute](../../platform/compute/README.md) uses the COMPUTE service binding and disposable guests. Message delivery alone never authorizes model use.                                                                                                |
| Earlier stack                   | [Fastify](../../apps/server/README.md), Clerk, Postgres and legacy local agents have separate setup and deployment paths. Check the actual imports before assuming a root package ships in the Worker.                                                                                                                                                            |

## Development conventions

Use Bun workspaces, ES modules, strict TypeScript and checked indexed access. Use `workspace:*` for local dependencies and the shared UI exports for common controls. Follow existing ESLint and Prettier conventions, including the underscore prefix for intentionally unused variables.

Platform schema changes use ordered, additive D1 SQL migrations tested against a fresh local database and the previous schema. Retain compatibility during rolling deploys. Legacy Drizzle migrations include the generated journal. Keep the two migration histories separate.

The [verification matrix](testing.md) covers these boundaries. Record significant design choices in the [decision index](../decisions/README.md).

## Chat and environment setup

The [environment tools](../../platform/apps/web/src/server/environment-tools.ts) share validation and the [setup service](../../platform/packages/features/src/setup.ts) across OAuth, controller and private Worker calls. A setup receipt is distinct from a model authorization. See the [proposed decision](../decisions/0002-chat-setup.md) and [operating guide](../../platform/compute/README.md).

## Credential boundary

[Credential references](../../platform/packages/features/src/credentials.ts) are scoped to a user. [Private compute](../../platform/compute/credentials.ts) resolves named bindings at use time. See [decision 0003](../decisions/0003-credential-bindings.md) and the [operating guide](../../platform/compute/README.md#connect-your-claude-subscription).

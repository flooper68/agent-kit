# Agent Kit

Agent Kit is a single-owner workspace for threads, delegated tasks and approved model turns. The Cloudflare application lives in [platform/](platform/README.md). The web build also uses the React console and shared UI in this root workspace.

- [Management CLI](platform/cli/README.md) for OAuth login, API keys and terminal access to all client actions
- [Documentation index](docs/README.md) for setup, architecture and verification
- [Working with agents](docs/README.md#working-with-agents) for project context, Brain handoffs and review
- [Development process](docs/processes/development.md) for changes and releases
- [Changelog](CHANGELOG.md) for changes awaiting release

## Legacy workspace

The instructions below cover the original Fastify, Clerk and Vite application. Use the platform guide above to develop or deploy the owner console.

## Structure

- `packages/ui` - React component library with Storybook
- `apps/server` - Fastify HTTP server
- `apps/web` - Vite React application

## Prerequisites

- [Bun](https://bun.sh/) >= 1.2.0

## Getting Started

### Install Dependencies

```bash
bun install
```

### Development

Run all packages in development mode:

```bash
bun run dev
```

Or run individual packages:

```bash
bun run dev:web        # Vite React app (port 5173)
bun run dev:server     # Fastify server (port 3000)
bun run dev:storybook  # Storybook (port 6006)
```

### Build

Build all packages:

```bash
bun run build
```

### Linting & Formatting

```bash
bun run lint          # Run ESLint
bun run lint:fix      # Fix ESLint errors
bun run format        # Format with Prettier
bun run format:check  # Check formatting
```

### Type Checking

```bash
bun run typecheck
```

### Checks

```bash
bun run check         # Format, lint, typecheck and build
```

## Package Scripts

| Script            | Description                      |
| ----------------- | -------------------------------- |
| `dev`             | Run all packages in dev mode     |
| `dev:web`         | Run Vite React app               |
| `dev:server`      | Run Fastify server               |
| `dev:storybook`   | Run Storybook                    |
| `build`           | Build all packages               |
| `build:ui`        | Build UI library                 |
| `build:web`       | Build web app                    |
| `build:server`    | Build server                     |
| `build:storybook` | Build Storybook static site      |
| `lint`            | Run ESLint                       |
| `lint:fix`        | Run ESLint with auto-fix         |
| `format`          | Format all files with Prettier   |
| `format:check`    | Check Prettier formatting        |
| `typecheck`       | Run TypeScript type checking     |
| `clean`           | Remove all node_modules and dist |

## Adding Dependencies

To add a dependency to a specific package:

```bash
bun add <package-name> --cwd packages/ui
bun add <package-name> --cwd apps/web
bun add <package-name> --cwd apps/server
```

## Using UI Components in Web App

Import components from the UI library:

```tsx
import { Button } from '@agent-kit/ui';

function App() {
  return <Button variant="primary">Click me</Button>;
}
```

## Authentication & Multitenancy

Agent Kit uses [Clerk](https://clerk.com) for authentication with a multi-tenant architecture based on Organizations.

### How It Works

- **Users** authenticate via Clerk (email/password or OAuth)
- **Organizations** represent projects/tenants - each user can belong to multiple organizations
- **Role-based access** with `org:admin` and `org:member` roles
- **Tenant isolation** - all data (sessions, artifacts) is scoped by `orgId`

### Key Features

| Feature                | Description                                                                           |
| ---------------------- | ------------------------------------------------------------------------------------- |
| JWT Authentication     | Tokens verified on backend via `@clerk/backend`                                       |
| Organization Switching | Users can switch between organizations in the UI                                      |
| Role-Based Procedures  | tRPC procedures enforce auth (`protectedProcedure`, `orgProcedure`, `adminProcedure`) |
| WebSocket Auth         | Real-time connections authenticated via connection params                             |
| Tenant Isolation       | Database queries filter by `orgId` to prevent cross-tenant access                     |

### Required Environment Variables

**Backend (`apps/server/.env`):**

```bash
CLERK_SECRET_KEY=sk_test_...      # Backend JWT verification
CLERK_PUBLISHABLE_KEY=pk_test_... # Clerk API calls
```

**Frontend (`apps/web/.env`):**

```bash
VITE_CLERK_PUBLISHABLE_KEY=pk_test_...
```

For detailed setup instructions, see [docs/clerk-setup.md](./docs/clerk-setup.md).

## Documentation

- [Clerk Setup](./docs/clerk-setup.md) - Authentication and multi-tenancy configuration
- [Cache Invalidation](./docs/cache-invalidation.md) - Real-time UI updates and tRPC query invalidation patterns
- [Command Palette](./docs/command-palette.md) - Keyboard-driven command system architecture
- [Local Agents](./docs/local-agents.md) - Run AI agents on your local machine with file system access
- [Local Agent Authentication](./docs/local-agent-authentication.md) - HMAC mutual authentication protocol for secure agent connections
- [Session Management](./docs/session-management.md) - Session lifecycle, streaming, and real-time event processing
- [Skills](./docs/skills.md) - Documentation bundles that teach agents how to use tools
- [UI Patterns](./docs/ui-patterns.md) - Navigation patterns, header actions, and page layouts

## Local Agents

Run AI agents on your local machine with access to your file system and local tools.

**[Local Agents Documentation](./docs/local-agents.md)** - Complete guide covering architecture, setup, and usage

**Quick Links:**

- [What are Local Agents?](./docs/local-agents.md#introduction)
- [Quick Start Guide](./docs/local-agents.md#quick-start-guide)
- [Architecture Overview](./docs/local-agents.md#architecture-overview)
- [Authentication Protocol](./docs/local-agent-authentication.md) - HMAC mutual authentication
- [Troubleshooting](./docs/local-agents.md#troubleshooting)

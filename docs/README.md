# Running, testing and packaging

Why things are the way they are is in Brain, project `agent-kit`. This page
only says how to work with the code, and grows as the parts are built.

## Commands

Run these from the root. `build`, `typecheck`, `lint` and `test` mean the same
inside a package.

| Command                 | Does                                              |
| ----------------------- | ------------------------------------------------- |
| `bun install`           | Installs everything                               |
| `bun run dev`           | Runs the service and the app, restarts on changes |
| `bun run dev:storybook` | Shows the chat components on port 6006            |
| `bun run build`         | Builds every package                              |
| `bun run typecheck`     | Checks types                                      |
| `bun run lint`          | Runs ESLint                                       |
| `bun run test`          | Runs the Vitest tests                             |
| `bun run format`        | Formats with Prettier                             |
| `bun run check`         | Format check, lint, types, tests and build        |

Bun installs packages and runs scripts. Node 24 runs the service.

## Packaging

Nothing is packaged yet.

## Landing page

See [apps/site](../apps/site/README.md).

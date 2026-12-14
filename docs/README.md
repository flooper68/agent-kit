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

## Service

```sh
bun run build
node apps/service/dist/agent-kit.js service install my-machine
```

This copies the program to `~/.agent-kit/bin`, starts it with `launchd` and at
every login, and links the `agent-kit` command into `~/.local/bin` when that
folder exists. Run it again to update. Then:

| Command                                      | Does                               |
| -------------------------------------------- | ---------------------------------- |
| `agent-kit status`                           | Says what runs and which agents    |
| `agent-kit logs`                             | Follows `~/.agent-kit/service.log` |
| `agent-kit service start \| stop \| restart` | Controls the service               |
| `agent-kit service uninstall`                | Removes the program, not the data  |

| Variable             | Meaning                                                  |
| -------------------- | -------------------------------------------------------- |
| `AGENT_KIT_HOME`     | Where the service keeps its data. Default `~/.agent-kit` |
| `AGENT_KIT_PORT`     | Its port on `127.0.0.1`. Default 4780                    |
| `AGENT_KIT_MACHINE`  | This machine's name                                      |
| `AGENT_KIT_FAKE`     | A scripted agent in place of the real ones               |
| `AGENT_KIT_RECORD`   | A folder for raw agent messages. They hold personal data |
| `AGENT_KIT_APP_DATA` | Where the app keeps its settings                         |

To work on the code without touching the installed service, give both the
service and the app another home and port:

```sh
AGENT_KIT_HOME=$PWD/tmp/home AGENT_KIT_PORT=4790 AGENT_KIT_FAKE=1 bun run dev
```

## App

`bun run --cwd apps/desktop test:e2e` builds the app and drives it with
Playwright against a service with the scripted agent.

## Packaging

```sh
bun run --cwd apps/desktop package
ditto "apps/desktop/dist/mac-arm64/Agent Kit.app" "/Applications/Agent Kit.app"
```

Quit the app before you replace it. It contains the service and can install it.
It is signed for this Mac only, because there is no Apple developer identity.

## Landing page

See [apps/site](../apps/site/README.md).

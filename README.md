# Agent Kit

A desktop app, with a small background service on each machine, for running
Claude Code, Codex and Antigravity threads on several computers from one place
and letting them start and message each other.

It is built for one owner, who uses it every day, so far on two machines. It is
public to read, not a product: there are no releases, no support and no promise
that it works elsewhere or stays as it is.

## What works

- Start threads, follow them, write to them while they work, answer what they
  ask, and stop them. They go on when the app is closed.
- Threads on other machines, in the same list. The machines reach each other
  inside a Tailscale network.
- Agents start other threads, also on another machine, and get their reports.
  Other programs can do the same from a terminal or over MCP.
- Messages at a set time, and threads that go on by themselves after a usage
  limit.
- Usage and limits of all agents, and what the machines are busy with.
- The app runs on macOS, the service on macOS and Linux, also in WSL.

Each agent's own program does the work, with the sign-in that it has on that
machine.

## Folders

| Folder              | Holds                                                    |
| ------------------- | -------------------------------------------------------- |
| `apps/service`      | The background service and the `agent-kit` command       |
| `apps/desktop`      | The desktop app, in Electron and React                   |
| `apps/storybook`    | Storybook, to look at the chat components by themselves  |
| `apps/site`         | The landing page at `agent-kit.flooper.me`               |
| `packages/protocol` | What the service and the app say to each other, as types |
| `packages/ui`       | Chat components: React and Tailwind 3                    |

## Run it

Needs [Bun](https://bun.sh) 1.3 and Node 24. This starts the service and the app
with a scripted agent and data of their own:

```sh
bun install
AGENT_KIT_HOME=$PWD/tmp/home AGENT_KIT_PORT=4790 AGENT_KIT_FAKE=1 bun run dev
```

Check it:

```sh
bun run check                              # format, lint, types, tests and build
bun run --cwd apps/desktop test:e2e        # drives the app in a window
```

Installing it, adding machines and packaging are in
[Running, testing and packaging](docs/README.md).

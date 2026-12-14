# Agent Kit

A desktop app, with a small background service on each machine, for running
Claude Code, Codex and Antigravity threads on several computers from one place
and letting them start and message each other. Built for one owner.

**Nothing works yet.** The service and the app are empty packages. What exists
is the chat component library and the landing page.

| Folder              | Holds                                                   |
| ------------------- | ------------------------------------------------------- |
| `apps/service`      | The background service. Empty.                          |
| `apps/desktop`      | The desktop app. Empty.                                 |
| `apps/storybook`    | Storybook, to look at the chat components by themselves |
| `apps/site`         | The landing page at `agent-kit.flooper.me`              |
| `packages/protocol` | Types shared by the service and the app. Almost empty.  |
| `packages/ui`       | Chat components: React and Tailwind 3                   |

## Run it

Needs [Bun](https://bun.sh) 1.3 and Node 24.

```sh
bun install
bun run dev:storybook   # the chat components, on port 6006
bun run check           # format, lint, types, tests and build
```

More in [Running, testing and packaging](docs/README.md).

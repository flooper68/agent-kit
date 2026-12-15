# Agent Kit

Run **Claude Code, Codex and Antigravity** from one desktop window. Choose the machine, working directory and permissions for each thread. Keep using the command-line tools and accounts you already have.

[Website](https://agent-kit.flooper.me/) · [Try it locally](#try-it-locally) · [Documentation](https://agent-kit.flooper.me/docs/) · [CLI and MCP](#cli-and-mcp)

<a href="apps/site/public/media/handoff.mp4">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="apps/site/public/media/question-dark.webp">
    <img alt="A Codex thread on kiln asks how to handle a filename mismatch found while checking a Claude thread’s import." src="apps/site/public/media/question.webp" width="100%">
  </picture>
</a>

**[Watch the cross-machine handoff](apps/site/public/media/handoff.mp4)** · 1 min 18 s · [Transcript](apps/site/public/media/handoff.txt)

The screenshots and walkthroughs use the desktop app with scripted replies, fictional computers and example usage data.

## Keep control of your setup

- **Switch providers in a thread.** Start with Claude and use Codex for the next turn. The new provider gets conversation messages. The previous program’s reasoning and command history stay out of the handoff.
- **Choose which machines cooperate.** Pair each service with your window. Connect two services separately to let their threads exchange messages.
- **Delegate a specific check.** Ask a thread on your Mac to start a Linux test on another host. Its final reply comes back to the caller. Questions and approvals go to you.
- **Leave work running.** Close the app while the service continues on an awake machine. Schedule a follow-up or queue a message during a turn.
- **Inspect resource use.** Check running threads, available memory, token counts and the limits each provider reports.

| [Machine connections](apps/site/public/media/machines.webp)                          | [Provider selection](apps/site/public/media/switch.webp)                   | [Token history](apps/site/public/media/tokens.webp)                      |
| ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| ![Map of two services paired with the desktop](apps/site/public/media/machines.webp) | ![Context available to a new provider](apps/site/public/media/switch.webp) | ![Example usage by day and provider](apps/site/public/media/tokens.webp) |

## Try it locally

On macOS, install Git, [Bun](https://bun.sh/) 1.3 and [Node.js](https://nodejs.org/) 24. This runs the window and service from source in separate demo directories. It needs no provider sign-in.

```sh
git clone https://github.com/flooper68/agent-kit.git
cd agent-kit
bun install
AGENT_KIT_HOME="$PWD/tmp/demo/service" \
AGENT_KIT_APP_DATA="$PWD/tmp/demo/app" \
AGENT_KIT_MACHINE=demo \
AGENT_KIT_PORT=4790 \
AGENT_KIT_FAKE=all bun run dev
```

Open **New thread**, send `ask Which drink?`, choose an answer and press **Answer**. The scripted agent repeats your choice. Quit the window and press Ctrl+C in the terminal to stop the demo.

For real work, [install the service and app](docs/running.md#service) and sign in to a provider on each machine that will run it.

## Where the work runs

```mermaid
flowchart LR
  app[Desktop app] --- a[Service on atlas]
  app --- b[Service on kiln]
  a <-->|Optional peer connection| b
  a --> claude[Claude Code]
  a --> agy[Antigravity]
  b --> codex[Codex]
```

A service stores its own threads and starts programs in local folders. You manage your checkouts and file synchronization. The desktop app can reach other machines over Tailscale. There is no hosted Agent Kit account. Provider requests can leave your network, including older messages if you switch programs.

[Data and permissions](https://agent-kit.flooper.me/docs/privacy/) · [Pair a machine](docs/running.md#more-machines) · [Setup walkthrough](apps/site/public/media/setup.mp4)

## CLI and MCP

With the service installed, run a thread in the current folder and print its reply.

```sh
agent-kit thread start "Check import paths for case mismatches" --agent codex --permission ask --wait
agent-kit thread list
```

MCP clients can use `agent-kit mcp` over standard input and output. An external client can request full access. Only connect clients you trust and review their requests. See [commands and MCP configuration](docs/running.md#from-a-terminal-and-from-other-programs).

## Development

| Path                                                            | Contents                              |
| --------------------------------------------------------------- | ------------------------------------- |
| [apps/desktop](apps/desktop)                                    | Electron and React window             |
| [apps/service](apps/service)                                    | Background service, CLI and MCP tools |
| [packages/protocol](packages/protocol)                          | Shared types and commands             |
| [packages/ui](packages/ui) and [apps/storybook](apps/storybook) | Components and examples               |
| [apps/docs](apps/docs) and [apps/site](apps/site)               | Public guides, homepage and media     |

```sh
bun run check
bun run --cwd apps/desktop test:e2e
bun run build:site
```

[Running, testing and packaging](docs/running.md) · [Writing docs](apps/docs/README.md) · [Previewing the site](apps/site/README.md)

## Status

A personal project for one owner. The desktop app targets macOS. The service runs on macOS and Linux, including WSL. Projects and their agents are in development on the way to 0.3. The source is public, with no packaged release, support commitment or compatibility guarantee.

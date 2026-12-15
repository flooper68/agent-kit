# Agent Kit

**[Cross Machine](#cross-machine) · [Cross Providers](#cross-providers) · [Projects](#projects)**

Manage your agent fleet from one desktop window. Choose the computer, folder and provider for each agent. Keep your existing accounts and command-line setup.

[Website](https://agent-kit.flooper.me/) · [Try it locally](#try-it-locally) · [Documentation](https://agent-kit.flooper.me/docs/) · [CLI and MCP](#cli-and-mcp)

<a href="apps/site/public/media/projects.mp4">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="apps/site/public/media/project-dark.webp">
    <img alt="Night Routes, a travel guide project with an editor, a researcher and a fact checker across two machines." src="apps/site/public/media/project.webp" width="100%">
  </picture>
</a>

**[Watch Projects](apps/site/public/media/projects.mp4)** · 42 seconds · [Transcript](apps/site/public/media/projects.txt)

All walkthroughs and short previews include English narration, captions and transcripts. The screenshots and videos use the desktop app with scripted replies, fictional computers and example usage data. Projects are in development for 0.3.

## Cross Machine

In _Night Routes_, a guide to overnight trains, the researcher works on the computer with the interview notes. The editor works on the laptop with the draft. Both appear in the same window.

Pair each service with the desktop app. Connect the services to each other when you want an agent to start work on another host and get a reply. Work continues when you close the window, as long as the machine stays awake.

[Pair a machine](docs/running.md#more-machines) · [Watch a cross-machine handoff](apps/site/public/media/handoff.mp4)

## Cross Providers

The editor uses Claude Code, the researcher uses Codex, and the fact checker uses Antigravity. Use the same provider everywhere if you prefer. Each program uses the sign-in and configuration on its own machine.

You can also change the provider of a standalone thread. The next program receives conversation messages. The previous program’s reasoning and command history stay out of the handoff.

[What transfers when you switch](https://agent-kit.flooper.me/docs/threads/switch/) · [Watch a provider switch](apps/site/public/media/start.mp4)

## Projects

A project gives its agents a shared brief. Each agent has its own role, summary and queue. Write to the project’s head of staff or go directly to the agent responsible.

The researcher is comparing two timetables. Send a correction into that topic, or queue the cabin notes as a separate assignment. The next topic starts with the project description, the agent’s role, summary and recent activity.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="apps/site/public/media/queue-dark.webp">
  <img alt="The researcher's active timetable comparison and queued cabin assignment, with a summary and role alongside." src="apps/site/public/media/queue.webp" width="100%">
</picture>

[Set up the example project](https://agent-kit.flooper.me/docs/night-routes/) · [Project commands](docs/running.md#projects-and-their-agents)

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

Choose **Home → New project** to set up a project and add your first agent. To try a single conversation, open **New thread**, send `ask Which drink?`, choose an answer and press **Answer**. The scripted agent repeats your choice. Quit the window and press Ctrl+C in the terminal to stop the demo.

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

With the service installed and the project set up, address an agent by its project and name.

```sh
agent-kit agent send "Night Routes/Researcher" "Check the cabin notes."
agent-kit agent feed "Night Routes/Researcher"
agent-kit summary "Night Routes/Researcher"
```

For a one-off conversation, run `agent-kit thread start "Summarize the interview notes" --permission ask --wait` in the folder containing the notes.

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

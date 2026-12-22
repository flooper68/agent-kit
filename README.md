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

All walkthroughs and short previews include English narration, captions and transcripts. The screenshots and videos use the desktop app with scripted replies, fictional computers and example usage data.

## Cross Machine

In _Night Routes_, a guide to overnight trains, the researcher works on the computer with the interview notes. The editor works on the laptop with the draft. Both appear in the same window.

Connect machines over Tailscale or built-in SSH (`~/.ssh/config`), run persistent pause-and-resume **Managed machines** (with Docker volumes, Kubernetes PVCs, or native Cloudflare Container snapshots and folder browsing), or spin up isolated **Scalable machines** on Docker, Kubernetes, or Cloudflare Containers with host-side proxy credentials and automatic session restore. Decide separately whether agents can send work between hosts, open an integrated terminal (`⌘J` / `Ctrl+J`), or forward a remote or container dev server port on demand (`port_forward`) right from the app. Work continues when you close the window, as long as the machine stays awake.

[Connect machines](https://agent-kit.flooper.me/docs/machines/) · [Managed & scalable machines](https://agent-kit.flooper.me/docs/machines/elastic/) · [Watch a cross-machine handoff](apps/site/public/media/handoff.mp4)

## Cross Providers

The editor uses Claude Code, the researcher uses Codex, and the fact checker uses Antigravity. Use the same provider everywhere if you prefer. Each program uses the sign-in and configuration on its own machine.

Use ranked `/command` and mid-message `/skill` triggers, `@file`/`@folder`/`@Agent` mentions, and sandboxed interactive MCP Apps (`ui://`). You can also change the provider of a standalone thread — the next program receives conversation messages while reasoning and command history stay out of the handoff.

[What transfers when you switch](https://agent-kit.flooper.me/docs/threads/switch/) · [Watch a provider switch](apps/site/public/media/start.mp4)

## Projects

A project brings named agents together in a Slack-style workspace with shared **Instructions for agents**, append-only standing **Notes** inside a configurable token budget, `#channels` with full-height **Topic** panels, searchable emoji reactions, 40 searchable icons for projects and agents, unified inline-autosave **Setup** pages, and one **Inbox** across all projects.

Each agent has its own role, working folder, machine, provider and topic queue. Mention `@Agent` in a channel or message an agent directly; fresh topics start with the project brief, the agent’s role and the newest budgeted notes while older history stays searchable on demand. Open any agent run in the side panel for the full thread view — Activity with exact **Session context** and a clickable modal viewer, integrated terminal and full thread actions — or reuse past standalone thread settings from **Quick setup** (10+ recent configurations).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="apps/site/public/media/queue-dark.webp">
  <img alt="The researcher's active timetable comparison and queued cabin assignment alongside its role." src="apps/site/public/media/queue.webp" width="100%">
</picture>

[Set up the example project](https://agent-kit.flooper.me/docs/night-routes/) · [Project commands](https://agent-kit.flooper.me/docs/projects/cli/)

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

A service stores its own threads and starts programs in local folders. You manage your checkouts and file synchronization. The desktop app reaches other machines over Tailscale or built-in SSH. There is no hosted Agent Kit account. Provider requests can leave your network, including older messages if you switch programs.

[Data and permissions](https://agent-kit.flooper.me/docs/privacy/) · [Connect machines](https://agent-kit.flooper.me/docs/machines/) · [Setup walkthrough](apps/site/public/media/setup.mp4)

## CLI and MCP

With the service installed and the project set up, address agents, channels, standing notes and project history from any terminal.

```sh
agent-kit agent send "Night Routes/Researcher" "Check the cabin notes."
agent-kit message post "Night Routes" general "@Researcher verify the Sunday departures."
agent-kit note list "Night Routes"
agent-kit search "Night Routes" "Zurich"
```

For a one-off conversation, run `agent-kit thread start "Summarize the interview notes" --permission ask --wait` in the folder containing the notes.

MCP clients can use `agent-kit mcp` over standard input and output. An external client can request full access. Only connect clients you trust and review their requests. See [commands and MCP configuration](docs/running.md#from-a-terminal-and-from-other-programs).

## Development

| Path                                                            | Contents                                        |
| --------------------------------------------------------------- | ----------------------------------------------- |
| [apps/desktop](apps/desktop)                                    | Electron and React window                       |
| [apps/service](apps/service)                                    | Background service, CLI and MCP tools           |
| [packages/protocol](packages/protocol)                          | Shared types and commands                       |
| [packages/elastic](packages/elastic)                            | Elastic sidecar & Docker/K8s/Cloudflare drivers |
| [packages/ui](packages/ui) and [apps/storybook](apps/storybook) | Components and examples                         |
| [apps/docs](apps/docs) and [apps/site](apps/site)               | Public guides, homepage and media               |

```sh
bun run check
bun run --cwd apps/desktop test:e2e
bun run build:site
```

[Running, testing and packaging](docs/running.md) · [Writing docs](apps/docs/README.md) · [Previewing the site](apps/site/README.md)

## Status

A personal project for one owner (currently at `0.11.2`). The desktop app targets macOS. The service runs on macOS and Linux, including WSL. The source is public under the MIT licence, with no public installer, support commitment or compatibility guarantee.

## Inspiration

Agent Kit is inspired by two open-source projects:

- [T3 Code](https://github.com/pingdotgg/t3code): a service on each machine that owns the agents, thin clients on top, and tools that let one agent start and message another on any provider.
- [DAM](https://github.com/dam-agents/dam) from IBM Research: agents in isolated environments that never hold your credentials, because a proxy adds them on the way out.

Agent Kit is its own codebase and is not affiliated with either. [What it took from each](https://agent-kit.flooper.me/docs/inspiration/).

## Licence

[MIT](LICENSE). The bundled Geist fonts keep their own licence, the [SIL Open Font License 1.1](https://github.com/vercel/geist-font/blob/main/LICENSE.txt).

Built by [Přemysl Ciompa](https://flooper.me/). [More projects](https://flooper.me/projects/).

# Changelog

What each version of Agent Kit brought, for the people who use it. The form
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions stay
`0.x.y` for now; tags start with `v0.2.1`. How a version is closed: [docs/processes/release.md](docs/processes/release.md).

## [Unreleased]

### Added

- **MIT licence:** the source can now be used, changed and shared under the
  [MIT licence](LICENSE). The site and docs link to its author and his other
  projects.
- **Credits:** the README, site and docs name the two projects that inspired
  Agent Kit, [T3 Code](https://github.com/pingdotgg/t3code) and
  [DAM](https://github.com/dam-agents/dam) from IBM Research.

## [0.11.2] - 2026-12-21

### Fixed

- **Compact bottom spacing after sending a message:** removed the
  viewport-sized spacer in thread conversations that pushed newly sent messages
  to the top of the window with a large blank gap below them, keeping a small
  fixed breathing space (`32 px`) above the composer instead.

## [0.11.1] - 2026-12-20

### Fixed

- **Centered single-thread layout on wide screens:** restored the centered
  `752 px` max-width column on the standalone thread view (full tool calls,
  timeline, and composer) while keeping Slack-like channels, project streams,
  agent feeds, and side panels full width.

## [0.11.0] - 2026-12-20

### Added

- **Cloudflare Containers managed machines (persistent pause & resume):** run a
  persistent pause-and-resume managed machine on Cloudflare Containers alongside
  Docker and Kubernetes, using native Cloudflare Container snapshots
  (`snapshotContainer` / `containerSnapshot`, 2-generation rollback safety) so
  pausing captures the full filesystem (`/workspace`, `/var/lib/agent-kit`,
  installed tools, and persistent Claude state) and drops compute to `$0`
  without requiring separate R2 setup.
- **Full managed-machine parity on Cloudflare:** supports the unified folder
  picker (waking paused containers on demand), concurrent multi-thread sharing,
  non-waking thread reads and deletes while paused, fresh Durable Object
  memory-only credential injection (`interceptOutboundHttps`) and container tier
  selection on every wake, and clean snapshot purging when a managed machine is
  deleted.

## [0.10.0] - 2026-12-20

### Added

- **Cloudflare Containers scalable machines:** run on-demand Claude Code
  containers on Cloudflare Containers alongside Docker and Kubernetes using the
  same scalable-machine workflow, container tier selection (`lite` through
  `standard-4`), guest file previews, live PTY terminals, port forwarding, and
  automatic session restore across scale-to-zero containers.
- **Durable Object memory-only credential injection & one-click deploy:**
  Claude and custom HTTPS egress secrets remain on your host (never stored in
  SQLite, Durable Object storage, or the container) and are injected in Durable
  Object memory via `interceptOutboundHttps`, with durable non-secret egress
  audit logs, combined CA bundle trust, **Test connection** probing, and
  one-click Worker & container deployment from **Settings → Machines** or
  `agent-kit elastic cloudflare deploy`.

## [0.9.0] - 2026-12-19

### Added

- **Managed machines (persistent pause-and-resume Docker & Kubernetes):** run a
  persistent container or Kubernetes `StatefulSet` backed by named Docker
  volumes or a Kubernetes `PersistentVolumeClaim` (with optional `StorageClass`)
  that preserves `/workspace` and Claude session state across pauses, shares
  multiple concurrent threads on one instance, and deletes its disk cleanly when
  removed.
- **Automatic pause and wake with Keep awake:** managed machines pause
  automatically when idle (only when no turns, background tasks, terminals, or
  port forwards are active), stay asleep when reading threads, listing
  terminals, or deleting threads, and wake automatically on follow-up messages,
  scheduled turns, project agent `@mention`s, new terminals, or folder browsing.
  Pause, wake, or toggle **Keep awake** directly from **Settings → Machines**.
- **Unified folder picker for managed machines:** browse and create folders
  inside a managed machine’s persistent `/workspace` directly from **New
  thread** and **Agent → Setup**, using the same folder dialog as physical
  machines while waking paused machines on demand.
- **Flexible Claude credentials & outbound proxy rules:** authenticate managed
  machines with host-injected proxy credentials (**Setup token** or **API
  key**), or sign in once with **Persistent login** stored on the machine’s
  disk, while keeping full outbound egress rules, audit logging, integrated
  terminals, and port forwarding.
- **Updated Managed & scalable machines documentation:** expanded the public
  docs guide, README, and homepage to cover both persistent managed machines
  and ephemeral scalable pools.

## [0.8.1] - 2026-12-19

### Fixed

- **Kubernetes container terminals and port forwarding:** fixed integrated
  terminals and port forwarding inside Kubernetes scalable containers, where
  Kubernetes pod proxying previously stripped WebSocket query parameters
  (rebuild Kubernetes worker images to pick up the fix; existing `0.8.0`
  Docker worker images continue to work via automatic fallback).
- **Stale port forwards after container destruction:** destroying a scalable
  container now immediately closes any port forwards attached to its thread
  and removes them from the composer bar.

## [0.8.0] - 2026-12-19

### Added

- **Scalable machines (Docker & Kubernetes container pools):** configure
  ephemeral container pools on any host under **Settings → Machines** with a
  3-tab detail view (**Overview**, **Environment & Egress**, **Activity &
  Audit**), live container monitoring, and one-click worker image builds on a
  pluggable driver architecture ready for future cloud backends.
- **Host-side proxy credentials & outbound allowlist:** keep provider API keys
  and Git tokens strictly on the host inside a dedicated secrets store; an
  isolated outbound proxy (`agent-kit egress-proxy`) injects credentials
  transparently on allowed hosts, guards against SSRF/host spoofing, and logs
  every outbound request for auditing.
- **Full UX parity & automatic Claude session restore:** select scalable
  machines in **New thread** and **Agent → Setup** (including when the host's
  own provider is disabled), track live container boot phases in the thread
  header, and automatically restore Claude Code sessions across container
  restarts with the same Agent Kit MCP tools, `agent-kit` CLI relay, integrated
  container terminals, and sandbox-to-host permission and file isolation.
- **Container port forwarding:** forward dev server ports running inside
  scalable containers to `127.0.0.1` on the desktop app through the host
  service (via `port_forward` or **Forward port…**).
- **Scalable machines guide & refreshed homepage:** published the new
  **Scalable machines** documentation guide and refreshed the website and
  README for `0.8.0`.

## [0.7.1] - 2026-12-19

### Added

- **Dedicated Project `Notes` tab & Markdown rendering for Notes, Project
  instructions, and Agent roles:** promoted standing project notes to a
  top-level `Notes` tab (`Activity | Notes | Setup`) with Markdown-rendered
  note items and a resizable Markdown note composer (`Write` / `Preview`);
  upgraded Project `Instructions for agents` and Agent `Role` to click-to-edit
  Markdown fields so formatted headings, lists, and code read cleanly while
  keeping instant inline autosave.
- **Inbox context menu with `Mark all as read`:** right-clicking `Inbox` in
  the sidebar (or the Inbox page header) opens a context menu with
  `Mark all as read` to clear all unread threads and channel topics at once.
- **Slack-style floating unread jump pill:** added a centered blue unread
  indicator (`↑/↓ N unread … ×`) across Inbox, Channels, Agent Messages, Agent
  Work, and Threads whenever unread items are scrolled above or below the
  viewport (including collapsed day groups); clicking scrolls directly to the
  nearest off-screen unread and clicking `×` dismisses it until new unreads
  arrive.

### Changed

- **Full-width channel-style Agent Work & Project Activity lists:** restyled
  both Agent `Work` and Project `Activity` rows to match channel messages
  edge-to-edge (full width without rounded inset cards or row dividers,
  top-aligned `32px` avatars, bold author header with channel/DM context and
  right-aligned status, normal-weight `13.5px` body text, and full-width
  collapsible day dividers).
- **Project row click expands without collapsing:** clicking a project row in
  the sidebar now opens Project home and expands the project if folded (never
  collapsing it); collapsing is handled exclusively by the inline chevron
  button.
- **Removed duplicate "is working in the topic" composer banner:** dropped the
  redundant working status line above the Agent `Messages` composer (active work
  already shows in the header, sidebar, and transient `👀` reaction).

## [0.7.0] - 2026-12-19

### Changed

- **Sidebar alignment, split project click/collapse, hover-only `+` & hover-card fix:**
  aligned `Projects` / `Threads` / `Settled` headers with project icons and
  centered `#` channel marks with agent avatar icons so channel and agent names
  share one vertical column; clicking a project opens Project home and toggles
  collapse while clicking only the chevron collapses without selecting; made
  `+` buttons hover-only on `Projects`, project rows, and `Threads`; and
  suppressed hover detail cards while any context or dropdown menu is open.
- **Inline hover actions, menu parity, live `@mention` highlight, transient `👀` & read/unread controls:**
  replaced the `you` pill in reply bars with the owner's avatar icon; removed
  the `⋮` overflow dropdown from message hover bars and aligned inline hover
  actions 1:1 with right-click menus across Channels, Agent DMs, Inbox, and
  Threads; switched automatic agent working reactions to a transient `👀`
  removed on completion; highlighted matched `@Agent` mentions live inside the
  composer; surfaced `Seen by` receipts across follow-up messages in Inbox and
  agent threads; fixed channel/Inbox auto-read syncing linked threads; and
  added manual `Mark read` / `Mark unread` controls to every message without
  auto-read reverting them.
- **Unified centered Setup pages with inline autosave & cleaner Agent tabs:**
  renamed Agent `About` to `Setup` and unified Agent Setup and Project Setup
  into a single centered (`640px`) layout with direct inline autosaving inputs,
  resizable `Role` and `Instructions for agents` textareas, direct
  pause/resume, archive/restore, and remove action cards, and inline
  autosaving `Notes token budget`; removed the separate Project `Instructions`
  sub-screen, redundant `Agents` and `Channels` lists from Project Setup, and
  `Earlier roles` history chrome; filtered Agent `Messages` to direct messages
  only and added `All | Direct | Channels` filter pills to Agent `Work`.
- **Expanded searchable icons for projects & agents and 10+ Quick setups:**
  expanded the curated icon set to 40 icons with instant keyword filtering in
  both Project and Agent appearance pickers (Setup pages and Add/Edit dialogs),
  added optional agent avatar icons (`Member.icon`, `--icon` CLI flag, and
  `agent_add` / `agent_update` MCP support, with an Initial letter option to
  switch back), and raised New thread **Quick setup** from 4 recent
  configurations to 10 by default with a **Load more** button for older ones.
- **Full main thread view in run side panels, Session context breakdown & clickable viewer:**
  upgraded every agent run side panel (Agent `Work`, Agent `Messages` DM panel,
  and Channel `Inspect agent run`) to the full main thread view with the Activity
  drawer, Terminal button/drawer, inline rename, and full `⋯` thread actions
  menu alongside `< Back to topic`, expand, and close; captured and returned
  actual injected session context (`project`, `channel`, `role`, budgeted
  `notes` + omitted count, and delivered `messages`) on
  `GET /threads/:id/context`; surfaced a **Session context** section in the
  Activity panel; and made **Instructions** and every Session context item
  clickable to inspect full text in a formatted/raw modal viewer.

## [0.6.1] - 2026-12-19

### Changed

- **Calm Slack-style sidebar, hover detail cards & right-click menus:**
  removed `•••` hover buttons, machine icons, timestamps, and always-on dots
  from sidebar project, channel, and agent rows; unread channels and agents use
  high-contrast bold typography, agents show a single merged status slot only
  when working or paused, collapse chevrons sit inline beside titles (clicking
  a project row toggles collapse/expand), hovering reveals rich detail cards
  with machine/folder/model/runs, right-click menus work across the sidebar,
  messages, Inbox, Home, and Project Setup, hover `+` quick-add sits on project
  rows, empty `Threads` stays hidden when active projects exist, and Inbox
  counts stay unified across views.
- **Full-width Slack streams, zero-gap hover rows & full-height panels:**
  removed horizontal centering across Channels, Agent DMs, and Threads so every
  stream and composer fills the full pane width; messages run edge-to-edge with
  zero vertical gap on hover; short Channel and Agent DM streams bottom-anchor
  above the composer with compact welcome headers; Topic and Work side panels
  run full height to the top bar without stacked headers or extra reply-count
  dividers; and the `New` unread divider spans edge-to-edge with its label on
  the left.
- **Slack-native message chrome, unified composers & full emoji picker:**
  switched message hover toolbars to monochrome line icons, simplified reaction
  pills to emoji + count with reactor hover cards, upgraded the reaction picker
  to a lazy-loaded searchable Unicode emoji picker with category tabs and
  frequently used history, moved seen-by receipts to bottom-right so they never
  collide with hover actions, styled reply bars with bordered hover cards and a
  reveal chevron, added full-width collapsible day dividers, dropped redundant
  channel working banners and inline lead/machine/agent badges, and unified the
  full composer (`+` attach, `@` mention, searchable emoji picker) across
  Channels, Topics, Agent DMs, Inbox, and Threads.
- **Unified Slack-style Inbox, interactive channel popover & polish:**
  merged Inbox into a single combined feed without extra tabs, `@ Mentions you`
  pills, or header unread dots, with channel/agent titles outside full-width
  card boxes; turned the channel header member chip into an interactive popover
  with `Edit channel members` and added tooltips for truncated descriptions;
  added rich hover detail cards for Project Activity and Agent Work rows;
  tucked the Agent About colour picker into a clickable avatar popover;
  stripped raw Markdown from Project Setup's instructions preview; fixed thread
  start-box wrapping and dark-mode controls; and suppressed spurious `↓ Latest` buttons when a thread does not overflow.

## [0.6.0] - 2026-12-18

### Added

- **Append-only project notes & topic-scoped context:** agents append short
  standing notes via `note_add` (`note_remove` for head of staff/owner) with a
  configurable project token budget (`notesBudget`, default 1,500 tokens)
  instead of per-agent summaries; threads start with compact project
  instructions, agent role, budgeted newest notes, and topic-scoped channel
  context.
- **Unified project & channel tools and CLI:** `project_search`, `topic_read`,
  `topic_list`, `message_post` (with workspace-confined file attachments),
  `message_react`, `activity_list`, `instructions_read`/`instructions_write`,
  and `channel_create`/`channel_update`/`channel_remove` (head of staff /
  owner), plus matching `agent-kit` CLI subcommands.
- **Redesigned channel & topic screens:** Slack-like channel stream with
  `#channel` composer, file uploads & inline attachment previews, seen receipts,
  emoji reactions, and a resizable **Topic** side panel (`Reply in topic` +
  `Show details` to inspect the underlying agent session).
- **Redesigned Agent page:** three focused tabs — **Messages** (direct-message
  stream with shared channel quotes and inline topic replies), **Work**
  (day-grouped topic list opening sessions beside it), and **About** (inline
  role editor with version history, machine/folder/model/permission pickers, and
  channel membership).
- **Redesigned Inbox & Home:** **Inbox** groups active topics across **Topics /
  Mentions / All** with inline replies and automatic read on open; **Home**
  displays project summary cards with live mention, active-work, and unread
  counters, agent chips, and channel shortcuts.
- **Redesigned Project page:** **Activity** (unified log with All / Messages /
  Work / Notes / Changes filters, search, and inline **Notes** view showing the
  token-budget cutoff line), **Setup** (identity, folder, instructions preview,
  agents, channels), and **Instructions for agents** subview with token count
  and start-context breakdown.
- **Project colours, icons, machine badges & clean sidebar:** curated project
  colours and icons editable inline in Project Setup, agent avatar colours
  editable in Agent About and Add/Edit Agent, compact coloured machine-kind
  icons (`desktop` / `laptop` / `server`) with hover cards showing machine,
  platform kind, status, and folder, and a cleaner sidebar without `Channels` /
  `Agents` group labels.
- **Interactive MCP Apps & per-MCP hide toggle:** render MCP tools that declare
  a `ui://` resource (SEP-1865 `_meta.ui.resourceUri` or embedded UI resource)
  in a sandboxed `<iframe>` (`sandbox="allow-scripts allow-forms"`) with theme
  variable syncing, auto-resize, and a server-scoped `postMessage` JSON-RPC
  bridge (`callTool`, `readResource`, `getToolInfo` restricted to the producing
  MCP server, enforcing `callable` and `readOnly`, and never waking stopped
  sessions). Hide interactive apps per MCP server from the widget header or
  **Settings → Providers** to fall back to normal tool output.
- **On-demand agent port forwarding:** agents can expose local dev servers on
  demand with `port_forward` / `port_unforward` (or manually via **Forward
  port…** in the thread menu). Remote machine ports are tunneled over the
  authenticated Agent Kit WebSocket (working over both Tailscale and SSH) with
  one-click **Open**, **Copy**, and **Stop** pills above the composer, and
  clean up automatically when a thread is settled or deleted.
- **SSH machine connections:** connect to remote Agent Kit machines over a
  supervised local SSH tunnel (`~/.ssh/config` host discovery or
  `user@host[:port]`) as an alternative to Tailscale, with automatic reconnect
  and clean shutdown.
- **Slash commands, mid-message skills & workspace `@` mentions:** the composer
  now supports ranked prefix/boundary/fuzzy search for prompt-start `/command`
  and mid-message `/skill` triggers (with Codex skills surfaced alongside
  Claude and Antigravity), caret-aware Escape dismissal, and `@file` / `@folder`
  workspace path autocomplete alongside `@thread` and channel `@agent` mentions.
- **Drag to reorder & archive projects:** drag projects (or use **Move up** /
  **Move down** in the project menu) to keep them in your preferred order across
  restarts, and archive finished projects into a folded **Archived** section in
  the sidebar with one-click restore.

### Changed

- Every completed agent message now shows Copy and timestamp controls (with full
  date tooltip) on hover or keyboard focus rather than permanently below the
  turn, and channel messages include Copy in their hover toolbar.

### Fixed

- Fixed an idempotency issue in the `channel_messages` SQLite migration on
  existing databases.
- Fixed a race condition where stopping a remote connection could leave an
  in-flight port-forward listener open.
- Fixed sidebar "Edit instructions" routing and agent question subtitles on
  Agent Work rows.

## [0.5.0] - 2026-12-18

### Added

- **Slack-like project channels, threads & reactions:** `#channel` rooms now
  run as real linear multi-agent discussions with a dedicated right-hand
  **Thread** panel (`Reply in thread` + inline reply counts), quick & picker
  emoji reactions (`👍`, `👀`, `✅`, `🔥`, and more), multi-agent `@mention`
  auto-joining (capped by `maxTurnsAlone`), `channel_post` / `channel_react`
  agent tools, and conflict-free LWW cross-machine sync across all online
  machines.
- **Images the agent viewed:** consecutive image reads by Claude, Codex, or
  Antigravity now appear as a collapsible **Viewed N images** thumbnail strip
  right in the timeline (expanded by default) with full-window lightbox preview
  and `←`/`→` stepping; the service snapshots viewed images so overwritten or
  deleted scratch screenshots stay intact in history and clean up with the
  thread.
- **What's new** full changelog inside **Settings → What's new** (and the
  command palette and app menu), rendering the full release history with release
  badges and an unseen-update indicator after upgrades.
- Visible app version (`vX.Y.Z`) inside Settings.

### Changed

- Default shortcut for **Toggle Terminal** changed to `⌘J` (`Ctrl+J` on
  Linux/Windows), and **Next thread that needs you** moved to `⌘⇧J`
  (`Ctrl+Shift+J`).

### Fixed

- Clicking anywhere on the dark overlay around an image in the full-window
  preview viewer now closes it reliably (previously only the outer padding
  margin closed it).

## [0.4.0] - 2026-12-18

### Added

- Integrated terminal drawer in threads, agent pages, and project channels
  (``Ctrl+` `` or the header terminal button): runs real interactive shells on the
  thread's or agent's machine (local or remote) with multiple tabs, side-by-side
  split view, clear, restart, and a resizable height.
- Project channels: Slack-like topical channels (`#channel`) inside a project
  spanning participating agents across machines, with a unified chronological
  timeline, `@Agent` routing (including multi-agent mentions), a resizable
  right-hand thread panel, automatic channel propagation on `agent_send`, and a
  clear split between shared channels and 1:1 agent sessions.

### Changed

- Project Home now centers inside a readable max-width layout on wide and 4K
  screens, lists project channels alongside agents, lets you click any agent row
  to open its 1:1 page directly, and shows `#channel` tags in All threads,
  Lately, thread breadcrumbs, and agent topic cards (with an All / 1:1 /
  Channels filter on agent pages).

### Fixed

- Changing a project agent's permission now updates its existing open topics and
  automatically releases held same-project messages whose sender is no longer
  below the receiver, including across machines.

## [0.3.1] - 2026-12-17

### Added

- Claude threads have Claude Code's Artifact tools, so they can publish pages
  to your claude.ai account (private to you at first). To leave them out, set
  `CLAUDE_CODE_ARTIFACT` to `0` under Environment variables on Claude's page in
  Settings, Providers.
- Pinned threads stand in a section of their own, "Pinned", above the projects.
  Drag a thread into it to pin it at that place, or out of it to unpin it.
- What you have not read stands out: a bold name and a blue dot on the thread,
  on its agent, and on a folded project. An unread thread opens at a blue "New"
  line above what came since you last read it, and a topic card on an agent's
  page is read once it has been on screen for a moment. "Mark as read" is in
  the menu of a thread, an agent and a project.
- On an agent's page a topic opens in a panel beside the feed, in place of the
  details: a click on its head shows the whole topic there, with a box that
  answers only that topic. Esc, × or a second click closes it, "Open as page"
  or Ctrl-click (⌘-click) opens its own page, and its left edge drags it wider.
  In a narrow window it covers the feed. A message from the box under the feed
  opens the topic it went into there, also a topic it starts.

### Changed

- Threads and the agents of a project stay where you put them. A new thread
  goes on top, and work no longer moves a row. Drag a row to another place, or
  use "Move up" and "Move down" in its menu. The head of staff stays first, and
  the order of agents is the same on every machine.
- While a turn runs, Enter and the send button steer your message into it, and
  Ctrl+Enter (⌘↩ on a Mac) queues it as the next turn. The send menu lists
  "Steer" first and offers "Queue as next turn". A command such as `/compact`
  still waits for the next turn.
- On an agent's page the message box goes on in its newest topic, and sending
  opens that topic in the panel beside the feed. Alt+Enter (⌥↩ on a Mac) starts a new topic. Older topics
  fold to one line; the newest shows its last three messages, with a line that
  unfolds the rest.
- The panel beside an agent's topics shows its role first and its summary
  last. A long summary stops after about twelve lines; "Show all" opens it
  whole in a dialog, where it is edited.

### Fixed

- The second press of a double click on Approve or Decline no longer leaves the
  focus on the next request's button, where a later Enter would answer it.
- A first message to an agent, sent again after its answer was lost, reaches
  the agent once instead of a second time into the topic it started, also when
  that topic is picked in "Where it goes", and it stays where it went when
  another topic of the agent starts before it is sent again.
- A message whose answer was lost, sent again with the same text more than 15
  minutes later, arrives as a new message instead of being dropped without a
  word.

## [0.3.0] - 2026-12-16

### Added

- English narration for every public walkthrough and preview, with optional
  browser reading for the homepage and guides.
- A website and searchable guides for managing an agent fleet across machines, providers and projects, with desktop walkthroughs and Markdown copies of each guide.
- Topics: an agent works on one topic at a time, and the next message waits in
  its queue until the topic ends or waits.
- A message to an agent whose program is signed out waits until it is signed in
  again.
- The activity panel says what a thread runs with and what it used: setup,
  helpers, sources, tools and instruction files. Each part folds.
- Copy a thread's session id from its menu.
- A card above the composer shows the threads that a thread started, and its
  helpers, while they work or need you and the activity panel is closed. Each
  thread can be opened or stopped from it.
- Threads in the activity panel show a project agent's name, and fold those
  that ended under Finished.
- The context of a thread opens as a card from the composer's ring and from
  the activity panel: how full it is and, for Claude, what it holds, with MCP
  servers, memory files, skills and agents.
- Choose per Claude thread where it compacts by itself, from the next start of
  its session.
- Agents and the `agent-kit` command read and set a thread's context with
  `thread_context` and `agent-kit thread context`.
- An update of Agent Kit waits while a thread works on any machine, then
  updates all together, so no turn is cut off. `bun run update` updates the
  services from a checkout on any system.
- An agent with full access can ask for the update with `service_update` or
  `agent-kit update --all`. It runs after the agent's turn, and the agent gets a
  message with how it went after the restart.
- An agent of a project can ask or tell you something with `ask_owner` and goes
  on with its next message meanwhile; the answer comes into the thread that
  asked. The question shows in the agent's feed.
- Agents of a project give each other work with `agent_send`: the message
  opens a topic at the other agent, or goes into one the writer opened, and
  the last reply comes back. The head of staff is told that it can hand out
  work, and the feed shows who wrote to whom.
- Pause an agent or a whole project from its menu, with `agent-kit agent
pause` / `project pause`, or with `paused` in `agent_update` and
  `project_update`. It finishes its turn and starts nothing; messages wait
  until it is resumed.
- The page of a project shows Lately: who wrote to whom in its topics, and
  what its agents changed, from all machines. Also `agent-kit project lately`
  and the tool `project_lately`.
- All threads, a second tab of the page of a project: every thread of the
  project with its agent, topic or helper, who started it and its state.
  Threads that a topic starts belong to its project. `thread_list` and
  `agent-kit thread list` take `project`.
- `thread_search` and `agent-kit thread search` find threads by words, as the
  search of the app does; `project_history` and `agent-kit project history`
  give the versions of a project's description and roles; `thread_read` says
  what a thread asks a person.
- `thread_unsend` and `agent-kit thread unsend` take back your last message
  while it still waits in a thread's queue.
- `thread_schedule`, `thread_unschedule` and `agent-kit thread schedule` set
  scheduled messages from a terminal, a program or the thread itself. The app
  says who set them, and their turns count as turns without you.
- Search the topics of an agent from a field above its feed, grouped by topic;
  a line opens its topic. The agent searches its own earlier topics with
  `history_search`, and `agent-kit agent search` does it from a terminal.
- `agent_send` reaches agents of the project on other linked machines. It
  says when the machines are not linked, the other one is away, or its Agent
  Kit is older. A message from an agent with less access waits in the queue on
  the receiving agent's page, with Send now and Remove.
- The Inbox lists what waits for you from all projects and threads, the
  longest wait first: questions of agents with their answers as buttons,
  requests, and failed threads. A failed topic of an agent can start again from
  there. Home says how many wait and shows the first five, and ⌘J goes through
  them in the same order. A question of an agent is also a card in its thread.

### Fixed

- The page of an agent no longer scrolls the whole window away when it has a long history: only its feed scrolls.
- Escape in the model picker of "Add an agent" and "Edit the agent" closes only the picker, and the window still takes clicks; in these dialogs the picker closes once the effort is chosen.
- A message that waits because its agent may do less names that agent, not the first words of its topic.
- All threads of a project: the column "Helps" names the thread that a helper works for, and is empty for topics.
- A topic no longer says that the other agents of its project were working in the same folder: they share it on purpose.
- Hovering a project in the sidebar hides its time behind the button, not all but one letter.
- A new project without agents says so under Lately, instead of saying its machines are offline.
- A command that an agent runs can no longer pass for you by leaving out or
  changing its thread's variable: Agent Kit asks the system which process
  calls. Such a command acts as its thread, and gets neither the app's token
  nor pairing.
- A diagram in a reply is drawn also when it arrived in pieces; before, it
  could stay as code.

### Security

- Updates of the libraries that draw replies (DOMPurify, Mermaid, KaTeX) and
  of the development tools.

## [0.2.1] - 2026-12-15

### Added

- Projects and their agents are kept in the service. A thread of an agent
  starts with its project, role and summary.
- Title models of every machine can be chosen.

### Fixed

- A Claude helper stays one entry while it waits for its own command.
- An older service is named, and asked to update, instead of letting a message
  through.
- A restart names what it ended in the background, also without a turn.
- A mentioned thread keeps the `@` in its title.

## 0.2.0 - 2026-12-15

### Added

- Change the agent in the middle of a thread, restart its session, and Fast
  mode.
- Attach files and folders; turn very long pastes into a file; preview images
  and videos; open files mentioned in the chat.
- Command palette, full keyboard control and custom shortcuts.
- Find in a thread; very long chats stay fast; less activity shown, with large
  tool results folded.
- Live command output, math formulas and visual replies.
- Edit, remove or send queued messages now.
- Agents organize threads and change settings of the app; a child never has
  more access than its parent.
- Rename a machine; see and remove connected devices; logs and diagnostics.
- A separate model for thread titles.
- The service, the app and the `agent-kit` command carry one version.

## 0.1.0 - 2026-12-14

### Added

- A desktop app and a service on each machine for Claude Code threads.
- Agents work together: tools for agents, child threads, and word to the parent
  when a child ends.
- Codex and Antigravity beside Claude Code, starting and messaging each other.
- Scheduled messages, usage limits and going on after a limit, control from
  outside the app, and search.

[Unreleased]: https://github.com/flooper68/agent-kit/compare/v0.11.2...HEAD
[0.11.2]: https://github.com/flooper68/agent-kit/compare/v0.11.1...v0.11.2
[0.11.1]: https://github.com/flooper68/agent-kit/compare/v0.11.0...v0.11.1
[0.11.0]: https://github.com/flooper68/agent-kit/compare/v0.10.0...v0.11.0
[0.10.0]: https://github.com/flooper68/agent-kit/compare/v0.9.0...v0.10.0
[0.9.0]: https://github.com/flooper68/agent-kit/compare/v0.8.1...v0.9.0
[0.8.1]: https://github.com/flooper68/agent-kit/compare/v0.8.0...v0.8.1
[0.8.0]: https://github.com/flooper68/agent-kit/compare/v0.7.1...v0.8.0
[0.7.1]: https://github.com/flooper68/agent-kit/compare/v0.7.0...v0.7.1
[0.7.0]: https://github.com/flooper68/agent-kit/compare/v0.6.1...v0.7.0
[0.6.1]: https://github.com/flooper68/agent-kit/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/flooper68/agent-kit/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/flooper68/agent-kit/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/flooper68/agent-kit/compare/v0.3.1...v0.4.0
[0.3.1]: https://github.com/flooper68/agent-kit/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/flooper68/agent-kit/compare/v0.2.1...v0.3.0
[0.2.1]: https://github.com/flooper68/agent-kit/releases/tag/v0.2.1

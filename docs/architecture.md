# Architecture

How Agent Kit is put together, as built. When this page and the code disagree, the code is right and this page gets fixed. Why things are this way, what is installed and what was never tested is in Brain, project `agent-kit`: the pages Decisions, Current state and Known problems.

## Parts

| Part                 | Runs                                                      | Job                                                                                                                               |
| -------------------- | --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| **Service**          | One per machine, in the background, started at login      | Runs agents, stores threads, serves the app and the agent tools, talks to the services on other machines                          |
| **Desktop app**      | On whichever computer you sit at                          | Connects to every service, shows threads, sends your input, raises notifications                                                  |
| **Agent adapters**   | Inside the service                                        | One per agent. Translate between the agent's own interface and Agent Kit's events. See Agent interfaces (Brain: agent interfaces) |
| **Agent tools**      | Inside the service                                        | A local MCP endpoint that gives each agent the five actions                                                                       |
| **Usage reader**     | A process of its own, started by the service now and then | Reads the histories of the three programs and keeps totals. See Usage (Brain: usage)                                              |
| **Protocol package** | Shared code                                               | Types for threads, items, events and requests, used by service and app                                                            |

The service never needs the app. The app is useless without a service.

## Repository layout

A Bun workspace (`apps/*`, `packages/*`).

```
apps/
  service/      background service and the `agent-kit` command
  desktop/      Electron app: main process, preload, React renderer
  site/         homepage, media and assembled static site
  docs/         public MDX guides, search and Markdown pages at /docs/
  storybook/    to view the chat components by themselves
packages/
  ui/           chat components (React 18, Tailwind 3), used in part
  protocol/     shared types
docs/           contributor documentation and processes
```

Files of the service (`apps/service/src`):

| File                                                                       | Holds                                                                                                                                                             |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cli.ts`                                                                   | The `agent-kit` command                                                                                                                                           |
| `run.ts`, `service.ts`                                                     | Start-up, and putting the parts together                                                                                                                          |
| `db.ts`                                                                    | Schema, migrations, queries                                                                                                                                       |
| `threads.ts`                                                               | The thread manager: turns, queue, status, the one event                                                                                                           |
| `schedule.ts`                                                              | When a scheduled message is due                                                                                                                                   |
| `providers.ts`, `args.ts`                                                  | The owner's settings for the agents, and the check of launch arguments                                                                                            |
| `signins.ts`, `programs.ts`                                                | Signing in to a provider from the app, installing and updating its program. See Programs and accounts of the providers (Brain: provider programs)                 |
| `adapters/types.ts`                                                        | The adapter interface and the event types                                                                                                                         |
| `adapters/claude.ts`, `claude-map.ts`, `codex/`, `antigravity/`, `fake.ts` | One adapter each, with its mapping. `fake` plays scripted sessions for tests.                                                                                     |
| `adapters/guard.ts`                                                        | Starts a program so that it ends with the service, also after a crash                                                                                             |
| `adapters/rpc.ts`                                                          | The JSON-lines client that Codex and Antigravity share                                                                                                            |
| `adapters/record.ts`                                                       | Writes an agent's raw messages to a file                                                                                                                          |
| `usage/`                                                                   | Reads the histories of the three programs, keeps totals and prices. Its files are listed in Usage (Brain: usage).                                                 |
| `resources/`                                                               | Measures what the machine and the threads use, and says when memory or disk is short. Its files are listed in Overview of the machines (Brain: machine overview). |
| `api.ts`                                                                   | HTTP routes and the WebSocket                                                                                                                                     |
| `terminals.ts`                                                             | Interactive POSIX PTY terminals per machine, streamed over WebSocket                                                                                              |
| `tools.ts`, `prompts.ts`                                                   | The MCP endpoint for agents, and the texts agents read                                                                                                            |
| `outside.ts`                                                               | `agent-kit mcp` and `agent-kit thread`, for programs that are no thread                                                                                           |
| `folders.ts`                                                               | Lists and makes folders for the folder picker of the app                                                                                                          |
| `auth.ts`                                                                  | Device tokens, thread tokens, pairing codes                                                                                                                       |
| `peers.ts`, `tailscale.ts`                                                 | Calls to and from other machines, the published address                                                                                                           |
| `system.ts`                                                                | Keep-awake, finding programs, recent folders, the list of private files                                                                                           |
| `daemon.ts`, `install.ts`, `remote.ts`                                     | Start at login (`launchd`, `systemd`, WSL), installing here, installing over SSH                                                                                  |
| `control.ts`                                                               | How the command talks to the running service                                                                                                                      |
| `common.ts`                                                                | Small shared helpers, among them the error whose text a person may see                                                                                            |

## The service

### Runtime

TypeScript on Node 24, bundled into one JavaScript file. Storage is SQLite through `node:sqlite`. Bun installs packages and runs scripts, Node runs the service. Plain `async` functions, no framework. HTTP comes from Node's `http` module, the WebSocket from `ws`.

Settings for development and tests are environment variables: `AGENT_KIT_HOME`, `AGENT_KIT_PORT`, `AGENT_KIT_MACHINE`, `AGENT_KIT_ADDRESS`, `AGENT_KIT_FAKE`, `AGENT_KIT_RECORD`, and `AGENT_KIT_APP_DATA` for the app. Keep `AGENT_KIT_HOME` short: the path of the socket in it may not be longer than about 104 characters.

### Thread manager

The centre of the service. For each thread it keeps the stored record and its items, at most one open agent session, the waiting messages and the open requests.

Rules:

1. A message for an idle thread starts a turn. A message for a working thread is queued, unless a person sent it as a steer. A steer that comes too late is queued.
2. When a turn ends normally, the next queued message starts the next turn. After a stop or a failure the queue waits for the next message.
3. When a turn ends and nothing is queued, the thread becomes idle or failed, and **the one event** fires: whoever asked gets a message, see Concepts (Brain: concepts). If that is a person, the app notifies.
4. An agent session with no activity for 15 minutes is closed to free memory. The next message reopens it with the stored session id.
5. On start-up, every thread that was working is marked failed with the reason "The service restarted during this turn." What follows is in [After a restart](#after-a-restart).
6. Any message brings a settled thread back, also a report and a scheduled one. In the data the field is called `archived`, as before. A second field says that the thread was settled by this version. Without it the thread was archived by an older one, and its schedules do not fire until a message comes.
7. A stop that the agent does not react to closes its session after ten seconds.
8. A change of model, effort or instructions takes effect with the next turn, by reopening the session when needed. Claude takes a new model and effort also while something runs in the background. **A lower permission counts at once.** An agent that cannot take it now makes the service refuse the change, and the answer says what has to end first. An idle session with nothing in the background is closed for it.
9. The service counts turns in a tree since a person last wrote there. At 200 the tree is paused and marked as needing you. The number is the setting `maxTurnsAlone`, and 0 turns it off. Each machine counts its own threads. The count is stored, so a restart does not start it again.
10. A thread whose provider is off can only be read. A turn that already runs may finish. New messages are refused, but reports and scheduled messages wait until the provider is on again.
11. A message or a new thread that comes again with the same id is done only once. The app and `thread_start` between machines send one. Calls to other machines whose answer never came are remembered in memory only.
12. A thread that works or waits for an answer is not settled.

### After a restart

No turn is run again. An interrupted thread is either told once to go on, or its parent is told.

- **Nobody would be woken by it:** the thread gets one message from the service. It says that the restart interrupted it, that it must first check what is already done and do nothing twice, and that it then goes on. This is for a thread without a parent, and for one in the middle of a tree whose own children were interrupted.
- **Somebody hears about it:** the failure is reported to the parent, as any other. Several interrupted children of one idle parent are put into one message.
- **Once for each turn.** When the continued turn is interrupted too, the thread stays failed and waits for a person. A report of a child can still wake it.
- A turn that somebody had already stopped ends as stopped. It does not go on.
- Work in the background that the restart cut off is reported too.
- In the app the card has one sentence for the person. It also says how many other threads that work for this one were interrupted. The text that the agent got is folded under "What the agent was told".

This is safe only because the agents end with the service, also after a crash. Claude did not at first: it went on alone and would have worked beside the continued thread. `adapters/guard.ts` ends it now.

### Work in the background

A thread can end its turn while a command or a helper of it still runs. The field `background` of the thread says so, and `tasks` names what runs beside the conversation, also during a turn: kind, title, start, and the tool call that began it. Only Claude reports this. A turn of Antigravity stays open until such work is done. Codex says nothing about it by itself. See Agent interfaces (Brain: agent interfaces).

- The parent is told that the thread ended its turn but still runs something, and that another message follows. When the work ends, Claude usually starts a turn by itself, and its end is reported. When no turn follows within ten seconds, the parent is told then.
- When that turn failed or was stopped, the parent and the app say both.
- A helper and its steps stay open until the helper has ended, also over later turns. A helper that asks for an approval after its turn can be answered.
- After Stop, a line in the thread says what still runs and can end it. The activity panel and Overview can end it too. The call is `stop` with `background`.
- When only background work runs, the app asks before it settles the thread. When a person settles or deletes the thread, the parent is told that the work was stopped.
- `thread_list`, `thread_read`, the sidebar, the activity panel and Overview show it.
- It counts as running for an update. It does not keep the computer awake.

### Adapter interface

Every adapter offers the same small surface: `probe()` says whether the agent is installed and signed in and which models and permission levels it has, without running a turn. `open()` gives a session with `send`, `interrupt`, `answer`, `update` and `close`, and `pid`, the number of the agent's process when it is known. Both get the owner's settings for starting the program. The exact types are in `adapters/types.ts`.

Adapters emit one stream of events, the same for all three agents:

| Event                        | Carries                                                                               |
| ---------------------------- | ------------------------------------------------------------------------------------- |
| Session                      | The agent's own session id, to store for resume                                       |
| Turn started, turn ended     | Outcome: completed, interrupted or failed, with the error text                        |
| Text and reasoning           | Streaming text for an item                                                            |
| Tool started, updated, ended | Name, input, output, error flag, and the parent tool call when a helper agent made it |
| Request, request resolved    | An approval or a question, and its answer                                             |
| Usage                        | Context used and context size                                                         |
| Background                   | What runs in the background now                                                       |
| Limit                        | The subscription limit was hit, with the reset time when known                        |
| Commands                     | The agent's slash commands and skills                                                 |
| Notice                       | Anything else worth showing: compaction, retries                                      |

The mapping from each agent's raw messages to these events is a pure function, tested against recorded sessions without running a model.

An agent's plan has no event of its own. It is in the agent's tool calls: `TodoWrite` with the whole list (Antigravity), or `TaskCreate` and `TaskUpdate` for one step each (Claude). The app works out the plan from the stored items of the thread (`currentPlan` in `messages.ts`), so it is right after a restart and in an old thread.

### Settings of the providers

Each machine keeps its own settings for Claude, Codex and Antigravity. There is exactly one account per provider on a machine. Without any settings everything works as before.

| Setting                                                                                | For           |
| -------------------------------------------------------------------------------------- | ------------- |
| On or off, show usage, hidden models, own models, path of the program                  | All three     |
| Launch arguments, folder of the agent's own settings                                   | Claude, Codex |
| Compact at a size, compact a thread that was idle                                      | Claude        |
| Sign in with Google, with an API key, or with Gemini Enterprise (project and location) | Antigravity   |
| Environment variables, plain or sensitive                                              | All three     |

- **Where they are.** The settings are in the database (`meta`, key `providers`). Sensitive values and the API key are in `~/.agent-kit/provider-secrets.json`, which only the user can read.
- **Sensitive values never come back.** The app learns only that there is one. The service also removes them from the texts of agents and errors, if they have six characters or more.
- **Who may change them.** Only the app. The command line, agents and linked machines are refused.
- **When they count.** With the next turn of each thread. The conversation goes on. All Codex threads share one process, so a change for Codex waits until no Codex thread works, and the app says so.
- **Launch arguments** go to the program without a shell. The service refuses those that decide the permissions, the model or the conversation, because they belong to the thread, and those that would end the program or take it away from the service. The list is in `args.ts`.
- **Compact an idle thread** is "Never" at first. With "When you return", a Claude thread with more than 200,000 tokens and no turn for an hour is compacted before the next message. After an hour Claude's cache of the conversation is gone, and reading all of it again costs much.

**Sync all** copies the settings of one machine to the others, once. Nothing stays linked. The app reads the settings of the source, shows what will change, and sends them to each machine, which takes all of them or none.

- The path of the program and the folder of the agent's settings stay as they are on each machine. Sign-ins and API keys are not copied.
- A plain variable is copied, and one that the source does not have is removed.
- A sensitive variable is never removed or changed. If only the source has it, the other machine gets its name without a value and the app says that the value is missing.
- A machine that is offline or too old is skipped and named.

### Programs and accounts of the providers

The app signs in and out, installs and updates Claude, Codex and Antigravity on each machine, through their own programs. Only a paired app may do it. Links and codes are in memory only, and no sign-in token passes through Agent Kit. Rules, calls, files and what was verified are on one page: Programs and accounts of the providers (Brain: provider programs).

### Data

One SQLite file per machine, `~/.agent-kit/agent-kit.db`.

| Table                 | Holds                                                                                                                                                                                                       |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `threads`             | id, change number, the thread as one JSON document, and a second document the app never sees: agent session id, commands, who asked, threads on other machines it waits for, what is needed after a restart |
| `items`               | id, thread, order, turn, kind, state, content as JSON, change number. Waiting messages are items with the state `queued`. Requests are items too.                                                           |
| `deleted_threads`     | Ids, so that an app that was away learns of the deletion                                                                                                                                                    |
| `files`               | Attachments. The files are in `~/.agent-kit/attachments/`.                                                                                                                                                  |
| `devices`             | id, name, kind (app or machine), token hash, last seen                                                                                                                                                      |
| `peers`               | Other machines: name, address, and the token this machine uses there                                                                                                                                        |
| `outbox`, `delivered` | Messages for other machines not yet acknowledged, and ids already received                                                                                                                                  |
| `meta`                | Machine name, settings, provider settings, counters                                                                                                                                                         |

Every stored change gets the next number from one machine-wide counter. A client that reconnects asks for "everything after number N" and is up to date again. Streaming text is sent as it arrives and written every couple of seconds and when the item ends.

A newer service brings the file up to date when it starts. An older service refuses a file that a newer one has changed.

The totals of the Usage page are in a file of their own, `~/.agent-kit/usage.db`, and the public prices in `~/.agent-kit/prices.json`. Both can be deleted: the service makes them again, from what is left of the histories.

The numbers of the Overview page are not stored anywhere.

### Interface for the app

HTTP for commands, one WebSocket for everything that changes. All under `/api/v1`. Types are in `packages/protocol`, version 4.

| Call                                                                                                 | Does                                                                                                                                                                                      |
| ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET machine`, `PATCH machine`                                                                       | Name, versions, agents with their models and sign-in state, provider settings, recent folders, whether memory or disk is short; change the settings of the machine                        |
| `PATCH providers/:kind`                                                                              | Change settings of one provider                                                                                                                                                           |
| `POST providers`                                                                                     | Take over the settings of another machine, all or nothing (Sync all)                                                                                                                      |
| `POST providers/:kind/variables`, `DELETE providers/:kind/variables/:name`                           | Set and remove a variable                                                                                                                                                                 |
| `POST providers/:kind/key`, `DELETE providers/:kind/key`                                             | Set and remove the API key                                                                                                                                                                |
| `providers/:kind/signin`, `DELETE providers/:kind/account`, `providers/:kind/program`                | Sign in and out, install and update. See Programs and accounts of the providers (Brain: provider programs)                                                                                |
| `POST usage`                                                                                         | Totals for the parts of time that the app names. Only for the app.                                                                                                                        |
| `GET resources`                                                                                      | What the machine and its threads use now. Asked every 5 seconds while the Overview page is open. Only for the app.                                                                        |
| `GET folders`, `POST folders`                                                                        | List the folders of the machine and make one, for the folder picker                                                                                                                       |
| `GET threads`, `POST threads`                                                                        | All threads without items; start a thread                                                                                                                                                 |
| `GET`, `PATCH`, `DELETE threads/:id`                                                                 | One thread; title, pinned, settled (`archived`), model, effort, permission; delete it. Unknown values and wrong types are refused with a reason.                                          |
| `GET threads/:id/items`, `GET threads/:id/commands`                                                  | Items; the agent's commands and skills                                                                                                                                                    |
| `POST threads/:id/messages`                                                                          | Send, queued or as a steer                                                                                                                                                                |
| `POST threads/:id/stop`, `POST threads/:id/continue`                                                 | Interrupt, also with children, or only what runs in the background; continue a paused tree                                                                                                |
| `POST threads/:id/requests/:part`                                                                    | Answer an approval or question                                                                                                                                                            |
| `POST threads/:id/schedules`, `DELETE threads/:id/schedules/:part`                                   | Add and remove a scheduled message                                                                                                                                                        |
| `GET search`                                                                                         | Search titles and messages                                                                                                                                                                |
| `POST files`, `GET files/:id`                                                                        | Attachments                                                                                                                                                                               |
| `POST pair`                                                                                          | Trade a pairing code for a device token. The only call without a token.                                                                                                                   |
| `POST pairing`, `GET devices`, `DELETE devices/:id`, `DELETE device`                                 | Make a code, list and revoke devices, give up one's own access                                                                                                                            |
| `POST peers`, `DELETE peers/:id`                                                                     | Connect and disconnect machines                                                                                                                                                           |
| `GET`, `POST terminals`, `POST terminals/:id/clear`, `DELETE terminals/:id`                          | List, open, clear and close interactive shell terminals on this machine. Only for the app.                                                                                                |
| `GET projects/:id/channels/:channelId`                                                               | Topics and queue of a project channel on this machine, newest first (`?before=ms` for older).                                                                                             |
| `GET`, `POST channels/:id/messages`, `POST channels/:id/sync`, `POST channel-messages/:id/reactions` | Shared Slack-style channel chat stream, flattened thread replies (`replyTo`), LWW emoji reactions, and idempotent cross-machine history sync (`channel_message` events on the WebSocket). |
| `WS events?after=N`, `WS terminals/:id`                                                              | Stored changes after N, live changes and streaming text; interactive terminal I/O and resize                                                                                              |

Two more kinds of call are not for the app: `POST outside` serves `agent-kit mcp` and `agent-kit thread`, and the `peer` calls serve other machines, see [Between machines](#between-machines).

The WebSocket carries its token as a subprotocol. The service sends a sign of life every 4 seconds. After 10 seconds of silence the app calls the machine offline, then tries again with growing pauses of up to 10 seconds, and at once when the window gets the focus or the network returns. The app refuses a machine whose protocol version it does not understand and says which side to update.

### Interface for agents

One MCP endpoint, `POST /mcp`, using streamable HTTP. Each open agent session gets its own random bearer token, which tells the service which thread is calling. Only a hash is kept, in memory. All three agents accept an HTTP MCP server in their session configuration, so there is one implementation.

| Tool            | Arguments                                                                                                        | Result                                                                                                                                                                                                                   |
| --------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `thread_start`  | `message`, and optionally `title`, `agent`, `model`, `effort`, `folder`, `machine`, `instructions`, `permission` | The new thread's reference. Anything left out is taken from the caller. When another machine gave no answer, it says that it is not known whether the thread started, and the same call again never starts a second one. |
| `thread_send`   | `thread`, `message`                                                                                              | Whether it started a turn, was queued, or waits for a machine that does not answer                                                                                                                                       |
| `thread_read`   | `thread`, optionally how many messages                                                                           | Status, title, whether it is settled or still runs something in the background, and the latest messages                                                                                                                  |
| `thread_list`   | Optionally `children` only, or a `machine`                                                                       | Threads with reference, title, agent, status, and work in the background. Without settled ones.                                                                                                                          |
| `thread_stop`   | `thread`                                                                                                         | Confirmation                                                                                                                                                                                                             |
| `thread_settle` | `thread`                                                                                                         | Confirmation, and when its next scheduled message brings it back. Refused for a thread that the caller did not start, directly or through its children, and for one that is not finished.                                |

A thread reference is `machine/id`, or just `id` on the same machine.

The tool descriptions tell the agent the one thing it must know: after starting or messaging a thread, end your turn; you will get a message when that thread stops. They also ask it to settle the threads it started once nobody needs them.

To find out who started a thread, the service walks up its parents. When one of them is on another machine, it asks that service with the internal call `thread_origin`, which agents cannot use. If a parent was deleted or its machine does not answer, the thread is not settled.

### The event message

What the thread that asked receives:

```
[Agent Kit] Thread "Fix the parser" (studio-mac/t_8f3k2a) finished.

Its last reply:
<the final assistant message, shortened if very long>

Use thread_read to see more, thread_send to continue it.
```

For a failure the first line says "failed" and gives the error. With work in the background it says that the thread ended its turn but is not finished. The message is queued like any other, so a busy parent gets it as its next turn.

Approvals and questions from a child are not routed to its parent. They go to the person, through the app. A swarm that should run unattended gives its workers a permission level that does not ask.

### Between machines

Each service knows the others as _peers_. `agent-kit peers add <machine> <code>` connects two: each gets a machine token for the other, and both check that they can call back. A machine token opens only the `peer` calls, not those of the app.

- **Actions.** The service sends the tool call of its thread to the other machine, which carries it out for that caller. Folders and permission caps are checked there. When the machine does not answer, `thread_start`, `thread_read`, `thread_list`, `thread_stop` and `thread_settle` fail and say so.
- **Reports and messages** go through the `outbox`. They are retried until the other side acknowledges them, and the receiver ignores a delivery it has already seen. This is what lets a laptop sleep without losing a report. `thread_send` to a sleeping machine says that the message waits.
- **A message that can never arrive**, for example because the thread was deleted, comes back to the sender as a failed report.
- **Versions.** Calls carry the protocol version. A machine with another version refuses, and the sender keeps the message until both are updated.

## The desktop app

| Layer        | Holds                                                                                                                                                                                                                                                                                  |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Main process | Window, menu bar icon, notifications, Dock badge, shortcuts, single-instance lock. Checks that the local service runs and offers to install or update it. Keeps the machines and their tokens. Tells the window whether it has the three buttons of a Mac, and whether it can be seen. |
| Preload      | A narrow bridge between the two                                                                                                                                                                                                                                                        |
| Renderer     | React 18 and Tailwind 3. Connects straight to each service. It may connect only to `127.0.0.1` and `*.ts.net`.                                                                                                                                                                         |

Renderer pieces: a sidebar with one list of threads from all machines, children under their parents, the thread view with its request cards, the composer with attachments and the model, effort and permission pickers, the new-thread pane, Search, the Overview page, the Usage page, and settings with machines, providers and pairing. Each machine connection has one store, fed by its WebSocket.

**Who needs you** is the Inbox (`inbox()` in `world.ts`). An amber dot marks each entry. The entries are open requests, questions of agents of a project (`Thread.ask`, set by `ask_owner`), and failed threads that nobody else takes care of: without a parent, with nothing working below them and no planned continuation. Messages that only tell you something come last. ⌘⇧J goes to the next one that waits, the longest wait first, round and round: a message of an agent, and a failed topic of an agent, open beside the list of the Inbox, the rest in their thread. The number at Inbox, beside a hidden sidebar and in Overview count the same entries.

**The sidebar** (`Sidebar.tsx`) is one stop for Tab. `rows.ts` holds the walk with the arrow keys and the buttons of a row. Its dots are drawn in steps and rest while the window is hidden, because a smooth animation kept the processor busy.

**Tooltips** are one part for the whole app, `Tips.tsx`. A button says its words with `data-tip`, and they are its accessible name too when nothing else is. Do not use `title`.

A Mac without a service of its own can use the app too. The first screen offers "Set up this Mac" and "Connect to another machine". Later "Set up this Mac" is in Settings, Machines, and a failure stays there above the machines.

The activity panel (`Activity.tsx`) stands beside the thread, or over it as a card when the window is narrow. It has no data of its own: everything in it comes from the same stores as the sidebar and the chat. It can end what runs in the background.

The map of the machines (`MachineMap.tsx`) also has no data of its own. Each service says which machines it is linked to, and the app draws the links from that.

The Overview page (`Overview.tsx`) takes the threads from the same stores and asks each service for its numbers while it is open.

The looks follow the owner's design boards. From `packages/ui` the app takes Markdown, code block, dialog, menu, popover, toast and theme.

Built with `electron-vite` and packaged with `electron-builder` as an app without a signing identity, for the owner's own Macs.

## Security

| Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Reason                                                                                                                                                                                                                                                                                             |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The service listens on `127.0.0.1` only. `tailscale serve` publishes it with HTTPS inside the owner's Tailscale network, port 4780, without Funnel.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Nothing is reachable from the internet or the local network.                                                                                                                                                                                                                                       |
| Every request carries a token, including requests from the same machine.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Any web page or other user could otherwise drive agents that can run commands.                                                                                                                                                                                                                     |
| Programs of the same user get the local token over the Unix socket `~/.agent-kit/service.sock`, which only that user can open. The token is new at each start and is never written to disk.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | No token file, and no pairing on one's own machine.                                                                                                                                                                                                                                                |
| Besides the token, the socket answers only what the command `agent-kit` needs: read the machine and the threads, the thread commands of a program outside, pairing, devices and linked machines. All else is refused there and needs a token. The list is `ON_SOCKET` in `api.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | A new route is closed on the socket by itself. This stops a program that does it by accident: one that asks for the token still gets it.                                                                                                                                                           |
| On the socket the service asks the kernel which process calls (`ss` on Linux, `lsof` on macOS) and walks up its parents; on Linux `/proc` confirms each process that `ss` names, because `ss` prints a program's name, which the program chooses. Below the program of an open session it is that thread, whatever `AGENT_KIT_THREAD` says: its `agent-kit` acts as the thread, and the token, pairing, devices and linked machines are refused. Under a program that several threads share (Codex), the variable only chooses among those threads. When systemd runs the service as its unit, a process in the unit's group that is under no session is refused everything; so is a caller that cannot be found, or any caller when `ss` or `lsof` is missing. `caller.ts`. | A variable can be left out or forged; the process tree cannot. A process that leaves its tree (`setsid` and a double fork, `systemd-run --user`, or a command given to the person's own `tmux` or `screen` server) is not seen on macOS, and on Linux only when it leaves the service's group too. |
| Codex below full access runs with a permission profile of Agent Kit: its own sandbox for work in a folder, without the database, the provider secrets and the socket of the service. The list is `privateFiles` in `system.ts`, and every new file with a secret belongs on it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Its sandbox else reads the whole disk. Claude and Antigravity have no sandbox here.                                                                                                                                                                                                                |
| A lower permission counts at once. When an agent cannot take it in its running session, the change is refused with the reason, and the old level stays in sight.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Who gives a thread less must be able to rely on what the app shows.                                                                                                                                                                                                                                |
| Three kinds of token: device (an app), machine (another service), thread (an agent calling the tools). The service that gives out a token keeps only its hash.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Each can be revoked by itself. A thread token can do nothing but the five actions as that thread.                                                                                                                                                                                                  |
| A new device is added with a one-time code printed by `agent-kit pair` on the machine, valid for ten minutes. Ten wrong tries cancel all codes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Pairing needs access to the machine.                                                                                                                                                                                                                                                               |
| Revoking a device ends its open connections at once.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |                                                                                                                                                                                                                                                                                                    |
| The app keeps its tokens encrypted, with the key in the system keychain. A service keeps the tokens for its peers in its database, in a folder only the user can read.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | The service starts without a person, so it cannot ask for a keychain password.                                                                                                                                                                                                                     |
| Provider settings can be changed only by the app. Over the Unix socket, with a machine token or a thread token they are refused.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | They decide which program runs and with which variables. This stops an agent that uses the command line or the tools, not a program of the same user that is set on it.                                                                                                                            |
| Sign-ins, installs and updates of the three programs can be started only by a paired app.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | The same reason.                                                                                                                                                                                                                                                                                   |
| Usage is given only to the app. Its database has numbers, models and times, and no text of a conversation.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Nobody else needs it.                                                                                                                                                                                                                                                                              |
| The numbers of the Overview page are given only to the app. They never hold a name, path, argument or variable of a program.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Those can contain secrets.                                                                                                                                                                                                                                                                         |
| Tokens, pairing codes and sign-in material never appear in logs, items or Brain.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Standing rule.                                                                                                                                                                                                                                                                                     |
| A child's permission level is capped at its parent's.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | An agent that must ask cannot create one that never asks. Known gap: it can write to an existing one. Version 0.2 closes it.                                                                                                                                                                       |

Agents run as the logged-in user with that user's files and sign-ins. That is accepted: a machine is trusted as a whole.

## Packaging

Each machine gets its own copy of the Node 24 program in `~/.agent-kit/bin`, next to the service. A machine with no Node 24 gets the official build, downloaded and checked against its published SHA-256.

| Command                               | Does                                                                                            |
| ------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `agent-kit service install [name]`    | Installs or updates here, starts at login, publishes the port                                   |
| `agent-kit service restart`           | Stops and starts the service                                                                    |
| `agent-kit service check`             | Says which threads run something here                                                           |
| `agent-kit install <ssh name> [name]` | Installs on another machine over SSH, and remembers it                                          |
| `agent-kit update --all`              | Gives this version to every remembered machine, and to this one when it is run from a new build |

**Nothing is updated or restarted while something runs.** The first two, `install` and `update` ask the service first. A thread that works, one that waits for a person in the middle of a turn, and work in the background count. They refuse, name the threads and say why. `--force` interrupts. `service stop` and `service uninstall` do not ask.

**The app's own button** for an older service never forces. It runs the installer with `--json`, which adds a line with the titles and reasons, because an app cannot read the threads of a service with another protocol version. The refusal stays in the banner, in Settings, in Providers and on the map until the next try.

**`update --all` asks every machine first.** When one is busy, it updates none, so that the versions stay together. A machine that does not answer is named, and the others are updated only with `--skip-offline`.

Start at login is `launchd` on macOS and a `systemd` user unit on Linux. A Linux machine must allow the user to linger, or the service stops at sign-out; the installer tries and otherwise prints the command. In WSL a small script in the Windows Startup folder keeps WSL running. A start at a Windows sign-in was never tried.

How to use these commands is in [running.md](running.md).

## Testing

| Level            | What                                                                                                                                                                                                                  | Needs a model    |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| Unit             | Thread manager rules, queue, event delivery, token checks, each adapter's mapping function against recorded sessions, the counting against invented histories, the limits of memory and disk against invented numbers | No               |
| Service          | The HTTP and WebSocket interface against the fake adapter on a temporary database, also with two services that are peers                                                                                              | No               |
| App              | Playwright driving the Electron app against services with the fake adapter                                                                                                                                            | No               |
| Sandbox of Codex | `apps/service/scripts/codex-sandbox.ts` tries what each level can open, with the installed Codex                                                                                                                      | No               |
| Live check       | `apps/service/scripts/live.ts` runs one tiny real turn and prints what happened                                                                                                                                       | Yes, run by hand |
| Acceptance       | The checklist at the end of each build step, done with real agents                                                                                                                                                    | Yes              |

Each adapter records its raw messages to a file when `AGENT_KIT_RECORD` is set. Cleaned of personal data, those recordings are the fixtures for the mapping tests.

## Parts added in version 0.2, steps 3 to 6

Pull requests 180 to 191. Where to look:

- **Events and failures** (`events.ts`, `Safe.tsx` in the app): what the app writes to its log, and the boundaries that show a failed page around the window, the sidebar and the thread.
- **The queue** (`threads.ts`, `POST` and `DELETE threads/:id/queue/:id`): waiting and held messages. `held: true` in the content of a `user` item waits for a person.
- **Levels and folders** (`levels.ts` and `places.ts` in the service): `less(a, b)` and where a child may keep its parent's level.
- **Attached files** (`files.ts` in the service, `attached.ts` and `FileChip.tsx` in the app): the store, the chip, and the files go with their thread.
- **Opening files** (`openFile` in `folders.ts`, `GET threads/:id/file?path=`; in the main process `kinds.ts` and `open.ts`, copies in `<userData>/copies`; in the page `paths.ts` and `opening.tsx`): which path in a reply is a file, and what a click does with it.
- **The preview** (`media.ts`, `Preview.tsx`): one layer over the window for pictures and videos, read into memory and shown from a `blob:` address. The page's policy allows media only from there.
- **Parts of `MarkdownRenderer`**: the app gives `link`, `code` and `picture`, and `keeps` says which addresses that are not of the web they know.

Correction to the list above: the events are written by the service (`events.ts` in `apps/service`), and the app has `Safe.tsx` for the failed pages. `less(a, b)` is in `common.ts`. `places.ts` in the service holds `isInside` and `isWorktreeOf`, which decide where a child may keep its parent's level. There is no `levels.ts`.

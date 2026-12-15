# Running, testing and packaging

This is the command reference for a source checkout. Start with the
[local demo](../README.md#try-it-locally) or the
[user guides](https://agent-kit.flooper.me/docs/) for a walkthrough.
The [documentation source](../apps/docs/README.md) lives in its own workspace package.

## Commands

Run these from the root. `build`, `typecheck`, `lint` and `test` mean the same
inside a package.

| Command                 | Does                                              |
| ----------------------- | ------------------------------------------------- |
| `bun install`           | Installs everything                               |
| `bun run dev`           | Runs the service and the app, restarts on changes |
| `bun run dev:storybook` | Shows the chat components on port 6006            |
| `bun run build`         | Builds every package                              |
| `bun run build:site`    | Builds and checks the homepage and public docs    |
| `bun run typecheck`     | Checks types                                      |
| `bun run lint`          | Runs ESLint                                       |
| `bun run test`          | Runs the Vitest tests                             |
| `bun run format`        | Formats with Prettier                             |
| `bun run check`         | Format check, lint, types, tests and build        |

Bun installs packages and runs scripts. Node 24 runs the service.

## Developing on Linux

The code is developed on a Linux machine, also in WSL. The Mac only builds and
installs the app. Needed: Git, Bun, Node 24 and, for the window tests,
`sudo apt install xvfb`. A shell over SSH may not have them on its path:

```sh
export PATH="$HOME/.nvm/versions/node/v24.22.1/bin:$HOME/.bun/bin:$PATH"
```

Everything under Commands works there. An installed service goes on beside it:
the tests use folders and ports of their own, and `bun run dev` needs them, see
[below](#service). The window tests open on a display that nobody sees.

## Service

```sh
bun run build
node apps/service/dist/agent-kit.js service install my-machine
```

This copies the program and Node to `~/.agent-kit/bin`, starts it now and at
every login (`launchd` on macOS, a `systemd` user unit on Linux), links the
`agent-kit` command into `~/.local/bin`, and publishes the port inside your
Tailscale network with `tailscale serve`. Run it again to update: it refuses
while a thread works or runs something in the background, and names it, unless you
add `--force`. `agent-kit service restart` does the same. Then:

| Command                                      | Does                               |
| -------------------------------------------- | ---------------------------------- |
| `agent-kit status`                           | Says what runs and which agents    |
| `agent-kit logs`                             | Follows `~/.agent-kit/service.log` |
| `agent-kit service start \| stop \| restart` | Controls the service               |
| `agent-kit service check`                    | Says whether something runs here   |
| `agent-kit service uninstall`                | Removes the program, not the data  |

`service check` is for before an update or a restart. When something runs, it
names the threads and ends with the code 3.

`agent-kit` alone lists all commands. They talk to the service through
`~/.agent-kit/service.sock`, which only your user can open. It answers what the
commands need, and gives the app on this computer its token for the rest.

For the Usage page the service reads the histories that Claude Code, Codex
and Antigravity write, and keeps totals for 92 days in `~/.agent-kit/usage.db`: numbers, models
and times, nothing of the conversations. Turn it off for each program with
"Show how much is used". Once a day it downloads a public
[list of prices](https://github.com/BerriAI/litellm). It sends nothing.

While the Overview page is open, the service measures every 5 seconds what the
machine and the agents' programs use. Nothing of it is written down, and no
names of programs are sent. Once a minute it also looks whether memory or disk
get short, and the app then says so.

## From a terminal and from other programs

```sh
agent-kit thread start "Run the tests and fix what fails" --wait
agent-kit thread list
agent-kit thread send my-mac/t_8f3k2a "Now commit it"
agent-kit thread unsend my-mac/t_8f3k2a
agent-kit thread schedule my-mac/t_8f3k2a "Check the build" --every 60
agent-kit thread unschedule my-mac/t_8f3k2a s_4kq2
agent-kit thread read my-mac/t_8f3k2a
agent-kit thread stop my-mac/t_8f3k2a
agent-kit thread settle my-mac/t_8f3k2a
agent-kit thread context my-mac/t_8f3k2a 400K
agent-kit thread search timetable
```

A thread started like this works in the folder you are in and asks before it
changes anything. `--permission` (`ask`, `edits`, `auto` or `full`), `--agent`,
`--model`, `--effort`, `--folder` and `--machine` choose something else, and
`--title` names it. With `--machine`, `list` shows the threads of another
machine.

Inside a thread the command acts as that thread: what it starts are its
children, with its folder and at most its permission.

`start`, `send` and `read` take `--wait`: they print the reply when the thread
stops. `read` shows the last 10 messages, or as many as `--messages` says.
`unsend` takes back the last message from the terminal that still waits in
the thread's queue, and prints it. `schedule` takes `--at <time>`,
`--every <minutes>` or `--days mon,fri --time 08:30`; `read` lists the
schedules, and `unschedule` removes one that a terminal, a program or a thread
made. Turns that such a schedule starts count as turns without a person, so
the limit in Settings still pauses a thread that keeps itself busy.
`settle` takes a finished thread that was started in a terminal out of the list,
and its next message brings it back.

Programs that speak MCP get the same as tools, `thread_start` to
`thread_settle`, `thread_unsend` (a program takes back only its own
messages), `thread_schedule` and `thread_unschedule` (a thread schedules only
for itself), from `agent-kit mcp`, and `thread_update`, which renames a thread
they started, and `thread_context`, which says how full a thread's context is
and sets where Claude compacts it, and `thread_search`, which finds threads by
words in their title or messages. Threads also get `service_update`, which
updates Agent Kit after their turn (see Packaging). For Claude Code:

```sh
claude mcp add --scope user agent-kit -- ~/.local/bin/agent-kit mcp
```

Such a program can start threads with any permission, so let it ask you before
it calls `thread_start`.

### Projects and their agents

These commands are in development for 0.3. Check `agent-kit` without
arguments to see which commands your installed version supports.

```sh
agent-kit project create Parser --description "A parser for our files."
agent-kit agent add Parser Builder --role "Builds the parser." --agent claude
agent-kit agent send Builder "Start with the lexer"
agent-kit summary Builder
agent-kit agent feed Builder
agent-kit project list
```

`agent add` puts the agent on this machine, in the folder you are in unless
`--folder` says another. A second agent starts with the program and permission
of the first. `agent update <agent>` changes `--name`, `--role`, `--folder`,
`--agent`, `--model`, `--effort` or `--permission`, and `--head` makes it the
head of staff, which gets what is written to the project (also with `agent
add`); `project update` the name and `--description`; `summary write <agent> <text>` replaces a summary. An agent
is its id, its name, or `Project/Name`. `project remove` removes a project
without agents, `agent remove` an agent, whose threads stay. `agent pause
<agent>` and `project pause <project>` let the agents finish their turns and
start nothing, their messages wait; `agent resume` and `project resume` let them
go on (`paused` in `agent_update` and `project_update`). `project lately
<project>` tells who wrote to whom in the topics of the project here, and what
agents changed (`project_lately`). `thread list --project <project>` lists the
threads of a project, helpers too (`project` in `thread_list`).

Agents have the same as tools: `project_list`, `project_create`,
`project_update`, `agent_add`, `agent_update`, `summary_read`, `agent_feed`, and
`summary_write` for their own summary, `project_history`, and `ask_owner`, with which an agent
asks or tells the person something and goes on with its next message (the
answer comes into the thread that asked; up to four answers to click, or
`wanted: false` when it only tells), and `agent_send`, with which a topic of
an agent writes to another agent of its project by name (a new topic there, or
`topic` for one it opened; the last reply comes back; a message to an agent
with more permission waits for the person; an agent on another linked machine
is reached on its machine, as `thread_start` does). They never give an agent more permission
than they have, every change they make is kept with who made it and noted in
their thread, and they cannot remove a project or an agent. Inside a thread the
commands act as that thread, with the same limits.

A change is made on this machine. The app brings it to the other machines:
it writes each change to all of them, keeps it for a machine that is away, and
of two records keeps the newer. A removed project stays removed everywhere.

In the app, Home lists the projects, and the sidebar has them above the threads
with their agents. A project's page has its description with earlier versions,
the summary of the head of staff, its agents, and a message box that starts a
thread of the head of staff. Threads of an agent are not under Threads: the
page of the agent shows them as its topics, oldest on top, with its summary,
which you can edit, and its role beside them. Each thread of an agent shows
what it started with, folded, and the way back to its agent and project.
`agent feed` and `agent_feed` give the same topics as text. `project history`
and `project_history` give the versions of a project's description and of its
agents' roles. `thread read` says what a thread asks a person; a person
answers it in the app. A field above the
feed searches its topics (`GET members/:id/search`); an agent searches its own
earlier topics with `history_search`, and `agent search` does it in a terminal.

## More machines

**Install.** From a machine that has the service and SSH access to the other one:

```sh
agent-kit install linux-box             # the name you use with ssh
agent-kit install linux-box my-linux    # and what to call the machine
```

It works on macOS and on Linux, and downloads Node 24 when there is none. The
other machine needs Tailscale and its own sign-ins to the agents. On Windows the
service runs in WSL, which needs `systemd`: put `systemd=true` under `[boot]` in
`/etc/wsl.conf` and run `wsl --shutdown` once. The installer adds a script to
the Windows Startup folder that starts WSL at sign-in. The service runs in WSL
on a real computer, but nobody has yet seen that script start it after a sign-in
to Windows.

**Use it in the app.** Run `agent-kit pair` there. Type the code and the machine's
Tailscale name in the app under Settings, Add a machine. A code works once, for
ten minutes. `agent-kit devices` lists who was let in, and
`agent-kit devices revoke <name>` ends it at once.

**Let threads work together.** The app offers this when you add a machine, and
later in the machine's menu. Without the app, run `agent-kit pair` on one machine
and `agent-kit peers add <machine> <code>` on the other.

**Update.** `agent-kit update --all` gives this version to every machine that was
installed from here, and to this one when you run it from a new build
(`node apps/service/dist/agent-kit.js update --all`). It asks all machines first.
While something runs on one of them, it names the threads and waits, then
updates all together, so that all keep the same version and no turn is cut off.
`--no-wait` stops there instead. A machine that does not answer is named, and
nothing is updated: `--skip-offline` updates the others. `--force` interrupts
what runs.

**The app on another Mac.** Copy `Agent Kit.app` there with `scp -r` or `ditto`.

| Variable             | Meaning                                                  |
| -------------------- | -------------------------------------------------------- |
| `AGENT_KIT_HOME`     | Where the service keeps its data. Default `~/.agent-kit` |
| `AGENT_KIT_PORT`     | Its port on `127.0.0.1`. Default 4780                    |
| `AGENT_KIT_MACHINE`  | This machine's name                                      |
| `AGENT_KIT_ADDRESS`  | Its address for other machines, in place of Tailscale's  |
| `AGENT_KIT_FAKE`     | A scripted agent in place of the real ones, `all`: three |
| `AGENT_KIT_RECORD`   | A folder for raw agent messages. They hold personal data |
| `AGENT_KIT_APP_DATA` | Where the app keeps its settings                         |

To work on the code without touching the installed service, give both the
service and the app another home and port:

```sh
AGENT_KIT_HOME="$PWD/tmp/demo/service" \
AGENT_KIT_APP_DATA="$PWD/tmp/demo/app" \
AGENT_KIT_MACHINE=demo \
AGENT_KIT_PORT=4790 \
AGENT_KIT_FAKE=all bun run dev
```

## App

`bun run --cwd apps/desktop test:e2e` builds the app and drives it with
Playwright against a service with the scripted agent.

On Linux they need no keyring: the tests load a small file before the app that
lets it store tokens without one. The app itself refuses that, and a packaged
app cannot load such a file. On a Mac the windows are on the screen and take the
keyboard, so do not type while they run.

## Packaging

In a terminal on the Mac:

```sh
bun run update:mac
```

It takes what is merged, checks and builds it, updates the services of all
machines, and then closes, replaces and opens the app. While a thread works on a
machine it waits; it stops before it changes anything when a machine is offline.
The options of `agent-kit update --all` work here too. `bun run update` does the
same without the app, on any system. One update runs at a time from a machine;
start them from one machine only. By hand, only the app:

```sh
bun run --cwd apps/desktop package
ditto "apps/desktop/dist/mac-arm64/Agent Kit.app" "/Applications/Agent Kit.app"
```

**From a thread.** An agent with full access asks with the tool `service_update`,
or runs `agent-kit update --all` or one of the two scripts. The service runs the
script of that checkout when the agent's turn has ended, outside itself (on
Linux as a `systemd-run` unit), and writes its output to `update.log` in its
folder. After the restart the agent gets a message from "Agent Kit update" with
the version and what each machine did. A service with `AGENT_KIT_HOME` set, for
development, refuses, and the scripts refuse to run with it set. On a Mac it is
always `update:mac`, so the app follows. It runs with the service's
environment: `git pull` and SSH to the other machines need keys that work
without a terminal. When it ends without a word (the computer restarted), the
agent is told that too.

**A new version.** When a version of Agent Kit closes, `bun run set-version 0.3.0`
gives it to the service, the app and the command, which read it from their
`package.json`. `agent-kit version`, `agent-kit status` and Diagnostics in the app
show it.

Quit the app before you replace it. It contains the service and can install it.
It has no Apple developer identity. Tokens of other machines are encrypted with a
key in the keychain, so macOS asks for your password once after each new version
of the app: choose Always Allow.

## Website and public docs

Run `bun run build:site` to generate `apps/site/dist/`, including the docs
at `/docs/`, Markdown pages, search index and walkthroughs. See
[local preview and deployment](../apps/site/README.md) and
[writing a guide](../apps/docs/README.md).

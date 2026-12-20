#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  createCloudflareDriver,
  DEFAULT_CLOUDFLARE_INSTANCE_TYPE,
  DEFAULT_CLOUDFLARE_WORKER_NAME,
  runSidecarIpc,
} from '@agent-kit/elastic';
import type { Device, Machine, PairingCode } from '@agent-kit/protocol';
import packageJson from '../package.json' with { type: 'json' };
import { control } from './control.ts';
import { bridge, threadCommand, type ThreadOptions } from './outside.ts';
import {
  Busy,
  checkIdle,
  install,
  start,
  stop,
  uninstall,
  waitUntilRunning,
} from './install.ts';
import { BUSY, installRemote, updateAll } from './remote.ts';
import * as project from './project-commands.ts';
import { runService } from './run.ts';
import { runEgressProxyCli } from './elastic/egress-proxy.ts';
import { runWorkerCli } from './elastic/worker.ts';
import { logFile, servicePort, THREAD_ENV } from './system.ts';
import { publishProblem } from './tailscale.ts';
import { readHistory } from './usage/process.ts';

const USAGE = `Agent Kit

  agent-kit status                  What runs here
  agent-kit version                 The version of this command and the service
  agent-kit logs                    Follow the service's log

  agent-kit thread list [--machine <name>] [--project <project>]
  agent-kit thread search <words> [--machine <name>]
                                    Threads whose title or messages have them
  agent-kit thread start <message> [--wait] [--agent <kind>] [--model <id>]
                         [--effort <level>] [--permission <level>]
                         [--folder <path>] [--machine <name>] [--title <text>]
  agent-kit thread send <thread> <message> [--wait]
  agent-kit thread unsend <thread>  Take back your message that still waits
  agent-kit thread schedule <thread> <message> --at <time> | --every <minutes>
                            | --days mon,fri --time 08:30
                                    A message that it gets later; its turns
                                    count as turns without you
  agent-kit thread unschedule <thread> <id>
  agent-kit thread read <thread> [--messages <count>] [--wait]
  agent-kit thread stop <thread>
  agent-kit thread settle <thread>  Take a finished one out of the list
  agent-kit thread context <thread> [auto|<tokens>]
                                    How full its context is; Claude: what it
                                    holds, and where it compacts (400K)
  agent-kit project list            Projects and their agents
  agent-kit project create <name> [--description <text>] [--color <color>] [--icon <icon>]
  agent-kit project update <project> [--name <text>] [--description <text>]
                           [--color <color>] [--icon <icon>]
  agent-kit project remove <project>  Only one without agents
  agent-kit project lately <project> Who wrote to whom, what agents changed
  agent-kit project history <project>
                                    Its descriptions and roles, the newest
                                    first, and who wrote them
  agent-kit project pause <project> Its agents finish their turns and start
                                    nothing; \`project resume\` lets them go on
  agent-kit project archive <project>
                                    Move into Archived in the sidebar;
                                    \`project restore\` brings it back
  agent-kit agent add <project> <name> [--role <text>] [--folder <path>]
                      [--agent <kind>] [--model <id>] [--effort <level>]
                      [--permission <level>] [--color <color>] [--icon <icon>] [--head]
                                    On this machine. --head: the head of staff
  agent-kit agent update <agent> [--name <text>] [--role <text>] [the same]
  agent-kit agent remove <agent>    Its threads stay
  agent-kit agent pause <agent>     The same for one agent; also \`agent resume\`
  agent-kit agent send <agent> <message>
                                    Opens a new topic: a fresh thread
  agent-kit agent feed <agent>      Its topics here, the newest first
  agent-kit agent search <agent> <words>
                                    Lines of its topics here that have them
  agent-kit summary <agent>         Its legacy summary
  agent-kit note list <project>     List shared project notes (with IDs)
  agent-kit note add <project> <text>
                                    Append a short shared project note
  agent-kit note remove <project> <note>
                                    Remove an outdated project note
  agent-kit search <project> <query> [--channel <ch>] [--limit <n>]
                                    Search messages, notes, and topics
  agent-kit topic list <project> [--channel <ch>] [--limit <n>]
                                    Recent topics in a project or channel
  agent-kit topic read <topic-id> [--project <p>] [--channel <ch>] [--limit <n>]
                                    Read a channel topic with seen-by & reactions
  agent-kit channel history <project> <channel> [--before <ms>] [--limit <n>]
                                    Recent top-level messages of a channel
  agent-kit channel create <project> <name> [--description <text>] [--members <a,b>]
  agent-kit channel update <project> <channel> [--name <text>] [--description <text>]
                                    [--members <a,b>] [--archive | --restore]
  agent-kit channel remove <project> <channel>
  agent-kit message post <project> <channel> <text> [--reply-to <id>] [--file <path>]
  agent-kit message react <message-id> <emoji> [--off]
  agent-kit activity <project> [--kind <all|messages|work|notes|changes>] [--before <ms>] [--limit <n>]
  agent-kit instructions <project>  Read project instructions
  agent-kit instructions write <project> <text>
                                    Update project instructions
                                    An agent is its id, its name or
                                    "Project/Name"
  agent-kit mcp                     The same for programs that speak MCP, such as
                                    \`claude mcp add agent-kit -- agent-kit mcp\`

  agent-kit pair                    A code to add this machine to an app, or to
                                    connect it with another machine
  agent-kit devices                 Who was let in
  agent-kit devices revoke <name>   End an app's or a machine's access
  agent-kit peers                   Machines whose threads work with the ones here
  agent-kit peers add <machine> <code>
  agent-kit peers remove <machine>

  agent-kit service install [name] [--force]
                                    Install or update the service, start it at
                                    every login and call this machine by that name
  agent-kit service uninstall       Remove it. Threads stay.
  agent-kit service start | stop
  agent-kit service restart [--force]
  agent-kit service check           Whether threads work here, and which
  agent-kit install <ssh name> [name] [--force]
                                    Install the service on another machine
  agent-kit update --all [--skip-offline] [--no-wait] [--force]
                                    Give all of those this version. It waits
                                    while a thread works on one of them; inside
                                    a thread it starts when the turn has ended
  agent-kit run                     Run the service in this terminal
  agent-kit worker [options]        Run stateless elastic worker mode (:4780)
  agent-kit egress-proxy [options]  Run hardened DAM egress proxy (:3128/:4781)
  agent-kit elastic cloudflare deploy [--name <worker>] [--account <id>] [--tier <tier>]
                                    Deploy the thin Cloudflare Containers Worker`;

const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const checkName = (name?: string) => {
  if (name && !NAME.test(name))
    throw new Error('A name has small letters, digits and dashes only.');
};

const status = async () => {
  const found = await control<Machine>('GET', 'machine');
  console.log(
    `${found.name}: running, version ${found.version}, port ${servicePort()}`
  );
  for (const agent of found.agents)
    console.log(
      `  ${agent.name}: ${agent.problem ?? `ready, version ${agent.version}`}`
    );
  const problem = await publishProblem(servicePort());
  console.log(
    `  Other machines: ${problem ? `cannot reach this one. ${problem}` : `reach this one at ${found.address ?? '…'}`}`
  );
  if (found.peers.length)
    console.log(`  Works with: ${found.peers.join(', ')}`);
};

/** Says the service's version only where it differs, or when it does not run. */
const version = async () => {
  console.log(`Agent Kit ${packageJson.version}`);
  const found = await control<Machine>('GET', 'machine').catch(() => null);
  if (!found) console.log('The service does not run here.');
  else if (found.version !== packageJson.version)
    console.log(`The service here has ${found.version}.`);
};

const logs = async () => {
  spawn('tail', ['-n', '100', '-f', logFile()], { stdio: 'inherit' });
};

const pair = async () => {
  const { name } = await control<Machine>('GET', 'machine');
  const { code } = await control<PairingCode>('POST', 'pairing');
  console.log(`${code}\n`);
  console.log(`This code works once, for ten minutes. Use it in the app under
Settings, Add a machine. Or connect another machine with this one, there:

  agent-kit peers add ${name} ${code}

with the name of this computer in Tailscale if it differs from ${name}.`);
};

const devices = async () => {
  const list = (await control<{ devices: Device[] }>('GET', 'devices')).devices;
  if (!list.length) console.log('No app and no machine was let in.');
  for (const { id, name, kind, lastSeen } of list)
    console.log(
      `${id}  ${kind.padEnd(7)}  ${name}  ${lastSeen ? `last seen ${new Date(lastSeen).toLocaleString()}` : 'never seen'}`
    );
};

const revoke = async (which: string) => {
  const list = (await control<{ devices: Device[] }>('GET', 'devices')).devices;
  const found = list.filter((d) => d.id === which || d.name === which);
  if (found.length !== 1)
    throw new Error(
      found.length
        ? `${found.length} are called ${which}. Use the id.`
        : `There is no ${which}. \`agent-kit devices\` lists them.`
    );
  await control('DELETE', `devices/${found[0]!.id}`);
  console.log(`${found[0]!.name} has no access any more.`);
};

const peers = async () => {
  const { peers: list } = await control<Machine>('GET', 'machine');
  console.log(list.length ? list.join('\n') : 'No machine is connected.');
};

/** "400K", "1M" or "400000" as tokens. */
const tokensOf = (text: string) => {
  const [, number, unit] = /^(\d+(?:\.\d+)?)([kKmM]?)$/.exec(text.trim()) ?? [];
  if (!number) {
    console.error(`"${text}" is no number of tokens, nor "auto".`);
    process.exit(2);
  }
  const times = { k: 1000, m: 1_000_000 }[unit!.toLowerCase()] ?? 1;
  return Math.round(Number(number) * times);
};

/** Every command, with how many words may follow it. */
const commands: [
  words: string,
  least: number,
  most: number,
  run: (
    args: string[],
    force: boolean,
    options: ThreadOptions &
      project.ProjectOptions & { 'skip-offline'?: boolean }
  ) => Promise<void>,
][] = [
  ['run', 0, 0, runService],
  // Started by the service, beside it.
  ['read-history', 0, 0, readHistory],
  ['status', 0, 0, status],
  ['logs', 0, 0, logs],
  ['mcp', 0, 0, bridge],
  ['thread list', 0, 0, (_, __, o) => threadCommand('thread_list', {}, o)],
  [
    'thread search',
    1,
    Infinity,
    (words, _, o) =>
      threadCommand('thread_search', { words: words.join(' ') }, o),
  ],
  [
    'thread start',
    1,
    1,
    ([text], _, o) => threadCommand('thread_start', { message: text }, o),
  ],
  [
    'thread send',
    2,
    2,
    ([thread, text], _, o) =>
      threadCommand('thread_send', { thread, message: text }, o),
  ],
  [
    'thread schedule',
    2,
    2,
    ([thread, text], _, { every, days, ...o }) =>
      threadCommand(
        'thread_schedule',
        {
          thread,
          message: text,
          ...(every !== undefined && { every: minutes(String(every)) }),
          ...(days !== undefined && {
            days: String(days)
              .split(',')
              .map((d) => d.trim().toLowerCase().slice(0, 3)),
          }),
        },
        o
      ),
  ],
  [
    'thread unschedule',
    2,
    2,
    ([thread, schedule], _, o) =>
      threadCommand('thread_unschedule', { thread, schedule }, o),
  ],
  [
    'thread unsend',
    1,
    1,
    ([thread], _, o) => threadCommand('thread_unsend', { thread }, o),
  ],
  [
    'thread read',
    1,
    1,
    ([thread], _, o) => threadCommand('thread_read', { thread }, o),
  ],
  [
    'thread stop',
    1,
    1,
    ([thread], _, o) => threadCommand('thread_stop', { thread }, o),
  ],
  [
    'thread settle',
    1,
    1,
    ([thread], _, o) => threadCommand('thread_settle', { thread }, o),
  ],
  [
    'thread context',
    1,
    2,
    ([thread, at], _, o) =>
      threadCommand(
        'thread_context',
        {
          thread,
          ...(at !== undefined && {
            compact_at: at === 'auto' ? 'auto' : tokensOf(at),
          }),
        },
        o
      ),
  ],
  ['project list', 0, 0, project.projectList],
  ['project create', 1, 1, (a, _, o) => project.projectCreate(a, o)],
  ['project update', 1, 1, (a, _, o) => project.projectUpdate(a, o)],
  ['project remove', 1, 1, project.projectRemove],
  ['project lately', 1, 1, project.projectLately],
  ['project history', 1, 1, project.projectHistory],
  ['project pause', 1, 1, project.projectPause(true)],
  ['project resume', 1, 1, project.projectPause(false)],
  ['project archive', 1, 1, project.projectArchive(true)],
  ['project restore', 1, 1, project.projectArchive(false)],
  ['agent add', 2, 2, (a, _, o) => project.agentAdd(a, o)],
  ['agent update', 1, 1, (a, _, o) => project.agentUpdate(a, o)],
  ['agent remove', 1, 1, project.agentRemove],
  ['agent pause', 1, 1, project.agentPause(true)],
  ['agent resume', 1, 1, project.agentPause(false)],
  ['agent send', 2, 2, project.agentSend],
  ['agent feed', 1, 1, project.agentFeed],
  ['agent search', 2, 2, project.agentSearch],
  ['summary', 1, 1, project.summaryRead],
  ['note list', 1, 1, project.noteList],
  ['note add', 2, 2, project.noteAdd],
  ['note remove', 2, 2, project.noteRemove],
  ['search', 2, 2, (a, _, o) => project.projectSearch(a, o)],
  ['topic list', 1, 1, (a, _, o) => project.topicList(a, o)],
  ['topic read', 1, 1, (a, _, o) => project.topicRead(a, o)],
  ['channel history', 2, 2, (a, _, o) => project.channelHistory(a, o)],
  ['channel create', 2, 2, (a, _, o) => project.channelCreate(a, o)],
  ['channel update', 2, 2, (a, _, o) => project.channelUpdate(a, o)],
  ['channel remove', 2, 2, project.channelRemove],
  ['message post', 3, 3, (a, _, o) => project.messagePost(a, o)],
  ['message react', 2, 2, (a, _, o) => project.messageReact(a, o)],
  ['activity', 1, 1, (a, _, o) => project.activityList(a, o)],
  ['instructions', 1, 1, project.instructionsRead],
  ['instructions write', 2, 2, project.instructionsWrite],
  ['version', 0, 0, version],
  ['pair', 0, 0, pair],
  ['devices', 0, 0, devices],
  ['devices revoke', 1, 1, ([which]) => revoke(which!)],
  ['peers', 0, 0, peers],
  [
    'peers add',
    2,
    2,
    async ([address, code]) => {
      const { name } = await control<{ name: string }>('POST', 'peers', {
        address,
        code,
      });
      console.log(`Threads here and on ${name} can work together now.`);
    },
  ],
  [
    'peers remove',
    1,
    1,
    async ([name]) => {
      await control('DELETE', `peers/${encodeURIComponent(name!)}`);
      console.log(`${name} is not connected any more.`);
    },
  ],
  [
    'service install',
    0,
    1,
    async ([name], force) => {
      checkName(name);
      await install(name, force);
      await waitUntilRunning();
      await status();
      console.log('The command: ~/.local/bin/agent-kit');
    },
  ],
  ['service uninstall', 0, 0, uninstall],
  [
    'service start',
    0,
    0,
    async () => {
      await start();
      await waitUntilRunning();
    },
  ],
  ['service stop', 0, 0, stop],
  [
    'service check',
    0,
    0,
    async () => {
      await checkIdle();
      console.log('Nothing works here.');
    },
  ],
  [
    'service restart',
    0,
    0,
    async (_, force) => {
      if (!force) await checkIdle();
      await stop();
      await start();
      await waitUntilRunning();
    },
  ],
  [
    'install',
    1,
    2,
    async ([host, name], force) => {
      checkName(name);
      await installRemote(host!, name, force);
    },
  ],
  [
    'update',
    0,
    0,
    (_, force, o) =>
      // Inside a thread it would wait for its own turn: the service starts it
      // when that turn has ended, from this checkout.
      process.env[THREAD_ENV]
        ? force || o.wait === false
          ? Promise.reject(
              new Error(
                'Inside a thread the update always waits, and never ends a turn: leave out --force and --no-wait.'
              )
            )
          : threadCommand(
              'service_update',
              { folder: process.cwd(), skip_offline: !!o['skip-offline'] },
              {}
            )
        : updateAll({
            force,
            skipOffline: !!o['skip-offline'],
            wait: o.wait !== false,
          }),
  ],
];

/** `--every`, as a number of minutes. */
const minutes = (given: string | boolean) => {
  const n = Number(given);
  if (!Number.isInteger(n))
    throw new Error('Write --every as whole minutes, such as 60.');
  return n;
};

const main = async () => {
  if (process.argv[2] === 'worker') {
    await runWorkerCli(process.argv.slice(3));
    return;
  }
  if (process.argv[2] === 'egress-proxy') {
    await runEgressProxyCli(process.argv.slice(3));
    return;
  }
  if (process.argv[2] === 'elastic-sidecar') {
    runSidecarIpc();
    return;
  }
  if (
    process.argv[2] === 'elastic' &&
    process.argv[3] === 'cloudflare' &&
    process.argv[4] === 'deploy'
  ) {
    const { values: cfVals } = parseArgs({
      args: process.argv.slice(5),
      options: {
        name: { type: 'string' },
        account: { type: 'string' },
        tier: { type: 'string' },
        'max-instances': { type: 'string' },
        dockerfile: { type: 'string' },
      },
    });
    const apiToken = process.env.CLOUDFLARE_API_TOKEN?.trim() || undefined;
    const suppliedAdmin = process.env.CLOUDFLARE_ADMIN_TOKEN?.trim();
    const adminToken = suppliedAdmin || randomBytes(32).toString('hex');
    const dockerfile = cfVals.dockerfile
      ? readFileSync(resolve(cfVals.dockerfile), 'utf8')
      : undefined;
    const maxInst = cfVals['max-instances']
      ? Number(cfVals['max-instances'])
      : undefined;
    const bundlePath =
      process.argv[1] && process.argv[1].endsWith('agent-kit.js')
        ? resolve(process.argv[1])
        : fileURLToPath(new URL('../dist/agent-kit.js', import.meta.url));
    const driver = createCloudflareDriver({
      defaultServiceBundlePath: bundlePath,
    });
    const res = await driver.buildImage!(
      {
        dockerfile,
        serviceBundlePath: bundlePath,
        driverConfig: {
          workerName: cfVals.name ?? DEFAULT_CLOUDFLARE_WORKER_NAME,
          accountId: cfVals.account ?? process.env.CLOUDFLARE_ACCOUNT_ID,
          instanceType: cfVals.tier ?? DEFAULT_CLOUDFLARE_INSTANCE_TYPE,
          ...(maxInst && Number.isInteger(maxInst) && maxInst > 0
            ? { maxInstances: maxInst }
            : {}),
          ...(apiToken ? { _apiToken: apiToken } : {}),
          _adminToken: adminToken,
        },
      },
      (line) => console.log(line)
    );
    console.log('');
    console.log(`Image:      ${res.imageTag}`);
    if (res.workerUrl) console.log(`Worker URL: ${res.workerUrl}`);
    if (!suppliedAdmin) {
      console.log(
        `Admin Token (save in Settings → Machines → Cloudflare): ${adminToken}`
      );
    }
    return;
  }
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    allowNegative: true,
    options: {
      all: { type: 'boolean', default: false },
      force: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h' },
      // For the app: what runs, when that is why a command refuses.
      json: { type: 'boolean' },
      'skip-offline': { type: 'boolean' },
      wait: { type: 'boolean' },
      agent: { type: 'string' },
      model: { type: 'string' },
      effort: { type: 'string' },
      permission: { type: 'string' },
      folder: { type: 'string' },
      machine: { type: 'string' },
      project: { type: 'string' },
      title: { type: 'string' },
      messages: { type: 'string' },
      name: { type: 'string' },
      description: { type: 'string' },
      role: { type: 'string' },
      head: { type: 'boolean' },
      at: { type: 'string' },
      every: { type: 'string' },
      days: { type: 'string' },
      time: { type: 'string' },
      channel: { type: 'string' },
      kind: { type: 'string' },
      limit: { type: 'string' },
      before: { type: 'string' },
      'reply-to': { type: 'string' },
      file: { type: 'string', multiple: true },
      members: { type: 'string' },
      archive: { type: 'boolean' },
      restore: { type: 'boolean' },
      off: { type: 'boolean' },
      'notes-budget': { type: 'string' },
      color: { type: 'string' },
      icon: { type: 'string' },
    },
  });
  // The longest match: `service install` before `service`.
  const found = commands
    .filter(([words, least, most]) => {
      const length = words.split(' ').length;
      const rest = positionals.length - length;
      return (
        positionals.slice(0, length).join(' ') === words &&
        rest >= least &&
        rest <= most
      );
    })
    .sort((x, y) => y[0].length - x[0].length)[0];
  if (values.help || !found || (found[0] === 'update' && !values.all)) {
    console.log(USAGE);
    process.exitCode = positionals.length && !values.help ? 1 : 0;
    return;
  }
  const [words, , , run] = found;
  const { all: _, json: __, help: ___, force, ...options } = values;
  await run(positionals.slice(words.split(' ').length), force, options);
};

main().catch((error: unknown) => {
  if (error instanceof Busy && process.argv.includes('--json'))
    console.log(JSON.stringify({ busy: error.threads }));
  console.error(error instanceof Error ? error.message : error);
  process.exit(error instanceof Busy ? BUSY : 1);
});

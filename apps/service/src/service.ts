import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import type { Socket } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ElasticDriver } from '@agent-kit/elastic';
import {
  checkShortcuts,
  PROTOCOL_VERSION,
  type AgentInfo,
  type AgentKind,
  type Machine,
  type MachineKind,
  type Settings,
  type Shortcuts,
  type TitleModel,
} from '@agent-kit/protocol';
import type { AgentAdapter, Setup } from './adapters/types.ts';
import { createApi } from './api.ts';
import { type Calling, callingOn } from './caller.ts';
import { createAuth } from './auth.ts';
import { createChannels, type Channels } from './channels.ts';
import { message, nameMachine, UserError } from './common.ts';
import { openDb } from './db.ts';
import { diagnosticsOf, lastLines, logPath } from './diagnostics.ts';
import { createElasticController } from './elastic/controller.ts';
import { createEvents } from './events.ts';
import { attachmentsFolder, createFiles } from './files.ts';
import { createForwards } from './forwards.ts';
import { createPeers, MACHINE_NAME } from './peers.ts';
import { createPrograms, type Source } from './programs.ts';
import { createProviders } from './providers.ts';
import {
  createMeter,
  createResources,
  watchShort,
  type Meter,
} from './resources/index.ts';
import { createSignIns } from './signins.ts';
import { databaseFile, socketFile } from './system.ts';
import { createTerminals } from './terminals.ts';
import { createThreads } from './threads.ts';
import { createTools } from './tools.ts';
import { createUpdates, SENDER, type Launch } from './updates.ts';
import { createUsage, type ReadHistory } from './usage/index.ts';
import packageJson from '../package.json' with { type: 'json' };
import { createFeed } from './feed.ts';
import { createProjects } from './projects.ts';

const PROBE_MS = 60 * 60_000;

function detectMachineKind(): MachineKind {
  try {
    if (process.platform === 'darwin') {
      const model = execFileSync('sysctl', ['-n', 'hw.model'], {
        encoding: 'utf8',
        timeout: 1_000,
      }).trim();
      return /MacBook/i.test(model) ? 'laptop' : 'desktop';
    }
    if (process.platform === 'linux') {
      if (
        existsSync('/sys/class/power_supply/BAT0') ||
        existsSync('/sys/class/power_supply/BAT1')
      ) {
        return 'laptop';
      }
      return 'server';
    }
  } catch {
    /* fall back to platform default */
  }
  return process.platform === 'linux' ? 'server' : 'desktop';
}
let cachedMachineKind: MachineKind | undefined;
function getMachineKind(): MachineKind {
  cachedMachineKind ??= detectMachineKind();
  return cachedMachineKind;
}
const MACHINE_PLATFORM: Machine['platform'] =
  process.platform === 'darwin' ||
  process.platform === 'linux' ||
  process.platform === 'win32'
    ? process.platform
    : undefined;
const MAX_TURNS_ALONE = 200;

export interface ServiceOptions {
  home: string;
  port: number;
  machineName: string;
  /** The machine has another name now. The next start must know it. */
  onRename?: (name: string) => void;
  adapters: AgentAdapter[];
  onWorking?: (count: number) => void;
  log?: (line: string) => void;
  idleMs?: number;
  tickMs?: number;
  /** Where other computers reach this port. */
  findAddress?: (port: number) => Promise<string | null>;
  retryMs?: number[];
  quietMs?: number;
  cacheMs?: number;
  /** How long a title may take. */
  titleMs?: number;
  /** Reads what the programs wrote down about their use. Not there: nobody does. */
  readHistory?: ReadHistory;
  /** The address of the public list of prices. */
  priceList?: string;
  /** The folder of a program, when it is not the usual one. Only for tests. */
  homeOf?: (kind: AgentKind) => string;
  /** Invented numbers of the machine, for tests. */
  meter?: Meter;
  /** How often it looks whether memory or disk get short. */
  watchMs?: number;
  /** How long a sign-in stays open, and how long without its app. */
  signInMs?: number;
  goneMs?: number;
  /** Where the programs come from. Not there: none is installed or updated. */
  sources?: Partial<Record<AgentKind, Source>>;
  /** How long their newest versions are known. */
  keepMs?: number;
  /** Whether an agent may update Agent Kit from here, and how it starts. */
  updates?: { allowed: boolean; launch?: Launch; everyMs?: number };
  /** Optional custom elastic drivers (used in tests instead of forking the real sidecar). */
  elasticDrivers?: ElasticDriver[];
  /** Optional sweep interval for elastic instances (used in tests). */
  elasticSweepMs?: number;
}

export type Service = Awaited<ReturnType<typeof startService>>;

export async function startService(options: ServiceOptions) {
  const { home, adapters } = options;
  /** It changes when the person renames the machine. */
  let machineName = options.machineName;
  // One way into the log, so that no secret of the providers gets there.
  let hide = (line: string) => line;
  const log = (line: string) => options.log?.(hide(line));
  mkdirSync(home, { recursive: true, mode: 0o700 });
  chmodSync(home, 0o700);
  for (const folder of [attachmentsFolder(home), join(home, 'folders')])
    mkdirSync(folder, { recursive: true });

  const db = openDb(databaseFile(home));

  // --- the names this machine had before

  const formerNames = () =>
    JSON.parse(db.getMeta('formerNames') ?? '[]') as string[];
  const keepNames = (before: string, now: string) => {
    if (before === now) return;
    const names = [...new Set([...formerNames(), before])].filter(
      (n) => n.toLowerCase() !== now.toLowerCase()
    );
    db.setMeta('formerNames', JSON.stringify(names));
  };
  // Renamed by the command while it was stopped, or by the computer.
  const lastName = db.getMeta('machineName');
  if (lastName) keepNames(lastName, machineName);
  db.setMeta('machineName', machineName);
  const auth = createAuth(db, (id) => api.disconnect(id));
  // Up to protocol 2 the app read its token here.
  rmSync(join(home, 'device-token'), { force: true });

  const files = createFiles(db, home, () => machineName, log);
  void files
    .clean()
    .catch((error) => log(`cleaning failed: ${message(error)}`));

  const events = createEvents(db, log);
  const startedAt = Date.now();
  const { event } = events;
  const providers = createProviders({
    db,
    home,
    get machine() {
      return machineName;
    },
    kinds: adapters.map((a) => a.kind),
    log,
    onChange: (kind, { restart, turnedOn }) => {
      if (restart) threads.restart(kind);
      if (turnedOn) threads.release(kind);
      if (restart) void look([kind]).catch(() => {});
      changed();
    },
  });
  hide = (line) => providers.hide(line);

  /** What the programs said, before the owner's settings. */
  const found = new Map<AgentKind, AgentInfo>();
  let checkedAt: number | null = null;
  const seen = () =>
    adapters.flatMap(({ kind, write }) => {
      const info = found.get(kind);
      return info
        ? { ...providers.seen(info), ...(write && { titles: true }) }
        : [];
    });

  /**
   * All Codex threads share one process. While others work in it, they keep the
   * setup it was started with.
   */
  let codex: Setup | null = null;
  /** Another account or version needs another process too. */
  const starts = new Map<AgentKind, number>();
  const wanted = (kind: AgentKind): Setup => ({
    ...providers.setup(kind),
    start: starts.get(kind),
  });
  const setup = (kind: AgentKind, threadId?: string) => {
    const now = wanted(kind);
    if (kind !== 'codex') return now;
    if (!codex || !threads.working(kind, threadId)) codex = now;
    return codex;
  };
  const codexWaits = () =>
    Boolean(codex && threads.working('codex')) &&
    JSON.stringify(codex) !== JSON.stringify(wanted('codex'));

  let { port } = options;
  let address: string | null = null;
  const machine = (): Machine => ({
    name: machineName,
    formerNames: formerNames(),
    renameBlockedBy: peers.tooOld(),
    address,
    peers: peers.list(),
    protocol: PROTOCOL_VERSION,
    version: packageJson.version,
    agents: seen(),
    checkedAt,
    short: short.state(),
    providers: Object.fromEntries(
      adapters.map(({ kind, signIn }) => [
        kind,
        {
          ...providers.shown(
            kind,
            found.get(kind)?.models ?? [],
            kind === 'codex' && codexWaits()
          ),
          account: Boolean(signIn),
          program: programs.shown(kind),
        },
      ])
    ),
    folders: [
      ...new Set(
        threads
          .list()
          .filter((t) => !t.folder.startsWith(join(home, 'folders')))
          .sort((a, b) => b.createdAt - a.createdAt)
          .map((t) => t.folder)
      ),
    ].slice(0, 30),
    settings: settings(),
    projects: projects.list(),
    summaries: projects.summaries(),
    removedProjects: projects.removed(),
    channels: true,
    channelChat: true,
    projectArchive: true,
    portForwards: true,
    mcpApps: true,
    projectNotes: true,
    projectAppearance: true,
    expandedIcons: true,
    elastic: true,
    elasticMachines: elastic.summaries(),
    kind: getMachineKind(),
    platform: MACHINE_PLATFORM,
  });
  const changed = () => api.publish({ type: 'machine', machine: machine() });
  const settings = (): Settings => ({
    maxTurnsAlone: Number(db.getMeta('maxTurnsAlone') ?? MAX_TURNS_ALONE),
    continueAfterLimit: db.getMeta('continueAfterLimit') === 'true',
    titleModel: JSON.parse(
      db.getMeta('titleModel') ?? 'null'
    ) as TitleModel | null,
    shortcuts: JSON.parse(
      db.getMeta('shortcuts') ?? 'null'
    ) as Shortcuts | null,
  });
  /** The person gives the machine another name. Nothing stops for it. */
  const rename = async (wanted: string) => {
    const name = wanted.trim();
    const before = machineName;
    if (name === machineName) return machine();
    if (!MACHINE_NAME.test(name))
      throw new UserError(
        'A name has small letters, digits and dashes, at most 40.'
      );
    if (peers.current(name))
      throw new UserError(
        `${name} is already the name of another machine.`,
        409
      );
    // Its own former name heals what an older service there did not follow.
    if (!formerNames().includes(name)) {
      const { old, silent } = await peers.beforeRename();
      const them = (names: string[]) => (names.length > 1 ? 'their' : 'its');
      if (silent.length)
        throw new UserError(
          `${silent.join(' and ')} ${silent.length > 1 ? 'do' : 'does'} not answer. Rename this machine when ${silent.length > 1 ? 'they are' : 'it is'} back, so that ${them(silent)} threads keep the contact with it.`,
          409
        );
      if (old.length)
        throw new UserError(
          `Update Agent Kit on ${old.join(' and ')} first. Otherwise ${them(old)} threads lose the contact with this machine.`,
          409
        );
      if (machineName !== before) return machine();
    }
    keepNames(before, name);
    machineName = name;
    db.setMeta('machineName', name);
    options.onRename?.(name);
    threads.renameRefs(before, name);
    log(`This machine is called ${name} now.`);
    changed();
    // The linked machines learn it with this.
    void peers.refresh();
    return machine();
  };
  const changeSettings = (change: Partial<Settings>) => {
    const { maxTurnsAlone: max, continueAfterLimit } = change;
    if (max !== undefined) {
      if (!Number.isInteger(max) || max < 0)
        throw new UserError('The number of turns must be 0 or more.');
      db.setMeta('maxTurnsAlone', String(max));
    }
    if (typeof continueAfterLimit === 'boolean')
      db.setMeta('continueAfterLimit', String(continueAfterLimit));
    if (change.shortcuts !== undefined) {
      let next: Shortcuts | null = null;
      try {
        next = change.shortcuts && checkShortcuts(change.shortcuts);
      } catch (error) {
        throw new UserError(message(error));
      }
      // Two apps may change them meanwhile: the newest change wins.
      const now = settings().shortcuts;
      if (!now || !next || next.at >= now.at)
        db.setMeta('shortcuts', JSON.stringify(next));
    }
    const { titleModel } = change;
    if (titleModel !== undefined) {
      const writes = adapters.find((a) => a.kind === titleModel?.agent)?.write;
      if (
        titleModel &&
        (!writes ||
          (titleModel.model !== null && typeof titleModel.model !== 'string'))
      )
        throw new UserError(
          `${titleModel.agent} cannot write titles on ${machineName}.`
        );
      db.setMeta(
        'titleModel',
        JSON.stringify(
          titleModel && { agent: titleModel.agent, model: titleModel.model }
        )
      );
    }
    changed();
    return machine();
  };
  /** An older answer must not replace a newer one. */
  const asked = new Map<AgentKind, number>();
  const look = async (kinds = adapters.map((a) => a.kind)) => {
    await Promise.all(
      adapters
        .filter((a) => kinds.includes(a.kind))
        .map(async ({ kind, probe }) => {
          const turn = (asked.get(kind) ?? 0) + 1;
          asked.set(kind, turn);
          const info = providers.hide(await probe(setup(kind)));
          if (asked.get(kind) !== turn) return;
          const { problem } = info;
          const was = found.get(kind)?.signedIn;
          if (was && info.installed && !info.signedIn)
            event('signed out', { agent: kind });
          found.set(kind, {
            ...info,
            problem: problem && nameMachine(problem, machineName),
          });
          // What waited for the sign-in goes on.
          if (was === false && info.signedIn) threads.release(kind);
        })
    );
    changed();
  };
  const refreshMachine = async () => {
    const [where] = await Promise.all([
      options.findAddress?.(port) ?? null,
      look(),
      programs.look(),
    ]);
    address = where;
    checkedAt = Date.now();
    changed();
    return machine();
  };

  const peerInfo = () => ({
    name: machineName,
    formerNames: formerNames(),
    renames: true as const,
    agents: seen().map(({ kind, name, problem, models }) => ({
      kind,
      name,
      problem,
      models,
    })),
  });
  const peers = createPeers({
    db,
    auth,
    info: peerInfo,
    address: () => address,
    onChange: changed,
    onLost: (lost, peer, reason) => tools.lost(lost, peer, reason),
    onRenamed: (before, after) => threads.renameRefs(before, after),
    log,
    event,
    retryMs: options.retryMs,
  });

  const projects = createProjects({
    db,
    names: () => [machineName, ...formerNames()],
    onChange: () => changed(),
    publish: (ev) => api.publish(ev),
    onGoOn: (members) => threads.goOn(members),
    onPermission: (project, changed) =>
      threads
        .syncPermission(project.id, changed)
        .catch((error) => log(`permission sync failed: ${message(error)}`)),
    life: () => life,
    threads: () => threads.list(),
  });

  let closeThreadForwards: (id: string) => void = () => {};
  let hasActiveForwards: (
    machineId: string,
    threadId: string | null
  ) => boolean = () => false;

  const elastic = createElasticController({
    db,
    home,
    files,
    registerHidden: (secret) => providers.registerHidden(secret),
    publish: (ev) => api.publish(ev),
    onChange: () => changed(),
    onInstanceDestroyed: (threadId) => closeThreadForwards(threadId),
    hasActiveForwards: (machineId, threadId) =>
      hasActiveForwards(machineId, threadId),
    handleMcp: async (threadId, body) => {
      const answer = await tools.handleThread(
        threadId,
        body as Parameters<typeof tools.handleThread>[1]
      );
      return answer ? { status: 200, body: answer } : { status: 202, body: {} };
    },
    handleOutside: async (threadId, body) => {
      const answer = await tools.handleOutside(
        body as Parameters<typeof tools.handleOutside>[0],
        threadId
          ? { kind: 'thread', ids: [threadId] }
          : { kind: 'unknown', why: 'no active elastic thread' }
      );
      return { status: 200, body: { answer } };
    },
    drivers: options.elasticDrivers,
    sweepMs: options.elasticSweepMs,
    sidecarPath: process.argv[1],
    sidecarArgs: ['elastic-sidecar'],
    defaultDockerfilePath: fileURLToPath(
      new URL('../Dockerfile.worker', import.meta.url)
    ),
    defaultServiceBundlePath: fileURLToPath(
      new URL('../dist/agent-kit.js', import.meta.url)
    ),
    log,
  });

  let waited = false;
  const refOf = (id: string) => `${machineName}/${id}`;
  const threads = createThreads({
    db,
    home,
    forStart: projects.forStart,
    freshContext: projects.freshContext,
    freshText: projects.freshText,
    files,
    elastic,
    get machine() {
      return machineName;
    },
    refOf,
    adapters,
    log,
    publish: (change) => api.publish(change),
    event,
    onWorking: (count) => {
      options.onWorking?.(count);
      void updates.tick();
      programs.check();
      // The last Codex thread may have let a change through.
      const waits = codexWaits();
      if (waited && !waits) {
        threads.restart('codex');
        void look(['codex']).catch(() => {});
      }
      if (waits !== waited) changed();
      waited = waits;
    },
    providers,
    setup,
    signedIn: (kind) => found.get(kind)?.signedIn !== false,
    paused: (member) => projects.paused(member),
    project: (id) => projects.get(id),
    cacheMs: options.cacheMs,
    idleMs: options.idleMs,
    tickMs: options.tickMs,
    quietMs: options.quietMs,
    maxTurnsAlone: () => settings().maxTurnsAlone,
    continueAfterLimit: () => settings().continueAfterLimit,
    titleModel: () => settings().titleModel ?? null,
    titleMs: options.titleMs,
    onStopped: (thread, outcome, to) => tools.report(thread, outcome, to),
    onTurnStarted: (thread, turn, itemId, deliveryId) =>
      channels.onAgentTurnStarted(thread, turn, itemId, deliveryId),
    onTurnCompleted: (thread, turn, reply) =>
      channels.onAgentTurnCompleted(thread, turn, reply),
    onTurnEnded: (thread, turn, outcome) =>
      channels.onAgentTurnEnded(thread, turn, outcome),
    onQueuedRemoved: (thread, itemId, deliveryId) =>
      channels.onAgentQueuedRemoved(thread, itemId, deliveryId),
    onRemoved: (thread, to) => tools.removed(thread, to),
    onSettled: (id) => {
      forwards.closeForThread(id);
      void elastic.destroyOnSettle(id);
    },
    grantTools: (id) => ({
      url: `http://127.0.0.1:${port}/mcp`,
      token: auth.grantSession(id),
    }),
    revokeTools: (id) => auth.revokeSession(id),
  });
  const life = createFeed({
    threads: () => threads.list(),
    items: (id) => db.items(id),
    search: (...args) => db.searchIn(...args),
  });
  const updates = createUpdates({
    home,
    allowed: options.updates?.allowed ?? false,
    version: packageJson.version,
    thread: (id) => threads.find(id) ?? undefined,
    send: (id, text) => threads.send(id, { text }, SENDER),
    note: (id, text) => threads.notice(id, text),
    launch: options.updates?.launch,
    log,
  });
  const channels: Channels = createChannels({
    db,
    projects,
    threads,
    peers,
    files,
    machine,
    refOf,
    publish: (ev) => api.publish(ev),
    maxTurnsAlone: () => settings().maxTurnsAlone,
    log,
  });
  const forwards = createForwards({
    hasThread: (id) => Boolean(threads.find(id)),
    isRemote: (id) => Boolean(threads.find(id)?.elastic),
    attachRemote: (forward, ws) =>
      elastic.attachForwardWs(forward.threadId, forward.port, ws),
    servicePort: () => port,
    onChange: (list) => api.publish({ type: 'forwards', forwards: list }),
    log,
  });
  closeThreadForwards = (id) => forwards.closeForThread(id);
  hasActiveForwards = (machineId, threadId) =>
    forwards
      .list()
      .some((f) =>
        threadId
          ? f.threadId === threadId
          : threads.find(f.threadId)?.elastic?.machineId === machineId
      );
  const tools = createTools({
    updates,
    threads,
    peers,
    machine,
    refOf,
    log,
    event,
    shortcuts: {
      get: () => settings().shortcuts ?? null,
      set: (shortcuts) => changeSettings({ shortcuts }),
    },
    projects,
    channels,
    files,
    elastic,
    forwards,
    search: (words) => {
      threads.flush();
      return db.search(words);
    },
  });
  const usage = createUsage({
    home,
    kinds: adapters.map((a) => a.kind),
    setup: (kind) => providers.setup(kind),
    homeOf: options.homeOf,
    read: options.readHistory,
    priceList: options.priceList,
    log,
  });
  /** Another account or another version: it counts from the next start. */
  const startAgain = async (kind: AgentKind) => {
    starts.set(kind, (starts.get(kind) ?? 0) + 1);
    threads.restart(kind);
    await look([kind]);
  };
  const signIns = createSignIns({
    adapters,
    get machine() {
      return machineName;
    },
    setup: (kind) => providers.setup(kind),
    onAccount: async (kind) => {
      await startAgain(kind);
      return found.get(kind)?.signedIn ?? false;
    },
    openMs: options.signInMs,
  });
  const programs = createPrograms({
    sources: options.sources ?? {},
    get machine() {
      return machineName;
    },
    setup: (kind) => providers.setup(kind),
    working: (kind) => threads.working(kind),
    version: (kind) => found.get(kind)?.version ?? null,
    keepMs: options.keepMs,
    onInstalled: startAgain,
    onChange: () => changed(),
    log,
    event,
  });
  const meter = options.meter ?? createMeter();
  const short = watchShort({
    check: meter.check,
    onChange: () => changed(),
    everyMs: options.watchMs,
  });
  const callers = new WeakMap<Socket, Promise<Calling>>();
  const terminals = createTerminals({
    machine: () => machineName,
    folderOf: (threadId) => threads.find(threadId)?.folder ?? null,
    log,
  });

  const api = createApi({
    calling: (socket) => {
      // A connection that stays open has the same process at its other end.
      let who = callers.get(socket);
      if (!who)
        callers.set(
          socket,
          (who = callingOn(socket, () => threads.programs()))
        );
      return who;
    },
    db,
    auth,
    home,
    projects,
    channels,
    files,
    threads,
    machine,
    agent: (kind) => {
      const info = found.get(kind);
      return info && providers.withOwn(info);
    },
    refreshMachine,
    changeSettings,
    rename,
    providers,
    signIns,
    programs,
    usage,
    resources: createResources({
      measure: meter.measure,
      programs: threads.programs,
    }),
    tools,
    terminals,
    forwards,
    elastic,
    peers,
    peerInfo,
    log,
    event,
    diagnostics: () =>
      diagnosticsOf({
        home,
        db,
        threads,
        machine,
        events: events.list,
        startedAt,
      }),
    logLines: (count) => lastLines(logPath(home), count),
    goneMs: options.goneMs,
  });

  events.start();
  threads.recover();
  channels.recover();
  port = await api.listen(options.port, socketFile(home));
  await threads.afterRestart();
  void elastic
    .reconcileOnStart()
    .catch((error) => log(`elastic reconcile failed: ${message(error)}`));

  const probe = () =>
    refreshMachine()
      .then(() => void peers.refresh())
      .catch((error) => log(`probe failed: ${error}`));
  const firstProbe = probe();
  const timer = setInterval(probe, PROBE_MS);
  // An update that was asked for before a restart, or that has ended.
  void updates.tick();
  const updating = setInterval(
    () => void updates.tick(),
    options.updates?.everyMs ?? 2_000
  );

  return {
    port,
    threads,
    auth,
    peers,
    db,
    channels,
    tools,
    elastic,
    ready: firstProbe,
    events: events.list,
    close: async () => {
      events.stop();
      clearInterval(timer);
      clearInterval(updating);
      peers.close();
      usage.close();
      signIns.close();
      programs.close();
      short.close();
      terminals.closeAll();
      forwards.closeAll();
      await threads.close();
      await elastic.close();
      await api.close();
      db.close();
    },
  };
}

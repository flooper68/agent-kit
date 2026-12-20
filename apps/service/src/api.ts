import { chmodSync, createReadStream, rmSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { gzipSync } from 'node:zlib';
import { WebSocket, WebSocketServer } from 'ws';
import {
  ALIVE_MS,
  PROTOCOL_VERSION,
  WS_PROTOCOL,
  type AgentInfo,
  type AgentKind,
  type CreatePortForward,
  type CreateTerminal,
  type Device,
  type Machine,
  type McpAppBridgeRequest,
  type NewSchedule,
  type Pair,
  type Paired,
  type RequestAnswer,
  type Resources,
  type SendMessage,
  type ServerEvent,
  type Settings,
  type StartThread,
  type StopThread,
  type ThreadChange,
  type Variable,
  type AskUsage,
  type Diagnostics,
  findIn,
} from '@agent-kit/protocol';
import type { Auth } from './auth.ts';
import type { Calling } from './caller.ts';
import type { Channels } from './channels.ts';
import type { Db } from './db.ts';
import {
  checkChoices,
  readAnswer,
  readChange,
  readMessage,
  readStart,
  readStop,
} from './check.ts';
import { readProject, type Projects } from './projects.ts';
import { shorten, UserError } from './common.ts';
import type {
  ElasticController,
  ElasticMachineInput,
} from './elastic/controller.ts';
import type { Events } from './events.ts';
import type { Files } from './files.ts';
import type { Forwards } from './forwards.ts';
import {
  listFolders,
  makeFolder,
  openFile,
  searchWorkspace,
} from './folders.ts';
import type { PeerInfo, PeerMessage, Peers } from './peers.ts';
import type { Programs } from './programs.ts';
import type { Providers } from './providers.ts';
import type { SignIns } from './signins.ts';
import type { Usage } from './usage/index.ts';
import type { Terminals } from './terminals.ts';
import type { Threads } from './threads.ts';
import type { OutsideCall, PeerCall, Tools } from './tools.ts';

const MAX_JSON = 2_000_000;
/** An app that lost its connection for this long is gone. */
const GONE_MS = 10_000;
/** Lines for one search on the page of an agent. */
const HISTORY_HITS = 50;

export interface ApiDeps {
  db: Db;
  projects: Projects;
  channels: Channels;
  auth: Auth;
  home: string;
  files: Files;
  threads: Threads;
  machine: () => Machine;
  /** An agent with all its models, also those that the owner hides. */
  agent: (kind: AgentKind) => AgentInfo | undefined;
  refreshMachine: () => Promise<Machine>;
  changeSettings: (change: Partial<Settings>) => Machine;
  rename: (name: string) => Promise<Machine>;
  providers: Providers;
  signIns: SignIns;
  programs: Programs;
  usage: Usage;
  resources: () => Promise<Resources>;
  tools: Tools;
  terminals: Terminals;
  forwards: Forwards;
  elastic?: ElasticController;
  peers: Peers;
  peerInfo: () => PeerInfo;
  log: (line: string) => void;
  event: Events['event'];
  /** Facts that may be passed on, and the last lines of the log. */
  diagnostics: () => Diagnostics;
  logLines: (count: number) => string[];
  goneMs?: number;
  /** Who is at the other end of a connection to the socket. */
  calling: (socket: Socket) => Promise<Calling>;
}

/** On the socket, these ask who calls: a thread gets none of them but `POST outside`. */
const ASKS_WHO = new Set([
  'GET token',
  'POST outside',
  'POST pairing',
  'GET devices',
  'DELETE devices/:id',
  'POST peers',
  'DELETE peers/:id',
]);

/**
 * All that the socket answers: what the command `agent-kit` needs, and the
 * token with which the app on this computer asks for the rest. Agents can use
 * the command too, so what decides about threads and settings is not here.
 */
const ON_SOCKET = new Set([
  'GET token',
  'GET machine',
  'GET threads',
  'POST outside',
  'POST pairing',
  'GET devices',
  'DELETE devices/:id',
  'POST peers',
  'DELETE peers/:id',
]);

/** `/api/v1/threads/t_1/items` is `['threads', 't_1', 'items']`. */
const partsOf = (url: URL) =>
  url.pathname
    .slice('/api/v1/'.length)
    .split('/')
    .map((part) => {
      try {
        return decodeURIComponent(part);
      } catch {
        throw new UserError('The address has a broken % sign.', 400);
      }
    });
/** The same as `GET threads/:id/items`. */
const keyOf = (method: string, [resource, id, action, part]: string[]) =>
  `${method} ${[resource, id && ':id', action, part && ':part'].filter(Boolean).join('/')}`;

const parseIntQuery = (raw: string | null, what: string) => {
  if (raw === null) return undefined;
  const trimmed = raw.trim();
  if (!/^-?\d+$/.test(trimmed))
    throw new UserError(`"${what}" must be a whole number.`, 400);
  const n = Number(trimmed);
  if (!Number.isSafeInteger(n))
    throw new UserError(`"${what}" must be a valid integer.`, 400);
  return n;
};

const bearer = (req: IncomingMessage) =>
  req.headers.authorization?.match(/^Bearer (\S+)$/)?.[1] ?? null;

export async function readBody(req: IncomingMessage, limit = MAX_JSON) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw new UserError('That is too large.', 413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function readJson<T>(req: IncomingMessage): Promise<T> {
  const body = await readBody(req);
  try {
    const value: unknown = JSON.parse(body.toString('utf8') || '{}');
    if (typeof value === 'object' && value && !Array.isArray(value))
      return value as T;
  } catch {
    // Reported below.
  }
  throw new UserError('The request body is not a JSON object.');
}

/** Larger answers go packed to whoever can unpack them: long threads. */
const PACK_FROM = 64_000;

export const sendJson = (
  res: ServerResponse,
  status: number,
  value: unknown,
  req?: IncomingMessage
) => {
  const body = JSON.stringify(value);
  if (
    body.length >= PACK_FROM &&
    /\bgzip\b/.test(String(req?.headers['accept-encoding'] ?? ''))
  ) {
    res.writeHead(status, {
      'content-type': 'application/json',
      'content-encoding': 'gzip',
      vary: 'accept-encoding',
    });
    return void res.end(gzipSync(body, { level: 1 }));
  }
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(body);
};

export function createApi(deps: ApiDeps) {
  const { files, threads, auth, db, peers } = deps;
  const clients = new Map<WebSocket, string>();
  /** Who calls, for a request on the socket that asked it. */
  const calls = new WeakMap<IncomingMessage, Calling>();
  /** The service stops, and its data with it. */
  let closing = false;

  const publish = (event: ServerEvent) => {
    const data = JSON.stringify(event);
    for (const socket of clients.keys())
      if (socket.readyState === WebSocket.OPEN) socket.send(data);
  };

  const elasticTerminalThreads = new Map<string, string>();
  const elasticTerminalSockets = new Set<{
    ws: WebSocket;
    deviceId: string;
    threadId: string;
    termId: string;
  }>();

  const routeElastic = async (
    req: IncomingMessage,
    url: URL,
    parts: string[]
  ): Promise<unknown> => {
    const elastic = deps.elastic;
    if (!elastic)
      throw new UserError('Elastic machines are not enabled here.', 404);
    if (parts.length > 4)
      throw new UserError('There is nothing at this address.', 404);
    const method = req.method ?? 'GET';
    const [, section, itemId, sub] = parts;

    if (method === 'GET' && section === 'drivers' && !itemId) {
      return {
        drivers: await elastic.drivers(url.searchParams.has('refresh')),
      };
    }
    if (method === 'GET' && section === 'machines' && !itemId) {
      return { machines: elastic.list() };
    }
    if (method === 'POST' && section === 'machines' && !itemId) {
      return elastic.create(await readJson<ElasticMachineInput>(req));
    }
    if (method === 'GET' && section === 'machines' && itemId && !sub) {
      const found = elastic.get(itemId);
      if (!found) throw new UserError('Elastic machine not found.', 404);
      return found;
    }
    if (method === 'PATCH' && section === 'machines' && itemId && !sub) {
      return elastic.update(
        itemId,
        await readJson<Partial<ElasticMachineInput>>(req)
      );
    }
    if (method === 'DELETE' && section === 'machines' && itemId && !sub) {
      await elastic.remove(itemId);
      return { ok: true };
    }
    if (
      method === 'POST' &&
      section === 'machines' &&
      itemId &&
      sub === 'build'
    ) {
      return elastic.buildImage(itemId);
    }
    if (
      method === 'POST' &&
      section === 'machines' &&
      itemId &&
      sub === 'probe'
    ) {
      return elastic.probeMachine(itemId);
    }
    if (
      method === 'POST' &&
      section === 'machines' &&
      itemId &&
      sub === 'sleep'
    ) {
      return { instance: await elastic.sleepMachine(itemId, { manual: true }) };
    }
    if (
      method === 'POST' &&
      section === 'machines' &&
      itemId &&
      sub === 'wake'
    ) {
      return { instance: await elastic.wakeMachine(itemId) };
    }
    if (
      method === 'GET' &&
      section === 'machines' &&
      itemId &&
      sub === 'folders'
    ) {
      return elastic.listFolders(itemId, url.searchParams.get('path'));
    }
    if (
      method === 'POST' &&
      section === 'machines' &&
      itemId &&
      sub === 'folders'
    ) {
      return elastic.makeFolder(
        itemId,
        await readJson<{ path?: string; parent?: string; name?: string }>(req)
      );
    }
    if (
      method === 'GET' &&
      section === 'machines' &&
      itemId &&
      sub === 'audit'
    ) {
      const since = parseIntQuery(url.searchParams.get('since'), 'since') ?? 0;
      const limit =
        parseIntQuery(url.searchParams.get('limit'), 'limit') ?? 200;
      return { entries: await elastic.audit(itemId, since, limit) };
    }
    if (
      method === 'GET' &&
      section === 'machines' &&
      itemId &&
      sub === 'usage'
    ) {
      const since = parseIntQuery(url.searchParams.get('since'), 'since') ?? 0;
      const limit =
        parseIntQuery(url.searchParams.get('limit'), 'limit') ?? 100;
      return elastic.usage(itemId, since, limit);
    }
    if (method === 'GET' && section === 'instances' && !itemId) {
      return {
        instances: elastic.instances(
          url.searchParams.get('machine') ?? undefined
        ),
      };
    }
    if (method === 'DELETE' && section === 'instances' && itemId && !sub) {
      await elastic.destroyInstance(itemId);
      return { ok: true };
    }
    if (
      method === 'GET' &&
      section === 'instances' &&
      itemId &&
      sub === 'logs'
    ) {
      const tail = parseIntQuery(url.searchParams.get('tail'), 'tail') ?? 200;
      return { logs: await elastic.logs(itemId, tail) };
    }
    throw new UserError('There is nothing at this address.', 404);
  };

  const route = async (
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    device: Device,
    local: boolean
  ): Promise<unknown> => {
    const parts = partsOf(url);
    if (parts[0] === 'elastic') return routeElastic(req, url, parts);
    const [, id, , part] = parts;
    const after = Number(url.searchParams.get('after')) || 0;
    switch (keyOf(req.method ?? 'GET', parts)) {
      case 'POST usage':
        return deps.usage.report(await readJson<AskUsage>(req));
      case 'GET resources':
        return deps.resources();
      // Only an app: the socket and other machines never get here.
      case 'GET diagnostics':
        return deps.diagnostics();
      case 'GET log': {
        const count = Number(url.searchParams.get('lines')) || 200;
        return { lines: deps.logLines(Math.min(Math.max(count, 1), 2000)) };
      }
      case 'GET machine': {
        const machine = url.searchParams.has('refresh')
          ? await deps.refreshMachine()
          : deps.machine();
        return local ? { ...machine, short: undefined } : machine;
      }
      case 'PATCH machine': {
        const { name, ...change } = await readJson<
          Partial<Settings> & { name?: string }
        >(req);
        if (name !== undefined) return deps.rename(String(name));
        return deps.changeSettings(change);
      }
      /** The settings of another machine, sent by the app. */
      case 'POST providers':
        deps.providers.replace(await readJson(req));
        return deps.machine();
      case 'PATCH providers/:id':
        deps.providers.change(id!, await readJson(req));
        return deps.machine();
      case 'POST providers/:id/variables':
        deps.providers.setVariable(
          id as AgentKind,
          await readJson<Variable>(req)
        );
        return deps.machine();
      case 'DELETE providers/:id/variables/:part':
        deps.providers.removeVariable(id as AgentKind, part!);
        return deps.machine();
      case 'POST providers/:id/key':
        deps.providers.setKey(
          id as AgentKind,
          (await readJson<{ value?: unknown }>(req)).value
        );
        return deps.machine();
      case 'DELETE providers/:id/key':
        deps.providers.setKey(id as AgentKind, null);
        return deps.machine();
      case 'POST providers/:id/signin':
        return deps.signIns.start(
          id as AgentKind,
          device.id,
          (await readJson<{ replace?: unknown }>(req)).replace === true
        );
      case 'GET providers/:id/signin/:part':
        return deps.signIns.get(id as AgentKind, part!);
      case 'POST providers/:id/signin/:part':
        return deps.signIns.finish(
          id as AgentKind,
          part!,
          (await readJson<{ code?: unknown }>(req)).code
        );
      case 'DELETE providers/:id/signin/:part':
        return deps.signIns.cancel(id as AgentKind, part!);
      case 'DELETE providers/:id/account':
        await deps.signIns.signOut(id as AgentKind);
        return deps.machine();
      /** Installs the program, or updates it. */
      case 'POST providers/:id/program':
        deps.programs.start(id as AgentKind);
        return deps.machine();
      case 'DELETE providers/:id/program':
        deps.programs.cancel(id as AgentKind);
        return deps.machine();
      case 'GET folders':
        return listFolders(
          url.searchParams.get('path'),
          deps.machine().name,
          deps.home
        );
      case 'GET workspace': {
        const threadParam = url.searchParams.get('thread');
        if (threadParam && deps.elastic && threads.find(threadParam)?.elastic) {
          return deps.elastic.searchWorkspace(
            threadParam,
            url.searchParams.get('q') ?? ''
          );
        }
        const rawLimit = Number(url.searchParams.get('limit') ?? '30');
        return searchWorkspace(
          url.searchParams.get('path'),
          url.searchParams.get('q') ?? '',
          deps.machine().name,
          deps.home,
          Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 30
        );
      }
      case 'POST folders':
        return makeFolder(
          (await readJson<{ path?: unknown }>(req)).path,
          deps.machine().name,
          deps.home
        );
      case 'GET threads':
        return { threads: threads.list(), seq: db.seq() };
      case 'GET terminals': {
        const threadParam = url.searchParams.get('thread') ?? undefined;
        if (threadParam && deps.elastic && threads.find(threadParam)?.elastic) {
          const list = await deps.elastic.listTerminals(threadParam);
          for (const t of list) elasticTerminalThreads.set(t.id, threadParam);
          return { terminals: list };
        }
        return {
          terminals: deps.terminals.list(
            threadParam,
            url.searchParams.get('folder') ?? undefined
          ),
        };
      }
      case 'POST terminals': {
        const body = await readJson<CreateTerminal>(req);
        if (body.thread && deps.elastic && threads.find(body.thread)?.elastic) {
          const info = await deps.elastic.createTerminal(body.thread, body);
          elasticTerminalThreads.set(info.id, body.thread);
          return info;
        }
        return deps.terminals.create(body);
      }
      case 'POST terminals/:id/clear':
        if (elasticTerminalThreads.has(id!)) return {};
        deps.terminals.clear(id!);
        return {};
      case 'DELETE terminals/:id': {
        const elasticThread = elasticTerminalThreads.get(id!);
        if (elasticThread && deps.elastic) {
          elasticTerminalThreads.delete(id!);
          await deps.elastic.closeTerminal(elasticThread, id!);
          return {};
        }
        deps.terminals.close(id!);
        return {};
      }
      case 'GET forwards':
        return {
          forwards: deps.forwards.list(
            url.searchParams.get('thread') ?? undefined
          ),
        };
      case 'POST forwards':
        return deps.forwards.create(await readJson<CreatePortForward>(req));
      case 'DELETE forwards/:id':
        deps.forwards.close(id!);
        return {};
      case 'POST threads': {
        const input = deps.projects.forStart(
          readStart(await readJson<StartThread>(req))
        );
        if (!input.elasticMachine) {
          checkChoices(deps.agent(input.agent), input);
        }
        return threads.start(input);
      }
      case 'PUT projects/:id': {
        const before = deps.projects.get(id!);
        const saved = await deps.projects.put(
          readProject(await readJson(req), id!)
        );
        const kept = new Set((saved.channels ?? []).map((c) => c.id));
        for (const ch of before?.channels ?? []) {
          if (!kept.has(ch.id)) deps.channels.removeChannel(ch.id);
        }
        return saved;
      }
      case 'DELETE projects/:id':
        deps.projects.remove(id!);
        deps.channels.removeProject(id!);
        return {};
      case 'GET channels/:id/messages':
        return { messages: deps.channels.list(id!) };
      case 'GET channels/:id/history': {
        return deps.channels.history(id!, {
          before: parseIntQuery(url.searchParams.get('before'), 'before'),
          limit: parseIntQuery(url.searchParams.get('limit'), 'limit'),
        });
      }
      case 'GET channels/:id/topics/:part': {
        return deps.channels.topicRead(id!, part!, {
          limit: parseIntQuery(url.searchParams.get('limit'), 'limit'),
        });
      }
      case 'POST channels/:id/messages':
        return deps.channels.post(id!, await readJson(req));
      case 'POST channels/:id/sync': {
        const body = await readJson<{ messages: unknown }>(req);
        return deps.channels.sync(id!, body.messages);
      }
      case 'POST channel-messages/:id/reactions':
        return deps.channels.react(id!, await readJson(req));
      case 'GET projects/:id/history':
        return deps.projects.history(id!);
      case 'GET projects/:id/notes':
        return deps.projects.notes(id!, {
          includeRemoved: url.searchParams.get('all') === '1',
        });
      case 'POST projects/:id/notes': {
        const body = await readJson<{
          id?: unknown;
          text?: unknown;
          at?: unknown;
        }>(req);
        return deps.projects.addNote(id!, {
          id: typeof body.id === 'string' ? body.id : undefined,
          text: body.text as string,
          by: 'owner',
          byName: 'Owner',
          at: typeof body.at === 'number' ? body.at : undefined,
        });
      }
      case 'POST projects/:id/notes/:part': {
        if (part !== 'sync')
          throw new UserError('There is nothing at this address.', 404);
        const body = await readJson<{ notes: unknown }>(req);
        return deps.projects.syncNotes(id!, body.notes);
      }
      case 'DELETE projects/:id/notes/:part':
        return deps.projects.removeNote(id!, part!, 'owner');
      case 'GET projects/:id/context-budget':
        return deps.projects.contextBudget(
          id!,
          url.searchParams.get('member') ?? undefined,
          url.searchParams.get('channel') ?? undefined
        );
      case 'GET projects/:id/activity': {
        threads.flush();
        const kindRaw = url.searchParams.get('kind') ?? 'all';
        const kind = (
          ['all', 'messages', 'work', 'notes', 'changes'].includes(kindRaw)
            ? kindRaw
            : 'all'
        ) as 'all' | 'messages' | 'work' | 'notes' | 'changes';
        return deps.projects.activity(id!, {
          kind,
          before: parseIntQuery(url.searchParams.get('before'), 'before'),
          limit: parseIntQuery(url.searchParams.get('limit'), 'limit'),
        });
      }
      case 'GET projects/:id/search': {
        threads.flush();
        return deps.projects.searchProject(
          id!,
          url.searchParams.get('q') ?? '',
          {
            channel: url.searchParams.get('channel') ?? undefined,
            limit: parseIntQuery(url.searchParams.get('limit'), 'limit'),
          }
        );
      }
      case 'GET projects/:id/topics': {
        return {
          topics: deps.channels.topicList(
            id!,
            url.searchParams.get('channel') ?? undefined,
            { limit: parseIntQuery(url.searchParams.get('limit'), 'limit') }
          ),
        };
      }
      case 'GET projects/:id/lately': {
        const before = url.searchParams.get('before');
        return deps.projects.lately(id!, before ? Number(before) : undefined);
      }
      case 'GET projects/:id/channels/:part': {
        const before = url.searchParams.get('before');
        return deps.projects.channelFeed(
          id!,
          part!,
          before ? Number(before) : undefined
        );
      }
      case 'GET members/:id/feed': {
        const before = url.searchParams.get('before');
        return deps.projects.feed(id!, before ? Number(before) : undefined);
      }
      case 'GET members/:id/search':
        threads.flush();
        return deps.projects.search(id!, url.searchParams.get('q') ?? '', {
          limit: HISTORY_HITS,
        });
      case 'GET members/:id/summary':
        return deps.projects.summary(id!);
      case 'PUT members/:id/summary': {
        const { text } = await readJson<{ text?: unknown }>(req);
        if (typeof text !== 'string')
          throw new UserError('"text" must be a text.');
        deps.projects.writeSummary(id!, text, 'owner');
        return deps.projects.summary(id!);
      }
      case 'GET threads/:id':
        return threads.get(id!);
      case 'PATCH threads/:id': {
        const input = readChange(await readJson<ThreadChange>(req));
        const thread = threads.get(id!);
        if (!thread.elastic) {
          // Another agent starts with its own model, at the same permission.
          if (input.agent && input.agent !== thread.agent)
            checkChoices(deps.agent(input.agent), {
              ...input,
              model: input.model ?? null,
              permission: input.permission ?? thread.permission,
            });
          else checkChoices(deps.agent(thread.agent), input, thread);
        }
        return input.withParent
          ? threads.lower(id!, input.permission)
          : threads.change(id!, input);
      }
      case 'DELETE threads/:id':
        deps.terminals.closeForThread(id!);
        deps.forwards.closeForThread(id!);
        for (const entry of elasticTerminalSockets) {
          if (entry.threadId === id) {
            entry.ws.terminate();
            elasticTerminalSockets.delete(entry);
          }
        }
        for (const [termId, threadId] of elasticTerminalThreads) {
          if (threadId === id) elasticTerminalThreads.delete(termId);
        }
        await threads.remove(id!);
        return {};
      case 'GET threads/:id/items': {
        const list = threads.items(id!, after);
        return {
          items: url.searchParams.has('short') ? list.map(shorten) : list,
          seq: db.seq(),
        };
      }
      case 'GET threads/:id/find':
        return findIn(threads.items(id!, 0), url.searchParams.get('q') ?? '');
      case 'GET threads/:id/items/:part': {
        const whole = threads.items(id!, 0).find((item) => item.id === part);
        if (!whole) throw new UserError('This step is not there.', 404);
        return whole;
      }
      case 'GET threads/:id/mcp-app/:part':
        return threads.mcpAppResource(
          id!,
          part!,
          url.searchParams.get('uri') ?? undefined
        );
      case 'POST threads/:id/mcp-app/:part':
        return threads.mcpAppBridge(
          id!,
          part!,
          await readJson<McpAppBridgeRequest>(req)
        );
      case 'GET threads/:id/context':
        return threads.context(id!);
      case 'GET threads/:id/commands': {
        const agent = threads.get(id!).agent;
        return (
          threads.commands(id!) ??
          deps.machine().agents.find((a) => a.kind === agent)?.commands ??
          []
        );
      }
      case 'POST threads/:id/messages':
        return {
          delivery: await threads.send(
            id!,
            readMessage(await readJson<SendMessage>(req)),
            { kind: 'person' }
          ),
        };
      /** The person has read what an agent only told. */
      case 'DELETE threads/:id/ask':
        return threads.clearAsk(id!);
      /** The message as it was, to write it again. */
      case 'DELETE threads/:id/queue/:part':
        return threads.unqueue(id!, part!);
      /** A message that waits is sent now. */
      case 'POST threads/:id/queue/:part':
        return { delivery: await threads.sendNow(id!, part!) };
      case 'POST threads/:id/restart':
        return threads.restartAgent(id!);
      case 'POST threads/:id/stop': {
        const { children, withParent, background } = readStop(
          await readJson<StopThread>(req)
        );
        if (background) return { stopped: await threads.endTasks(id!) };
        const by = (withParent && threads.parentOf(id!)) || {
          kind: 'person' as const,
        };
        return { stopped: await threads.stop(id!, by, children) };
      }
      case 'POST threads/:id/continue':
        threads.continue(id!);
        return {};
      case 'POST threads/:id/schedules':
        return threads.schedule(id!, await readJson<NewSchedule>(req));
      case 'DELETE threads/:id/schedules/:part':
        return threads.unschedule(id!, part!);
      case 'GET search':
        threads.flush();
        return db.search(url.searchParams.get('q') ?? '');
      case 'POST threads/:id/requests/:part':
        await threads.answer(
          id!,
          part!,
          readAnswer(await readJson<RequestAnswer>(req))
        );
        return {};
      /** Other programs on this computer, through the command `agent-kit`. */
      case 'POST outside':
        return {
          answer: await deps.tools.handleOutside(
            await readJson<OutsideCall>(req),
            // Over the network the token says who calls.
            calls.get(req) ??
              (local
                ? { kind: 'unknown', why: 'it was not asked' }
                : { kind: 'person' })
          ),
        };
      case 'POST pairing':
        return auth.newCode();
      /** This app will not come back. */
      case 'DELETE device':
        auth.revoke(device.id);
        return {};
      case 'GET devices': {
        const open = new Set(clients.values());
        return {
          devices: auth.devices().map((each) => ({
            ...each,
            connected: each.kind === 'app' ? open.has(each.id) : undefined,
            current: each.id === device.id,
          })),
        };
      }
      case 'DELETE devices/:id':
        peers.dropDevice(id!);
        auth.revoke(id!);
        return {};
      case 'POST peers': {
        const { address, code } =
          await readJson<Record<'address' | 'code', string>>(req);
        return { name: await peers.add(String(address), String(code)) };
      }
      case 'DELETE peers/:id':
        await peers.remove(id!);
        return {};
      case 'POST files':
        return files.store(req);
      case 'GET threads/:id/file': {
        const thread = threads.get(id!);
        const requestedPath = url.searchParams.get('path') ?? '';
        if (thread.elastic) {
          if (!deps.elastic)
            throw new UserError('Elastic file access is unavailable.', 501);
          const { data } = await deps.elastic.fetchGuestFile(
            id!,
            requestedPath,
            thread.folder
          );
          return sendFile(res, Readable.from([data]), data.byteLength);
        }
        const { file, size } = await openFile(
          requestedPath,
          thread.folder,
          deps.machine().name
        );
        // It may grow meanwhile, and was promised with this length.
        const content = file.createReadStream({ end: Math.max(0, size - 1) });
        return sendFile(res, content, size);
      }
      case 'GET files/:id':
        return download(res, id!);
      default:
        throw new UserError('There is nothing at this address.', 404);
    }
  };

  /** All that another machine can do here. */
  const peerRoute = async (
    req: IncomingMessage,
    path: string,
    device: Device
  ): Promise<unknown> => {
    const version = Number(req.headers['x-agent-kit-protocol']);
    if (version !== PROTOCOL_VERSION)
      throw new UserError(
        `${deps.machine().name} and ${device.name} run different versions of Agent Kit. Update the older one.`,
        409
      );
    // The token says which machine it is. It may have another name now.
    const called = req.headers['x-agent-kit-machine'];
    if (typeof called === 'string') peers.renamed(device.id, called);
    const name = peers.nameOf(device.id);
    if (name) peers.awake(name);
    switch (`${req.method} ${path}`) {
      case 'GET peer':
        return deps.peerInfo();
      case 'DELETE peer':
        peers.dropDevice(device.id);
        return {};
    }
    if (!name) throw new UserError('This machine is not connected yet.', 403);
    switch (`${req.method} ${path}`) {
      case 'POST peer/tool':
        return deps.tools.callFrom(name, await readJson<PeerCall>(req));
      case 'POST peer/message':
        await deps.tools.receive(name, await readJson<PeerMessage>(req));
        return {};
      case 'POST peer/channel-message': {
        const body = await readJson<
          { channelId: string } & Record<string, unknown>
        >(req);
        return deps.channels.postFromPeer(name, body.channelId, body as never);
      }
      default:
        throw new UserError('There is nothing at this address.', 404);
    }
  };

  const pair = async (req: IncomingMessage): Promise<Paired> => {
    const body = await readJson<Pair>(req);
    auth.useCode(body.code);
    const name = String(body.name ?? '');
    const token = body.machine
      ? await peers.accept({ ...body, name })
      : auth.addDevice(name, 'app').token;
    return { token, machine: deps.machine().name };
  };

  const download = async (res: ServerResponse, id: string) => {
    const file = files.find(id);
    if (!file) throw new UserError('There is no such file.', 404);
    const path = files.pathOf(file);
    const { size } = await stat(path);
    return sendFile(res, createReadStream(path), size, file.mimeType);
  };

  const sendFile = (
    res: ServerResponse,
    content: Readable,
    size: number,
    type = 'application/octet-stream'
  ) => {
    res.writeHead(200, {
      'content-type': type,
      'content-length': size,
      'x-content-type-options': 'nosniff',
    });
    // Who asked may be gone before the end. Then the file is closed too.
    return pipeline(content, res).catch(() => {});
  };

  /** Where agents reach other threads. Their tokens open nothing else. */
  const mcp = async (req: IncomingMessage, res: ServerResponse) => {
    const threadId = auth.sessionThread(bearer(req));
    if (!threadId) throw new UserError('A valid token is required.', 401);
    // There is no stream to open: every answer comes with its request.
    if (req.method !== 'POST')
      throw new UserError('Only POST works here.', 405);
    const answer = await deps.tools.handleThread(threadId, await readJson(req));
    if (answer) sendJson(res, 200, answer);
    else res.writeHead(202).end();
  };

  /** Somebody whose access was taken away, or who never had any. */
  const refused = (token: string | null) => {
    if (token) deps.event('access refused');
    return new UserError('A valid token is required.', 401);
  };

  const handle = async (
    req: IncomingMessage,
    res: ServerResponse,
    local = false
  ) => {
    // The app's own origin differs from the service's. The token is what protects.
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader(
      'access-control-allow-headers',
      'authorization, content-type, x-file-name'
    );
    res.setHeader('access-control-allow-methods', 'GET, POST, PATCH, DELETE');
    if (req.method === 'OPTIONS') return void res.writeHead(204).end();
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const key = keyOf(req.method ?? 'GET', partsOf(url));
      if (local && !ON_SOCKET.has(key))
        throw new UserError('Only the app can do this.', 403);
      if (local && ASKS_WHO.has(key)) {
        const who = await deps.calling(req.socket);
        if (who.kind === 'unknown')
          throw new UserError(
            `Agent Kit cannot tell who calls: ${who.why}. It answers only a person, or a thread as itself.`,
            403
          );
        if (who.kind === 'thread' && key !== 'POST outside')
          throw new UserError(
            'A thread cannot do this: only a person can, in a terminal or in the app.',
            403
          );
        calls.set(req, who);
      }
      if (url.pathname === '/mcp') return await mcp(req, res);
      if (!url.pathname.startsWith('/api/v1/'))
        throw new UserError('There is nothing at this address.', 404);
      const path = url.pathname.slice('/api/v1/'.length);
      const device = auth.device(local ? auth.localToken : bearer(req));
      let result: unknown;
      if (local && path === 'token') result = { token: auth.localToken };
      else if (path === 'pair' && req.method === 'POST')
        result = await pair(req);
      else if (!device) throw refused(bearer(req));
      else if (device.kind === 'machine')
        result = await peerRoute(req, path, device);
      else result = await route(req, res, url, device, local);
      if (!res.headersSent) sendJson(res, 200, result, req);
    } catch (error) {
      const known = error instanceof UserError;
      if (!known) {
        deps.log(
          `request failed: ${error instanceof Error ? error.stack : error}`
        );
        deps.event('request failed', { error });
      }
      if (res.headersSent) return void res.destroy();
      sendJson(res, known ? error.status : 500, {
        error: known
          ? error.message
          : 'The service had an error. `agent-kit logs` shows it.',
      });
    }
  };

  const server = createServer((req, res) => void handle(req, res));
  /** For the app and the command on this computer. Only this user can open it. */
  const local = createServer((req, res) => void handle(req, res, true));
  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: 1_000,
    handleProtocols: () => WS_PROTOCOL,
  });
  const terminalSockets = new WebSocketServer({
    noServer: true,
    maxPayload: 64 * 1024,
    handleProtocols: () => WS_PROTOCOL,
  });
  const forwardSockets = new WebSocketServer({
    noServer: true,
    maxPayload: 1024 * 1024,
    handleProtocols: () => WS_PROTOCOL,
  });

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    // Browsers cannot set headers on a WebSocket, and a token in the address ends up in logs.
    const token =
      bearer(req) ??
      String(req.headers['sec-websocket-protocol'] ?? '').match(
        /token\.([\w-]+)/
      )?.[1] ??
      null;
    const device = auth.device(token);
    if (!device) refused(token);
    const termMatch = url.pathname.match(/^\/api\/v1\/terminals\/([\w-]+)$/);
    if (termMatch && device?.kind === 'app') {
      const termId = termMatch[1]!;
      const elasticThread = elasticTerminalThreads.get(termId);
      if (elasticThread && deps.elastic) {
        terminalSockets.handleUpgrade(req, socket, head, (ws) => {
          const entry = {
            ws,
            deviceId: device.id,
            threadId: elasticThread,
            termId,
          };
          elasticTerminalSockets.add(entry);
          ws.once('close', () => elasticTerminalSockets.delete(entry));
          if (!deps.elastic!.attachTerminalWs(elasticThread, termId, ws)) {
            elasticTerminalSockets.delete(entry);
            ws.close(1011, 'Elastic instance is not running');
          }
        });
        return;
      }
      if (!deps.terminals.has(termId)) {
        socket.end('HTTP/1.1 404 Not Found\r\nconnection: close\r\n\r\n');
        return;
      }
      terminalSockets.handleUpgrade(req, socket, head, (ws) =>
        deps.terminals.attach(termId, ws, device.id)
      );
      return;
    }
    const fwdMatch = url.pathname.match(/^\/api\/v1\/forwards\/([\w-]+)$/);
    if (fwdMatch && device?.kind === 'app') {
      const fwdId = fwdMatch[1]!;
      if (!deps.forwards.has(fwdId)) {
        socket.end('HTTP/1.1 404 Not Found\r\nconnection: close\r\n\r\n');
        return;
      }
      forwardSockets.handleUpgrade(req, socket, head, (ws) =>
        deps.forwards.attach(fwdId, ws, device.id)
      );
      return;
    }
    if (url.pathname !== '/api/v1/events' || device?.kind !== 'app') {
      socket.end(
        `HTTP/1.1 ${device ? '404 Not Found' : '401 Unauthorized'}\r\nconnection: close\r\n\r\n`
      );
      return;
    }
    sockets.handleUpgrade(req, socket, head, (client) =>
      connect(client, device.id, url.searchParams.get('after'))
    );
  });

  const connect = (
    client: WebSocket,
    deviceId: string,
    after: string | null
  ) => {
    const send = (event: ServerEvent) => client.send(JSON.stringify(event));
    threads.flush();
    send({
      type: 'hello',
      protocol: PROTOCOL_VERSION,
      machine: deps.machine().name,
      seq: db.seq(),
    });
    send({ type: 'machine', machine: deps.machine() });
    send({ type: 'forwards', forwards: deps.forwards.list() });
    if (deps.elastic) {
      send({
        type: 'elastic_state',
        machines: deps.elastic.list(),
        instances: deps.elastic.instances(),
      });
    }
    if (after !== null) {
      const changes = db.changesAfter(Number(after) || 0);
      const events: Extract<ServerEvent, { seq: number }>[] = [
        ...changes.threads.map((thread) => ({
          type: 'thread' as const,
          seq: thread.seq,
          thread,
        })),
        ...changes.items.map((item) => ({
          type: 'item' as const,
          seq: item.seq,
          item,
        })),
        ...changes.deleted.map(({ id, seq }) => ({
          type: 'thread_deleted' as const,
          seq,
          id,
        })),
        ...changes.channelMessages.map(({ message, seq }) => ({
          type: 'channel_message' as const,
          seq,
          message,
        })),
        ...changes.projectNotes.map(({ note, seq }) => ({
          type: 'project_note' as const,
          seq,
          note,
        })),
      ];
      events.sort((a, b) => a.seq - b.seq).forEach(send);
    }
    clients.set(client, deviceId);
    deps.event('app connected');
    let alive = true;
    client.on('pong', () => (alive = true));
    client.on('error', () => client.terminate());
    const ping = setInterval(() => {
      if (!alive) return client.terminate();
      alive = false;
      client.ping();
    }, 15_000);
    const pulse = setInterval(() => send({ type: 'alive' }), ALIVE_MS);
    client.on('close', () => {
      clearInterval(ping);
      clearInterval(pulse);
      clients.delete(client);
      if (!closing) auth.seen(deviceId);
      setTimeout(() => {
        if (![...clients.values()].includes(deviceId))
          deps.signIns.leave(deviceId);
      }, deps.goneMs ?? GONE_MS).unref();
    });
  };

  return {
    publish,
    listen: async (port: number, socket: string) => {
      const start = (
        on: typeof server,
        ...where: [number, string] | [string]
      ) =>
        new Promise<void>((resolve, reject) => {
          on.once('error', reject);
          if (where.length === 2) on.listen(...where, resolve);
          else on.listen(...where, resolve);
        });
      // Only this computer can connect. Tailscale publishes the port to the others.
      await start(server, port, '127.0.0.1');
      rmSync(socket, { force: true });
      await start(local, socket);
      chmodSync(socket, 0o600);
      return (server.address() as AddressInfo).port;
    },
    /** A token was revoked. */
    disconnect: (deviceId: string) => {
      for (const [client, id] of clients)
        if (id === deviceId) client.terminate();
      for (const entry of elasticTerminalSockets) {
        if (entry.deviceId === deviceId) {
          entry.ws.terminate();
          elasticTerminalSockets.delete(entry);
        }
      }
      deps.terminals.disconnect(deviceId);
      deps.forwards.disconnect(deviceId);
    },
    close: async () => {
      closing = true;
      for (const client of clients.keys()) client.terminate();
      for (const entry of elasticTerminalSockets) {
        entry.ws.terminate();
        elasticTerminalSockets.delete(entry);
      }
      await Promise.all(
        [server, local].map((each) => {
          each.closeAllConnections();
          return new Promise((resolve) => each.close(resolve));
        })
      );
    },
  };
}

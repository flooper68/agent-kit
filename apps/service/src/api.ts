import { createReadStream } from 'node:fs';
import { stat, writeFile } from 'node:fs/promises';
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { join } from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import {
  PROTOCOL_VERSION,
  WS_PROTOCOL,
  type Machine,
  type RequestAnswer,
  type SendMessage,
  type ServerEvent,
  type Settings,
  type StartThread,
  type StopThread,
  type ThreadChange,
} from '@agent-kit/protocol';
import type { Auth } from './auth.ts';
import type { Db } from './db.ts';
import { newId, UserError } from './common.ts';
import type { Threads } from './threads.ts';
import type { Tools } from './tools.ts';

const MAX_JSON = 2_000_000;
const MAX_FILE = 25_000_000;

export interface ApiDeps {
  db: Db;
  auth: Auth;
  home: string;
  threads: Threads;
  machine: () => Machine;
  refreshMachine: () => Promise<Machine>;
  changeSettings: (change: Partial<Settings>) => Machine;
  tools: Tools;
  log: (line: string) => void;
}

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

export const sendJson = (
  res: ServerResponse,
  status: number,
  value: unknown
) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(value));
};

export function createApi(deps: ApiDeps) {
  const { threads, auth, db } = deps;
  const clients = new Map<WebSocket, string>();

  const publish = (event: ServerEvent) => {
    const data = JSON.stringify(event);
    for (const socket of clients.keys())
      if (socket.readyState === WebSocket.OPEN) socket.send(data);
  };

  const route = async (
    req: IncomingMessage,
    res: ServerResponse,
    url: URL
  ): Promise<unknown> => {
    const [resource, id, action, part] = url.pathname
      .slice('/api/v1/'.length)
      .split('/')
      .map(decodeURIComponent);
    const after = Number(url.searchParams.get('after')) || 0;
    const method = req.method ?? 'GET';
    const key = `${method} ${[resource, id && ':id', action, part && ':part'].filter(Boolean).join('/')}`;
    switch (key) {
      case 'GET machine':
        return url.searchParams.has('refresh')
          ? deps.refreshMachine()
          : deps.machine();
      case 'PATCH machine':
        return deps.changeSettings(await readJson<Partial<Settings>>(req));
      case 'GET threads':
        return { threads: threads.list(), seq: db.seq() };
      case 'POST threads':
        return threads.start(await readJson<StartThread>(req));
      case 'GET threads/:id':
        return threads.get(id!);
      case 'PATCH threads/:id':
        return threads.change(id!, await readJson<ThreadChange>(req));
      case 'DELETE threads/:id':
        await threads.remove(id!);
        return {};
      case 'GET threads/:id/items':
        return { items: threads.items(id!, after), seq: db.seq() };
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
          delivery: await threads.send(id!, await readJson<SendMessage>(req), {
            kind: 'person',
          }),
        };
      case 'POST threads/:id/stop':
        return {
          stopped: await threads.stop(
            id!,
            { kind: 'person' },
            (await readJson<StopThread>(req)).children
          ),
        };
      case 'POST threads/:id/continue':
        threads.continue(id!);
        return {};
      case 'POST threads/:id/requests/:part':
        await threads.answer(id!, part!, await readJson<RequestAnswer>(req));
        return {};
      case 'POST files':
        return upload(req);
      case 'GET files/:id':
        return download(res, id!);
      default:
        throw new UserError('There is nothing at this address.', 404);
    }
  };

  const upload = async (req: IncomingMessage) => {
    const body = await readBody(req, MAX_FILE);
    if (!body.length) throw new UserError('The file is empty.');
    const file = {
      id: newId('f', 16),
      name: decodeURIComponent(String(req.headers['x-file-name'] ?? 'file')),
      mimeType: req.headers['content-type'] ?? 'application/octet-stream',
      size: body.length,
    };
    if (!/^image\/(png|jpeg|gif|webp)$/.test(file.mimeType))
      throw new UserError('Only PNG, JPEG, GIF and WebP images can be sent.');
    await writeFile(join(deps.home, 'attachments', file.id), body, {
      mode: 0o600,
    });
    db.run(
      'INSERT INTO files VALUES (?, ?, ?, ?)',
      file.id,
      file.name,
      file.mimeType,
      file.size
    );
    return file;
  };

  const download = async (res: ServerResponse, id: string) => {
    const row = db.one('SELECT * FROM files WHERE id = ?', id);
    if (!row) throw new UserError('There is no such file.', 404);
    const path = join(deps.home, 'attachments', row.id as string);
    res.writeHead(200, {
      'content-type': row.mime_type as string,
      'content-length': (await stat(path)).size,
    });
    createReadStream(path).pipe(res);
  };

  /** Where agents reach other threads. Their tokens open nothing else. */
  const mcp = async (req: IncomingMessage, res: ServerResponse) => {
    const threadId = auth.sessionThread(bearer(req));
    if (!threadId) throw new UserError('A valid token is required.', 401);
    // There is no stream to open: every answer comes with its request.
    if (req.method !== 'POST')
      throw new UserError('Only POST works here.', 405);
    const answer = await deps.tools.handle(threadId, await readJson(req));
    if (answer) sendJson(res, 200, answer);
    else res.writeHead(202).end();
  };

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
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
      if (url.pathname === '/mcp') return await mcp(req, res);
      if (!url.pathname.startsWith('/api/v1/'))
        throw new UserError('There is nothing at this address.', 404);
      if (!auth.device(bearer(req)))
        throw new UserError('A valid token is required.', 401);
      const result = await route(req, res, url);
      if (!res.headersSent) sendJson(res, 200, result);
    } catch (error) {
      const known = error instanceof UserError;
      if (!known)
        deps.log(
          `request failed: ${error instanceof Error ? error.stack : error}`
        );
      if (res.headersSent) return void res.destroy();
      sendJson(res, known ? error.status : 500, {
        error: known
          ? error.message
          : 'The service had an error. `agent-kit logs` shows it.',
      });
    }
  };

  const server = createServer((req, res) => void handle(req, res));
  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: 1_000,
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
    if (url.pathname !== '/api/v1/events' || !device) {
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
      ];
      events.sort((a, b) => a.seq - b.seq).forEach(send);
    }
    clients.set(client, deviceId);
    let alive = true;
    client.on('pong', () => (alive = true));
    client.on('error', () => client.terminate());
    const ping = setInterval(() => {
      if (!alive) return client.terminate();
      alive = false;
      client.ping();
    }, 15_000);
    client.on('close', () => {
      clearInterval(ping);
      clients.delete(client);
    });
  };

  return {
    server,
    publish,
    close: async () => {
      for (const client of clients.keys()) client.terminate();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

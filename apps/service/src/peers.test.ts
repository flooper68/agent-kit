import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import {
  PROTOCOL_VERSION,
  toAddress,
  type Device,
  type Feed,
  type Item,
  type Member,
  type Machine,
  type PairingCode,
  type Paired,
  type PermissionLevel,
  type Thread,
} from '@agent-kit/protocol';
import { createFakeAdapter } from './adapters/fake.ts';
import { startService, type Service } from './service.ts';

// Two services on one computer, each the other one's peer.

type Fake = ReturnType<typeof createFakeAdapter>;
interface Box {
  name: string;
  home: string;
  port: number;
  fake: Fake;
  service: Service;
}
let boxes: Box[] = [];

const boot = async (name: string, home: string, port = 0): Promise<Box> => {
  const fake = createFakeAdapter();
  const service = await startService({
    home,
    port,
    machineName: name,
    adapters: [fake],
    retryMs: [20],
    findAddress: async (p) => `http://127.0.0.1:${p}`,
  });
  await service.ready;
  const box = { name, home, port: service.port, fake, service };
  boxes.push(box);
  return box;
};
const add = (name: string) =>
  boot(name, mkdtempSync(join(tmpdir(), 'agent-kit-')));
const stop = async (box: Box) => {
  boxes = boxes.filter((b) => b !== box);
  await box.service.close();
};
const restart = (box: Box) => boot(box.name, box.home, box.port);

const call = async <T>(
  box: Pick<Box, 'port' | 'service'>,
  method: string,
  path: string,
  body?: object,
  token: string | null = box.service.auth.localToken
): Promise<T> => {
  const res = await fetch(`http://127.0.0.1:${box.port}/api/v1/${path}`, {
    method,
    headers: token ? { authorization: `Bearer ${token}` } : {},
    body: body && JSON.stringify(body),
  });
  const value = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error(value.error);
  return value;
};
const code = async (box: Box) =>
  (await call<PairingCode>(box, 'POST', 'pairing')).code;
const link = async (a: Box, b: Box) =>
  call(a, 'POST', 'peers', {
    address: `http://127.0.0.1:${b.port}`,
    code: await code(b),
  });

const tool = async (box: Box, id: string, name: string, args: object = {}) => {
  const open = box.fake.opened.findLast((c) => c.threadId === id)!.tools!;
  const res = await fetch(open.url, {
    method: 'POST',
    headers: { authorization: `Bearer ${open.token}` },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  });
  const { result } = (await res.json()) as {
    result: { content: { text: string }[]; isError: boolean };
  };
  const { text } = result.content[0]!;
  return result.isError ? `error: ${text}` : text;
};
const eventually = async <T>(
  read: () => Promise<T> | T,
  good: (value: T) => boolean
) => {
  for (let i = 0; i < 300; i++) {
    const value = await read();
    if (good(value)) return value;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`It never happened: ${JSON.stringify(await read())}`);
};
const threads = async (box: Box) =>
  (await call<{ threads: Thread[] }>(box, 'GET', 'threads')).threads;
const idle = async (box: Box, extra: object = {}) => {
  const { id } = await call<Thread>(box, 'POST', 'threads', {
    agent: 'fake',
    permission: 'auto',
    folder: box.home,
    message: { text: 'hi' },
    ...extra,
  });
  await eventually(
    () => call<Thread>(box, 'GET', `threads/${id}`),
    (t) => t.status === 'idle'
  );
  return id;
};
/** What other threads wrote to this one. */
const heard = async (box: Box, id: string) =>
  (
    await call<{ items: Item[] }>(box, 'GET', `threads/${id}/items`)
  ).items.flatMap(({ content: c }) =>
    c.kind === 'user' && 'ref' in c.from
      ? [`${c.from.kind} ${c.from.ref}: ${c.text}`]
      : []
  );

let a: Box;
let b: Box;
beforeEach(async () => {
  [a, b] = [await add('mac'), await add('linux')];
});
afterEach(async () => {
  const homes = [a.home, b.home];
  for (const box of [...boxes]) await stop(box);
  for (const home of homes) rmSync(home, { recursive: true, force: true });
});

it('completes the address a person types', () => {
  const own = 'https://mac.tail1.ts.net:4780';
  expect(toAddress('Linux-Box', own)).toBe(
    'https://linux-box.tail1.ts.net:4780'
  );
  expect(toAddress('linux.tail2.ts.net:99', null)).toBe(
    'https://linux.tail2.ts.net:99'
  );
  expect(toAddress('http://127.0.0.1:1/', null)).toBe('http://127.0.0.1:1');
  expect(toAddress('linux', null)).toBeNull();
  expect(toAddress('not a name', own)).toBeNull();
});

it('pairs an app with a code that works once, and revokes it', async () => {
  const one = await code(a);
  expect(one).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  const pair = (c: string) =>
    call<Paired>(a, 'POST', 'pair', { code: c, name: 'Other Mac' }, null);
  const { token, machine } = await pair(one.toLowerCase().replace('-', ' '));
  expect(machine).toBe('mac');
  await expect(pair(one)).rejects.toThrow('wrong, used or older');
  expect(await call<Machine>(a, 'GET', 'machine', undefined, token)).toEqual(
    expect.objectContaining({ name: 'mac' })
  );

  const socket = new WebSocket(`ws://127.0.0.1:${a.port}/api/v1/events`, [
    'agent-kit',
    `token.${token}`,
  ]);
  await new Promise((resolve) => socket.once('open', resolve));
  const closed = new Promise((resolve) => socket.once('close', resolve));
  const second = await pair(await code(a));
  const list = async (as?: string) =>
    (await call<{ devices: Device[] }>(a, 'GET', 'devices', undefined, as))
      .devices;
  const devices = await list(second.token);
  expect(devices.map((d) => [d.name, d.kind, d.connected, d.current])).toEqual([
    ['Other Mac', 'app', true, false],
    ['Other Mac', 'app', false, true],
  ]);
  // The app on this computer is not in the list.
  expect((await list()).map((d) => d.current)).toEqual([false, false]);
  await call(a, 'DELETE', `devices/${devices[0]!.id}`);
  await closed;
  expect((await list()).map((d) => d.name)).toEqual(['Other Mac']);
  await expect(call(a, 'GET', 'threads', undefined, token)).rejects.toThrow(
    'valid token'
  );
});

it('forgets every code after too many wrong ones', async () => {
  const good = await code(a);
  const pair = (c: string) =>
    call(a, 'POST', 'pair', { code: c, name: 'x' }, null);
  for (let i = 0; i < 10; i++)
    await expect(pair('AAAA-AAAA')).rejects.toThrow();
  await expect(pair(good)).rejects.toThrow('wrong, used or older');
});

it('connects two machines in both directions, and separates them', async () => {
  const peersOf = async (box: Box) =>
    (await call<Machine>(box, 'GET', 'machine')).peers;
  await link(a, b);
  expect([await peersOf(a), await peersOf(b)]).toEqual([['linux'], ['mac']]);
  // A machine's token opens none of the app's calls.
  const { token } = a.service.db.one('SELECT token FROM peers')!;
  await expect(
    call(b, 'GET', 'threads', undefined, token as string)
  ).rejects.toThrow();
  await link(b, a);
  expect(
    (await call<{ devices: [] }>(a, 'GET', 'devices')).devices
  ).toHaveLength(1);

  await call(a, 'DELETE', 'peers/linux');
  expect([await peersOf(a), await peersOf(b)]).toEqual([[], []]);
  expect((await call<{ devices: [] }>(b, 'GET', 'devices')).devices).toEqual(
    []
  );
});

it('starts, reads, lists and stops threads on another machine', async () => {
  await link(a, b);
  const me = await idle(a);
  const text = await tool(a, me, 'thread_start', {
    machine: 'linux',
    message: 'done',
    title: 'Far away',
    permission: 'full',
  });
  const ref = /Started (linux\/t_\w+)/.exec(text)![1]!;
  expect(text).toContain('Its permission is "auto", not "full"');
  expect(text).toContain('own new folder');
  const [child] = await threads(b);
  expect(child).toMatchObject({ parent: `mac/${me}`, ownFolder: true });
  expect(
    await eventually(
      () => heard(a, me),
      (h) => h.length === 1
    )
  ).toEqual([`report ${ref}: done`]);

  expect(await tool(a, me, 'thread_read', { thread: ref })).toContain(
    'started by you'
  );
  expect(
    await tool(a, me, 'thread_list', { machine: 'linux', children: true })
  ).toContain('Far away');
  await tool(a, me, 'thread_send', { thread: ref, message: 'wait 5000' });
  expect(await tool(a, me, 'thread_stop', { thread: ref })).toBe(
    'Stopped "Far away".'
  );
  expect(await tool(a, me, 'thread_read', { thread: 'moon/x' })).toContain(
    'not connected with a machine "moon"'
  );
  // The parent stopped it itself, so it gets no report.
  await new Promise((r) => setTimeout(r, 100));
  expect(await heard(a, me)).toHaveLength(1);
});

it('settles threads of its tree on other machines', async () => {
  await link(a, b);
  const me = await idle(a);
  const stranger = await idle(a);
  // A child there, which starts a thread back here.
  await tool(a, me, 'thread_start', {
    machine: 'linux',
    title: 'Far',
    message: 'hi',
  });
  const [far] = await eventually(
    () => threads(b),
    (all) => all[0]?.status === 'idle'
  );
  await tool(b, far!.id, 'thread_start', {
    machine: 'mac',
    title: 'Back',
    message: 'hi',
  });
  const back = (
    await eventually(
      () => threads(a),
      (all) => all.some((t) => t.title === 'Back' && t.status === 'idle')
    )
  ).find((t) => t.title === 'Back')!;
  // Both have heard the reports, so nobody works.
  await eventually(
    async () => [...(await threads(a)), ...(await threads(b))],
    (all) => all.every((t) => t.status === 'idle')
  );
  const settled = (by: string, thread: string) =>
    tool(a, by, 'thread_settle', { thread });
  expect(await settled(stranger, `linux/${far!.id}`)).toContain(
    'not yours to settle'
  );
  expect(await settled(stranger, back.id)).toContain('not yours to settle');
  // Renamed there, by the same rule.
  const renamed = (by: string, thread: string) =>
    tool(a, by, 'thread_update', { thread, title: 'Far away' });
  expect(await renamed(stranger, `linux/${far!.id}`)).toContain(
    'not yours to change'
  );
  expect(await renamed(me, `linux/${far!.id}`)).toBe(
    'Renamed "Far" to "Far away".'
  );
  expect(await settled(me, back.id)).toBe('Settled "Back".');
  expect(await settled(me, `linux/${far!.id}`)).toBe('Settled "Far away".');
  expect((await threads(b))[0]).toMatchObject({ archived: true });
  // Without the machine in between nobody knows.
  await stop(b);
  expect(await settled(stranger, back.id)).toContain('does not answer');
  b = await restart(b);
});

it('lets a child write to a parent on another machine without an endless exchange', async () => {
  await link(a, b);
  const me = await idle(a);
  await tool(a, me, 'thread_start', { machine: 'linux', message: 'one' });
  await eventually(
    () => heard(a, me),
    (h) => h.length === 1
  );
  const [child] = await threads(b);
  expect(
    await tool(b, child!.id, 'thread_send', {
      thread: `mac/${me}`,
      message: 'news',
    })
  ).toContain('hears your final reply anyway');
  await eventually(
    () => heard(a, me),
    (h) => h.length === 2
  );
  await new Promise((r) => setTimeout(r, 150));
  expect(await heard(b, child!.id)).toHaveLength(1);
});

it('keeps a report until the parent’s machine is back, and delivers it once', async () => {
  await link(a, b);
  const me = await idle(a);
  await tool(a, me, 'thread_start', {
    machine: 'linux',
    message: 'wait 150',
  });
  await stop(a);
  await eventually(
    () => b.service.db.all('SELECT * FROM outbox'),
    (rows) => rows.length === 1
  );
  // Also the sending side may restart in between.
  await stop(b);
  b = await restart(b);
  a = await restart(a);
  await eventually(
    () => heard(a, me),
    (h) => h.length === 1
  );
  await eventually(
    () => b.service.db.all('SELECT * FROM outbox'),
    (rows) => rows.length === 0
  );
  expect(await heard(a, me)).toHaveLength(1);
});

it('lets a message wait for a machine that is away', async () => {
  await link(a, b);
  const me = await idle(a);
  const other = await idle(b);
  await stop(b);
  const text = await tool(a, me, 'thread_send', {
    thread: `linux/${other}`,
    message: 'fine',
  });
  expect(text).toContain('waits here');
  expect(
    await tool(a, me, 'thread_start', { machine: 'linux', message: 'x' })
  ).toMatch(/^error: linux does not answer/);
  await tool(a, me, 'thread_send', { thread: 'linux/nobody', message: 'x' });
  b = await restart(b);
  await eventually(
    () => heard(b, other),
    (h) => h.length === 1
  );
  const all = await eventually(
    () => heard(a, me),
    (h) => h.length === 2
  );
  expect(all.sort()).toEqual([
    expect.stringMatching(
      /^report linux\/nobody: Your message was not delivered. There is no thread "nobody" on linux/
    ),
    `report linux/${other}: fine`,
  ]);
});

it('lets a message from less to more wait there, also when it comes late', async () => {
  await link(a, b);
  const me = await idle(a, { permission: 'ask' });
  const other = await idle(b, { permission: 'full' });
  const write = (message: string) =>
    tool(a, me, 'thread_send', { thread: `linux/${other}`, message });
  const waiting = async () =>
    (
      await call<{ items: Item[] }>(b, 'GET', `threads/${other}/items`)
    ).items.filter((i) => i.content.kind === 'user' && i.content.held);
  expect(await write('say one')).toContain('A person has to let your message');
  expect(await waiting()).toHaveLength(1);
  await stop(b);
  await write('say two');
  b = await restart(b);
  const [one, two] = await eventually(waiting, (w) => w.length === 2);
  await call(b, 'POST', `threads/${other}/queue/${one!.id}`);
  await eventually(
    () => heard(a, me),
    (h) => h.length === 1
  );
  await call(b, 'DELETE', `threads/${other}/queue/${two!.id}`);
  const all = await eventually(
    () => heard(a, me),
    (h) => h.length === 2
  );
  expect(all).toEqual([
    `report linux/${other}: say one`,
    `report linux/${other}: Your message was not let through. A person removed it.`,
  ]);
});

it('gives less in a folder of another machine that no person allowed', async () => {
  await link(a, b);
  const me = await idle(a, { permission: 'edits' });
  const began = async (folder?: string) => {
    await tool(a, me, 'thread_start', {
      machine: 'linux',
      title: 'Child',
      message: 'hi',
      folder,
    });
    const all = (await threads(b)).filter((t) => t.title === 'Child');
    return all.sort((x, y) => y.createdAt - x.createdAt)[0]!.permission;
  };
  expect(await began()).toBe('edits');
  expect(await began(b.home)).toBe('ask');
  await idle(b, { permission: 'auto' });
  expect(await began(b.home)).toBe('edits');
});

/** Passes the calls of `a` on to `b`, but cuts the first answers off. */
const losing = async (cut: number) => {
  const between = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (part: Buffer) => parts.push(part));
    req.on('end', () => {
      void fetch(`http://127.0.0.1:${b.port}${req.url}`, {
        method: req.method,
        headers: {
          authorization: req.headers.authorization!,
          'x-agent-kit-protocol': String(req.headers['x-agent-kit-protocol']),
        },
        body: req.method === 'GET' ? undefined : Buffer.concat(parts),
      }).then(async (answer) => {
        if (cut-- > 0) return void req.socket.destroy();
        res.writeHead(answer.status).end(await answer.text());
      });
    });
  });
  await new Promise<void>((r) => between.listen(0, '127.0.0.1', r));
  const { port } = between.address() as { port: number };
  a.service.db.run('UPDATE peers SET address = ?', `http://127.0.0.1:${port}`);
  return () => {
    between.closeAllConnections();
    between.close();
  };
};

it('delivers a message once although its answer was lost', async () => {
  await link(a, b);
  const me = await idle(a);
  const other = await idle(b);
  const done = await losing(2);
  await tool(a, me, 'thread_send', {
    thread: `linux/${other}`,
    message: 'once',
  });
  await eventually(
    () => heard(a, me),
    (h) => h.length === 1
  );
  await eventually(
    () => a.service.db.all('SELECT * FROM outbox'),
    (rows) => rows.length === 0
  );
  expect(await heard(b, other)).toHaveLength(1);
  done();
});

it('starts a thread once although the answer was lost', async () => {
  await link(a, b);
  const me = await idle(a);
  const before = (await threads(b)).length;
  const done = await losing(1);
  const begin = () =>
    tool(a, me, 'thread_start', { machine: 'linux', message: 'build it' });
  expect(await begin()).toMatch(
    /^error: linux does not answer.* It is not known whether thread_start arrived there. Call it again/
  );
  const started = await begin();
  const now = await threads(b);
  expect(now).toHaveLength(before + 1);
  expect(started).toContain(
    `Started linux/${now.find((t) => t.title === 'build it')!.id}.`
  );
  // Its answer arrived, so the same once more is another one.
  await begin();
  expect(await threads(b)).toHaveLength(before + 2);
  done();
});

it('says once that another machine is away, and that it is back', async () => {
  const [a, b] = [await add('a'), await add('b')];
  await link(a, b);
  const told = () =>
    a.service
      .events()
      .filter(({ kind }) => kind.startsWith('machine'))
      .map(({ kind, code }) => [kind, code].filter(Boolean).join(': '));
  await stop(b);
  await a.service.peers.refresh();
  await a.service.peers.refresh();
  expect(told()).toEqual(['machine away: no answer']);
  await restart(b);
  await a.service.peers.refresh();
  expect(told()).toEqual(['machine away: no answer', 'machine back']);
  expect(JSON.stringify(a.service.events())).not.toContain('127.0.0.1');
});

describe('renaming a machine', () => {
  const rename = (box: Box, name: string) =>
    call<Machine>(box, 'PATCH', 'machine', { name });
  const peersOf = async (box: Box) =>
    (await call<Machine>(box, 'GET', 'machine')).peers;
  const blockedBy = async (box: Box) =>
    (await call<Machine>(box, 'GET', 'machine')).renameBlockedBy;
  /** The box answers its peers like a service from before renamings. */
  const older = (box: Box, refuses = false) => {
    const real = globalThis.fetch;
    const at = `http://127.0.0.1:${box.port}/api/v1/peer`;
    globalThis.fetch = (async (input: string | URL | Request, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (refuses && url === `${at}/tool`)
        return Response.json(
          { error: 'A machine can only speak for its own threads.' },
          { status: 403 }
        );
      const res = await real(input, init);
      if (url !== at || (init?.method ?? 'GET') !== 'GET') return res;
      const { renames: _, ...info } = (await res.json()) as {
        renames?: true;
      };
      return Response.json(info);
    }) as typeof fetch;
    return () => {
      globalThis.fetch = real;
    };
  };

  it('keeps every link: old addresses, a report on its way, and calls both ways', async () => {
    await link(a, b);
    const me = await idle(a);
    const other = await idle(b);
    await tool(a, me, 'thread_start', {
      machine: 'linux',
      message: 'wait 150',
    });
    const [child] = (await threads(b)).filter((t) => t.id !== other);
    const renamed = await rename(b, 'studio');
    expect([renamed.name, renamed.formerNames]).toEqual(['studio', ['linux']]);
    await eventually(
      () => peersOf(a),
      (p) => p[0] === 'studio'
    );
    // The child reports to its parent with the new name.
    expect(
      await eventually(
        () => heard(a, me),
        (h) => h.length === 1
      )
    ).toEqual([expect.stringMatching(`^report studio/${child!.id}: `)]);

    // An agent remembers the old address, and it still leads there.
    await tool(a, me, 'thread_send', {
      thread: `linux/${other}`,
      message: 'old address',
    });
    await eventually(
      () => heard(b, other),
      (h) => h.length === 1
    );
    expect(
      await tool(a, me, 'thread_start', { machine: 'studio', message: 'x' })
    ).toMatch(/^Started studio\//);
    // And the renamed machine speaks for its threads.
    await tool(b, other, 'thread_send', { thread: `mac/${me}`, message: 'hi' });
    await eventually(
      () => heard(a, me),
      (h) => h.length === 2
    );
    const { devices } = await call<{ devices: Device[] }>(a, 'GET', 'devices');
    expect(devices.map((d) => d.name)).toEqual(['studio']);

    // Twice, and its own old name may come back.
    await rename(b, 'lab');
    await eventually(
      () => peersOf(a),
      (p) => p[0] === 'lab'
    );
    expect(
      await tool(a, me, 'thread_send', {
        thread: `linux/${other}`,
        message: '2',
      })
    ).not.toMatch(/^error/);
    await eventually(
      () => heard(b, other),
      (h) => h.length === 2
    );
    expect((await rename(b, 'linux')).formerNames).toEqual(['studio', 'lab']);
    await eventually(
      () => peersOf(a),
      (p) => p[0] === 'linux'
    );
  });

  it('passes on what waited for it after a renaming by the command', async () => {
    await link(a, b);
    const me = await idle(a);
    const other = await idle(b);
    await stop(b);
    await tool(a, me, 'thread_send', {
      thread: `linux/${other}`,
      message: 'w',
    });
    b = await boot('studio', b.home, b.port);
    expect((await call<Machine>(b, 'GET', 'machine')).formerNames).toEqual([
      'linux',
    ]);
    await eventually(
      () => heard(b, other),
      (h) => h.length === 1
    );
    expect(await peersOf(a)).toEqual(['studio']);
    expect(a.service.db.all('SELECT * FROM outbox')).toEqual([]);
  });

  it('names the new name in a report that comes back after a renaming', async () => {
    await link(a, b);
    const me = await idle(a);
    const other = await idle(b);
    await stop(b);
    await tool(a, me, 'thread_send', {
      thread: `linux/${other}`,
      message: 'say Done.',
    });
    // mac sleeps while linux gets its new name, and wakes after.
    await stop(a);
    b = await boot('studio', b.home, b.port);
    a = await restart(a);
    expect(
      await eventually(
        // The first call may still meet the connection of the stopped service.
        () => heard(a, me).catch(() => []),
        (h) => h.some((x) => x.startsWith('report'))
      )
    ).toEqual([expect.stringMatching(`^report studio/${other}: `)]);
  });

  it('refuses a name that is taken, a wrong one, and one that a linked machine would not follow', async () => {
    await link(a, b);
    await expect(rename(b, 'mac')).rejects.toThrow(
      'mac is already the name of another machine.'
    );
    await expect(rename(b, 'My Studio')).rejects.toThrow('small letters');
    // A linked machine cannot take a name that is another's.
    const pc = await add('pc');
    await link(a, pc);
    const { token } = b.service.db.one('SELECT token FROM peers')!;
    await fetch(`http://127.0.0.1:${a.port}/api/v1/peer`, {
      headers: {
        authorization: `Bearer ${token as string}`,
        'x-agent-kit-protocol': String(PROTOCOL_VERSION),
        'x-agent-kit-machine': 'pc',
      },
    });
    expect(await peersOf(a)).toEqual(['linux', 'pc']);
    // A service from before this one would lose the renamed machine.
    b.service.db.setMeta('peerRenames', '[]');
    expect(await blockedBy(b)).toEqual(['mac']);
    const undo = older(a);
    try {
      await expect(rename(b, 'studio')).rejects.toThrow(
        'Update Agent Kit on mac first.'
      );
    } finally {
      undo();
    }
    rmSync(pc.home, { recursive: true, force: true });
  });

  it('asks each linked machine at that moment, and again when it is back', async () => {
    await link(a, b);
    // Each has looked at the other once.
    await eventually(
      () => blockedBy(b),
      (old) => !old?.length
    );
    const undo = older(a);
    try {
      // What an earlier look found does not count.
      expect(await blockedBy(b)).toEqual([]);
      await expect(rename(b, 'studio')).rejects.toThrow(
        'Update Agent Kit on mac first.'
      );
      expect(await blockedBy(b)).toEqual(['mac']);
    } finally {
      undo();
    }
    // Updated, it calls: from then on a renaming is allowed.
    await a.service.peers.refresh();
    await eventually(
      () => blockedBy(b),
      (old) => !old?.length
    );
    expect((await rename(b, 'studio')).name).toBe('studio');
    await stop(a);
    await expect(rename(b, 'lab')).rejects.toThrow(
      'mac does not answer. Rename this machine when it is back'
    );
  });

  it('says what to do when an older service there does not follow, and allows the way back', async () => {
    await link(a, b);
    await idle(a);
    const other = await idle(b);
    await rename(b, 'studio');
    await eventually(
      () => peersOf(a),
      (p) => p[0] === 'studio'
    );
    // mac went back to a service that does not follow renamings.
    const undo = older(a, true);
    try {
      expect(
        await tool(b, other, 'thread_start', { machine: 'mac', message: 'x' })
      ).toBe(
        'error: mac does not know this machine as studio: it runs an older Agent Kit. Update Agent Kit on mac, or rename this machine back to linux.'
      );
      expect(await blockedBy(b)).toEqual(['mac']);
      await expect(rename(b, 'lab')).rejects.toThrow(
        'Update Agent Kit on mac first.'
      );
      expect((await rename(b, 'linux')).name).toBe('linux');
    } finally {
      undo();
    }
  });
});

describe('agents of one project on two machines', () => {
  const member = (
    id: string,
    name: string,
    box: Box,
    permission: PermissionLevel = 'full'
  ): Member => ({
    id,
    name,
    role: `${name} of the parser.`,
    machine: box.name,
    folder: box.home,
    agent: 'fake',
    model: null,
    effort: null,
    permission,
  });
  /** The app writes the same record to every machine. */
  const project = async (lead: PermissionLevel = 'full', updated = 1_000) => {
    const record = {
      id: 'p_parser',
      name: 'Parser',
      description: 'A parser for invented files.',
      head: 'm_lead',
      members: [
        member('m_lead', 'Lead', a, lead),
        member('m_rev', 'Reviewer', b),
        member('m_doc', 'Writer', a),
      ],
      updated,
    };
    for (const box of [a, b])
      await call(box, 'PUT', 'projects/p_parser', record);
  };
  /** A topic of Lead, or another agent, on mac that has run a turn. */
  const lead = async (of = 'm_lead') => {
    const { id } = await call<Thread>(a, 'POST', 'threads', {
      agent: 'fake',
      member: of,
      message: { text: 'hi' },
    });
    await eventually(
      () => call<Thread>(a, 'GET', `threads/${id}`),
      (t) => t.status === 'idle'
    );
    return id;
  };
  const topicsOf = async (box: Box) =>
    (await threads(box)).filter((t) => t.member === 'm_rev');

  it('opens a topic there, the answer comes back, and a follow-up goes into it', async () => {
    await link(a, b);
    await project();
    const me = await lead();
    const text = await tool(a, me, 'agent_send', {
      agent: 'Reviewer',
      message: 'Check the lexer.',
    });
    const [opened] = await eventually(
      () => topicsOf(b),
      (t) => t.length === 1
    );
    expect(text).toBe(
      `Reviewer got it (linux/${opened!.id}). Its answer comes into this thread. End your turn when you have nothing else to do here.`
    );
    expect(opened).toMatchObject({ project: 'p_parser', parent: null });
    expect(
      await eventually(
        () => heard(a, me),
        (h) => h.length === 1
      )
    ).toEqual([`report linux/${opened!.id}: Check the lexer.`]);

    expect(
      await tool(a, me, 'agent_send', {
        agent: 'Reviewer',
        message: 'And the parser.',
        topic: `linux/${opened!.id}`,
      })
    ).toContain(`Reviewer got it (linux/${opened!.id})`);
    await eventually(
      () => heard(a, me),
      (h) => h.length === 2
    );
    // Another topic of the same agent may write into it too.
    await eventually(
      () => call<Thread>(a, 'GET', `threads/${me}`),
      (t) => t.status === 'idle' && t.queued === 0
    );
    const other = await lead();
    expect(
      await tool(a, other, 'agent_send', {
        agent: 'Reviewer',
        message: 'x',
        topic: `linux/${opened!.id}`,
      })
    ).toContain(`Reviewer got it (linux/${opened!.id})`);
    // Another agent did not open it.
    const writer = await lead('m_doc');
    expect(
      await tool(a, writer, 'agent_send', {
        agent: 'Reviewer',
        message: 'x',
        topic: `linux/${opened!.id}`,
      })
    ).toContain('error: Your agent did not open');
  });

  it('opens one topic although the answer was lost', async () => {
    await link(a, b);
    await project();
    const me = await lead();
    const done = await losing(1);
    const send = () =>
      tool(a, me, 'agent_send', { agent: 'Reviewer', message: 'Check it.' });
    expect(await send()).toMatch(
      /^error: linux does not answer.* It is not known whether agent_send arrived there. Call it again/
    );
    expect(await send()).toContain('Reviewer got it');
    expect(await topicsOf(b)).toHaveLength(1);
    done();
  });

  it('says when the machines are not linked, or the other one is away', async () => {
    await project();
    const me = await lead();
    expect(
      await tool(a, me, 'agent_send', { agent: 'Reviewer', message: 'x' })
    ).toBe(
      'error: Reviewer works on linux. mac and linux are not linked. The person links them in Settings, Machines.'
    );
    await link(a, b);
    await tool(a, me, 'agent_send', { agent: 'Reviewer', message: 'first' });
    const [opened] = await eventually(
      () => topicsOf(b),
      (t) => t.length === 1
    );
    await stop(b);
    expect(
      await tool(a, me, 'agent_send', { agent: 'Reviewer', message: 'new' })
    ).toMatch(/^error: linux does not answer/);
    expect(
      await tool(a, me, 'agent_send', {
        agent: 'Reviewer',
        message: 'later',
        topic: `linux/${opened!.id}`,
      })
    ).toContain('Your message waits here and is delivered when linux is back.');
    b = await restart(b);
    await eventually(
      async () =>
        (
          await call<{ items: Item[] }>(b, 'GET', `threads/${opened!.id}/items`)
        ).items.filter((i) => i.content.kind === 'user'),
      (list) => list.length === 2
    );
  });

  it('holds a message from an agent with less access, in the queue of the agent', async () => {
    await link(a, b);
    await project('ask');
    const me = await lead();
    expect(
      await tool(a, me, 'agent_send', { agent: 'Reviewer', message: 'Go.' })
    ).toContain('Reviewer may do more without asking than you');
    const feed = async () => call<Feed>(b, 'GET', 'members/m_rev/feed');
    const [waiting] = (await eventually(feed, (f) => f.queue?.length === 1))
      .queue!;
    expect(waiting).toMatchObject({ from: 'Lead', held: true, text: 'Go.' });
    await call(b, 'POST', `threads/${waiting!.thread}/queue/${waiting!.id}`);
    expect(
      await eventually(
        () => heard(a, me),
        (h) => h.length === 1
      )
    ).toEqual([`report linux/${waiting!.thread}: Go.`]);
  });

  it('updates open topics and releases held cross-machine messages when agent permission rises', async () => {
    await link(a, b);
    await project('ask');
    const me = await lead();
    expect(
      await tool(a, me, 'agent_send', { agent: 'Reviewer', message: 'Go.' })
    ).toContain('Reviewer may do more without asking than you');
    const feed = async () => call<Feed>(b, 'GET', 'members/m_rev/feed');
    const [waiting] = (await eventually(feed, (f) => f.queue?.length === 1))
      .queue!;
    expect(waiting).toMatchObject({ from: 'Lead', held: true, text: 'Go.' });

    // Raising Lead to full on both machines releases the held message and updates Lead's topic.
    await project('full', 2_000);
    expect(
      await eventually(
        () => heard(a, me),
        (h) => h.length === 1
      )
    ).toEqual([`report linux/${waiting!.thread}: Go.`]);
    expect((await call<Thread>(a, 'GET', `threads/${me}`)).permission).toBe(
      'full'
    );

    // Follow-up from Lead's existing topic to Reviewer's topic runs without holding.
    await eventually(
      () => call<Thread>(a, 'GET', `threads/${me}`),
      (t) => t.status === 'idle' && t.queued === 0
    );
    expect(
      await tool(a, me, 'agent_send', {
        agent: 'Reviewer',
        topic: `linux/${waiting!.thread}`,
        message: 'More.',
      })
    ).toContain(`Reviewer got it (linux/${waiting!.thread})`);
    expect(
      await eventually(
        () => heard(a, me),
        (h) => h.length === 2
      )
    ).toEqual([
      `report linux/${waiting!.thread}: Go.`,
      `report linux/${waiting!.thread}: More.`,
    ]);
  });

  it('does not release a held cross-machine message from a manually restricted remote topic', async () => {
    await link(a, b);
    await project('full', 1_000);
    const me = await lead();
    // Manually restrict this specific topic of Lead to ask while Lead stays full.
    await call(a, 'PATCH', `threads/${me}`, { permission: 'ask' });
    expect(
      await tool(a, me, 'agent_send', { agent: 'Reviewer', message: 'Secret.' })
    ).toContain('Reviewer may do more without asking than you');
    const feed = async () => call<Feed>(b, 'GET', 'members/m_rev/feed');
    const [waiting] = (await eventually(feed, (f) => f.queue?.length === 1))
      .queue!;
    expect(waiting).toMatchObject({
      from: 'Lead',
      held: true,
      text: 'Secret.',
    });

    // Lowering Reviewer from full -> auto must NOT release the ask topic's message.
    const lowered = {
      id: 'p_parser',
      name: 'Parser',
      description: 'A parser for invented files.',
      head: 'm_lead',
      members: [
        member('m_lead', 'Lead', a, 'full'),
        member('m_rev', 'Reviewer', b, 'auto'),
        member('m_doc', 'Writer', a),
      ],
      updated: 2_000,
    };
    for (const box of [a, b])
      await call(box, 'PUT', 'projects/p_parser', lowered);

    const still = await feed();
    expect(still.queue).toHaveLength(1);
    expect(still.queue![0]).toMatchObject({ held: true, text: 'Secret.' });
  });
});

it('takes back a message on another machine once although the answer was lost', async () => {
  await link(a, b);
  const me = await idle(a);
  const other = await idle(b);
  const ref = `linux/${other}`;
  await call(b, 'POST', `threads/${other}/messages`, {
    text: 'wait 20000',
  });
  await tool(a, me, 'thread_send', { thread: ref, message: 'One.' });
  await tool(a, me, 'thread_send', { thread: ref, message: 'Two.' });
  const done = await losing(1);
  const unsend = () => tool(a, me, 'thread_unsend', { thread: ref });
  expect(await unsend()).toMatch(
    /^error: linux does not answer.* It is not known whether thread_unsend arrived there. Call it again/
  );
  // Asked again, it gives the same answer and takes back nothing more.
  expect(await unsend()).toMatch(/It was:\nTwo\.$/);
  expect(await unsend()).toBe(
    `Took back your message to "hi". You get no message from it for this one. It was:\nOne.`
  );
  expect(await unsend()).toBe(
    'No message of yours waits in the queue of "hi".'
  );
  await call(b, 'POST', `threads/${other}/stop`, {});
  done();
});

it('lets no thread on another machine schedule for a thread here', async () => {
  await link(a, b);
  const me = await idle(a);
  const other = await idle(b);
  expect(
    await tool(a, me, 'thread_schedule', {
      thread: `linux/${other}`,
      message: 'tick',
      every: 5,
    })
  ).toContain('A thread schedules messages only for itself.');
  expect((await call<Thread>(b, 'GET', `threads/${other}`)).schedules).toEqual(
    []
  );
});

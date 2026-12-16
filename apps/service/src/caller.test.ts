import { execFile } from 'node:child_process';
import { copyFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Thread } from '@agent-kit/protocol';
import { expect, it } from 'vitest';
import type { Socket } from 'node:net';
import { callingOn, endsIn, LSOF_ARGS, peerIn, peerInSs } from './caller.ts';
import { call, home, items, service, thread, until } from './harness.ts';
import { socketFile } from './system.ts';

// A process that the service started for a thread, or anything below it, is
// never the person on the socket, whatever its environment says.

const node = `${process.execPath} --disable-warning=ExperimentalWarning`;
const cli = fileURLToPath(new URL('cli.ts', import.meta.url));
const agentKit = () => `AGENT_KIT_HOME=${home} HOME=${home} ${node} ${cli}`;

/** A thread with this much access that runs a line of shell, and what it printed. */
const inThread = async (script: string, permission = 'ask') => {
  const { id } = await call<Thread>('POST', 'threads', {
    agent: 'fake',
    permission,
    folder: home,
    title: 'Shell',
    message: { text: `shell ${script}` },
  });
  // Each `agent-kit` is a start of node: give it time.
  for (let i = 0; i < 250 && (await thread(id)).status === 'working'; i++)
    await new Promise((r) => setTimeout(r, 100));
  expect((await thread(id)).status).toBe('idle');
  const said = (await items(id)).flatMap(({ content: c }) =>
    c.kind === 'text' ? c.text : []
  );
  return { id, said: said.join('') };
};
const target = async (title: string, permission = 'full') => {
  const t = await call<Thread>('POST', 'threads', {
    agent: 'fake',
    permission,
    folder: home,
    title,
    message: { text: 'hi' },
  });
  return until(t.id, 'idle');
};
/** Who sent the messages that wait in a thread's queue. */
const waitingFrom = async (id: string) =>
  (await items(id)).flatMap(({ content: c, state }) =>
    c.kind === 'user' && state === 'queued' && c.from.kind === 'thread'
      ? `${c.from.ref.split('/')[1]}${c.held ? ' held' : ''}: ${c.text}`
      : []
  );
/** `agent-kit` in the terminal of the tests: the person. */
const asPerson = (...words: string[]) =>
  new Promise<string>((resolve) =>
    execFile(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', cli, ...words],
      { env: { PATH: process.env.PATH, HOME: home, AGENT_KIT_HOME: home } },
      (_, out, errors) => resolve(out + errors)
    )
  );
const tokenStatus = () =>
  new Promise<number>((resolve) =>
    request({ socketPath: socketFile(home), path: '/api/v1/token' }, (res) =>
      resolve(res.statusCode ?? 0)
    )
      .on('error', () => resolve(0))
      .end()
  );
const tokenScript = () =>
  `${node} -e "require('http').get({socketPath:'${socketFile(home)}',path:'/api/v1/token'},r=>console.log('token',r.statusCode))"`;

it('takes a thread for itself when it leaves out its variable', async () => {
  const to = await target('Unset');
  const { id, said } = await inThread(
    `env -u AGENT_KIT_THREAD ${agentKit()} thread send ${to.id} Unset.`
  );
  expect(said).toContain('A person has to let your message through.');
  expect(await waitingFrom(to.id)).toEqual([`${id} held: Unset.`]);
});

it('takes a thread for itself when it names another one', async () => {
  const named = await target('Named');
  const to = await target('Forged');
  const { id, said } = await inThread(
    `AGENT_KIT_THREAD=${named.id} ${agentKit()} thread send ${to.id} Forged.`
  );
  expect(said).toContain('A person has to let your message through.');
  expect(await waitingFrom(to.id)).toEqual([`${id} held: Forged.`]);
});

it('takes what runs below a thread for the thread', async () => {
  const script = join(home, 'below.sh');
  writeFileSync(
    script,
    `env -u AGENT_KIT_THREAD ${agentKit()} project remove Ghost\n${tokenScript()}\n`
  );
  // The shell of the thread starts a shell, which starts one that runs it.
  const { said } = await inThread(`sh -c "sh ${script}"`, 'full');
  expect(said).not.toContain('There is no project Ghost');
  expect(said).toContain('Only the person removes projects and agents');
  expect(said).toContain('token 403');
  // The person still may.
  expect(await asPerson('project', 'remove', 'Ghost')).toContain(
    'There is no project Ghost'
  );
  expect(await tokenStatus()).toBe(200);
}, 30_000);

it('takes a program named like a process for its thread', async () => {
  // `ss` prints the name of a program as it is, before its pid.
  const named = join(home, 'pid=1');
  copyFileSync(process.execPath, named);
  const script = join(home, 'named.sh');
  writeFileSync(script, `${tokenScript().replace(node, named)}\n`);
  const { said } = await inThread(`sh ${script}`, 'full');
  rmSync(named);
  expect(said).toContain('token 403');
}, 30_000);

it('lets a program shared by threads act only as the one it names', async () => {
  const a = await target('Shared A', 'ask');
  const b = await target('Shared B', 'ask');
  const to = await target('Shared to');
  const send = (thread: string | undefined, text: string) =>
    Promise.resolve()
      .then(() =>
        service.tools.handleOutside(
          {
            client: 'Codex',
            thread,
            folder: null,
            request: {
              id: 1,
              method: 'tools/call',
              params: {
                name: 'thread_send',
                arguments: { thread: to.id, message: text },
              },
            },
          },
          { kind: 'thread', ids: [a.id, b.id] }
        )
      )
      .then(
        () => 'sent',
        (error: Error) => error.message
      );
  expect(await send(b.id, 'From B.')).toBe('sent');
  expect(await send(undefined, 'From none.')).toContain(
    'cannot tell which thread'
  );
  expect(await send(to.id, 'From another.')).toContain(
    'cannot tell which thread'
  );
  expect(await waitingFrom(to.id)).toEqual([`${b.id} held: From B.`]);
});

it('takes nobody for the person when it cannot tell', async () => {
  const socket = {} as Socket;
  const none = () => [];
  expect(await callingOn(socket, none, null)).toMatchObject({
    kind: 'unknown',
  });
  const failing = async () => {
    throw new Error('the command `ss` is missing on this computer');
  };
  expect(await callingOn(socket, none, failing)).toEqual({
    kind: 'unknown',
    why: 'the command `ss` is missing on this computer',
  });
  expect(await callingOn(socket, none, async () => [])).toMatchObject({
    kind: 'unknown',
  });
  // Several threads that share a program, and one holder that is a thread.
  const me = async () => [process.pid, 1];
  const programs = () => [
    { id: 'a', pid: process.pid },
    { id: 'b', pid: process.pid },
    { id: 'c', pid: 2 },
  ];
  expect(await callingOn(socket, programs, me)).toEqual({
    kind: 'thread',
    ids: ['a', 'b'],
  });
  // Under the systemd unit of the service, in its group: started by it. Linux only.
  if (process.platform !== 'linux') return;
  const own = readFileSync('/proc/self/cgroup', 'utf8').trim();
  expect(await callingOn(socket, none, me, Promise.resolve(own))).toMatchObject(
    { kind: 'unknown' }
  );
  expect(
    await callingOn(socket, none, me, Promise.resolve('0::/other.service'))
  ).toEqual({ kind: 'person' });
});

it('refuses a thread all on the socket but its tools', async () => {
  const script = join(home, 'asks.sh');
  const status = (method: string, path: string) =>
    `${node} -e "const r=require('http').request({socketPath:'${socketFile(home)}',method:'${method}',path:'/api/v1/${path}'},s=>console.log('${path}',s.statusCode));r.end(${method === 'GET' ? '' : "'{}'"})"`;
  writeFileSync(
    script,
    [
      status('GET', 'devices'),
      status('POST', 'pairing'),
      status('POST', 'peers'),
      status('GET', 'machine'),
    ].join('\n') + '\n'
  );
  const { said } = await inThread(`sh ${script}`, 'full');
  expect(said).toContain('devices 403');
  expect(said).toContain('pairing 403');
  expect(said).toContain('peers 403');
  expect(said).toContain('machine 200');
}, 30_000);

it('finds the holders of the other end in what `ss` prints', () => {
  const listing = [
    'u_str LISTEN 0 511 /home/me/.agent-kit/service.sock 100 * 0 users:(("node",pid=10,fd=20))',
    'u_str ESTAB 0 0 /home/me/.agent-kit/service.sock 200 * 300 users:(("node",pid=10,fd=22))',
    'u_str ESTAB 0 0 * 300 * 200 users:(("pid=1",pid=42,fd=21),("sh",pid=44,fd=5))',
    'u_str ESTAB 0 0 * 400 * 500 users:(("sh",pid=43,fd=3))',
  ].join('\n');
  // The name gives a candidate too; `/proc` says which hold the end.
  expect(peerInSs(listing, '200')).toEqual({
    inode: '300',
    holders: [
      { pid: 42, fd: 21 },
      { pid: 44, fd: 5 },
    ],
  });
  expect(peerInSs(listing, '999')).toBeNull();
});

it('finds the holders of the other end in what `lsof` prints on a Mac', () => {
  const set = (...fields: string[]) => fields.map((f) => `${f}\0`).join('');
  const listing = [
    set('p51234'),
    set('f20', 'd0x6c0b2a1f8e3c0001', 'n/Users/me/.agent-kit/service.sock'),
    set('f22', 'd0x6c0b2a1f8e3c1a5d', 'n/Users/me/.agent-kit/service.sock'),
    set('p51300'),
    // A name cannot make up a process: it ends with its NUL.
    set(
      'f30',
      'd0x6c0b2a1f8e3c9999',
      'n/tmp/x\np1\nf3\nd0x1\nn->0x6c0b2a1f8e3c1a5d'
    ),
    set('p51240'),
    set('f21', 'd0x6c0b2a1f8e3c0f3d', 'n->0x6c0b2a1f8e3c1a5d'),
  ].join('\n');
  expect(peerIn(endsIn(listing), 51234, 22)).toEqual([51240]);
  // Or ours names theirs.
  const named = listing.replace(
    'f22\0d0x6c0b2a1f8e3c1a5d\0n/Users/me/.agent-kit/service.sock',
    'f22\0d0x6c0b2a1f8e3c1a5d\0n->0x6c0b2a1f8e3c0f3d'
  );
  expect(peerIn(endsIn(named), 51234, 22)).toEqual([51240]);
  expect(peerIn(endsIn(listing), 51234, 23)).toEqual([]);
});

it('gives `lsof` its fields in one argument', () => {
  // Apart, `lsof` took the fields for a file and listed nothing on a Mac.
  expect(LSOF_ARGS).toEqual(['-nP', '-U', '-F0pfdn']);
});

it('finds the other end in the same process, as in tests', () => {
  const set = (...fields: string[]) => fields.map((f) => `${f}\0`).join('');
  const listing = [
    set('p700'),
    set('f20', 'd0x10', 'n/Users/me/.agent-kit/service.sock'),
    set('f22', 'd0x22', 'n/Users/me/.agent-kit/service.sock'),
    set('f23', 'd0x23', 'n->0x22'),
  ].join('\n');
  expect(peerIn(endsIn(listing), 700, 22)).toEqual([700]);
  expect(peerIn(endsIn(listing), 700, 20)).toEqual([]);
});

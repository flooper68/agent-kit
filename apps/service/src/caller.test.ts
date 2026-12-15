import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Thread } from '@agent-kit/protocol';
import { expect, it } from 'vitest';
import { endsIn, peerIn, peerInSs } from './caller.ts';
import { call, home, items, thread, until } from './harness.ts';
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
const target = async (title: string) => {
  const t = await call<Thread>('POST', 'threads', {
    agent: 'fake',
    permission: 'full',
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

it('finds the other end of a connection in what `ss` prints', () => {
  const listing = [
    'u_str LISTEN 0 511 /home/me/.agent-kit/service.sock 100 * 0 users:(("node",pid=10,fd=20))',
    'u_str ESTAB 0 0 /home/me/.agent-kit/service.sock 200 * 300 users:(("node",pid=10,fd=22))',
    'u_str ESTAB 0 0 * 300 * 200 users:(("node",pid=42,fd=21))',
    'u_str ESTAB 0 0 * 400 * 500 users:(("sh",pid=43,fd=3))',
  ].join('\n');
  expect(peerInSs(listing, '200')).toBe(42);
  expect(peerInSs(listing, '999')).toBeNull();
});

it('finds the other end of a connection in what `lsof` prints on a Mac', () => {
  const listing = [
    'COMMAND     PID USER   FD   TYPE             DEVICE SIZE/OFF NODE NAME',
    'node      51234   me   20u  unix 0x6c0b2a1f8e3c0001      0t0      /Users/me/.agent-kit/service.sock',
    'node      51234   me   22u  unix 0x6c0b2a1f8e3c1a5d      0t0      /Users/me/.agent-kit/service.sock',
    'Google    51300   me   30u  unix 0x6c0b2a1f8e3c9999      0t0      ->0x6c0b2a1f8e3c7777',
    'node      51240   me   21u  unix 0x6c0b2a1f8e3c0f3d      0t0      ->0x6c0b2a1f8e3c1a5d',
  ].join('\n');
  expect(peerIn(endsIn(listing), 51234, 22)).toBe(51240);
  // Or ours names theirs.
  const named = listing.replace(
    '0t0      /Users/me/.agent-kit/service.sock\nGoogle',
    '0t0      ->0x6c0b2a1f8e3c0f3d\nGoogle'
  );
  expect(peerIn(endsIn(named), 51234, 22)).toBe(51240);
  expect(peerIn(endsIn(listing), 51234, 23)).toBeNull();
});

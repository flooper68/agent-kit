import { join } from 'node:path';
import { expect, it } from 'vitest';
import { openDb } from './db.ts';
import { createEvents, placeOf } from './events.ts';
import {
  boot,
  call,
  connect,
  home,
  log,
  raw,
  say,
  service,
  settle,
  start,
  until,
} from './harness.ts';

const kinds = () => service.events().map(({ kind }) => kind);

it('keeps what happened, also over a restart', async () => {
  const { socket } = await connect();
  const { id } = await start('crash');
  await until(id, 'failed');
  socket.close();
  expect(kinds()).toEqual([
    'started',
    'app connected',
    'program ended',
    'turn failed',
  ]);
  expect(service.events().at(-1)).toMatchObject({
    agent: 'fake',
    code: 'program ended',
  });
  expect(log).toContain('turn failed · fake · program ended');

  await service.close();
  await boot();
  expect(kinds().slice(-2)).toEqual(['stopped', 'started']);
});

it('says why a turn failed', async () => {
  const { id } = await start('fail');
  await until(id, 'failed');
  expect(service.events().at(-1)).toMatchObject({ code: 'agent said so' });
  await say(id, 'limit');
  await expect
    .poll(() => service.events().at(-1))
    .toMatchObject({ code: 'limit' });

  // What a person ends is no failure.
  const before = kinds().length;
  const other = await start('wait');
  await call('POST', `threads/${other.id}/stop`);
  await until(other.id, 'idle');
  expect(kinds()).toHaveLength(before);
});

it('says once that an app without access tries again and again', async () => {
  for (let i = 0; i < 3; i++) await raw('machine', {}, 'ak_telling_token');
  // Somebody without any token is no app.
  await fetch(`http://127.0.0.1:${service.port}/api/v1/machine`);
  const refused = service.events().filter((e) => e.kind === 'access refused');
  expect(refused).toMatchObject([{ times: 3 }]);
});

it('has nothing in it that somebody wrote or named', async () => {
  log.length = 0;
  const thread = await start('fail telling-error in /telling/path', {
    title: 'telling-title',
    folder: home,
  });
  await until(thread.id, 'failed');
  await settle();
  const told = JSON.stringify(service.events());
  for (const word of ['telling', home, thread.id, 'test'])
    expect(told).not.toContain(word);
});

it('notices that the time before had no end', () => {
  const lines: string[] = [];
  const db = openDb(join(home, 'other.db'));
  const run = () => createEvents(db, (line) => lines.push(line));
  run().start();
  const second = run();
  second.start();
  second.stop();
  run().start();
  expect(lines).toEqual([
    'started',
    'ended unexpectedly',
    'started',
    'stopped',
    'started',
  ]);

  const third = run();
  for (let i = 0; i < 80; i++)
    third.event(i % 2 ? 'machine back' : 'app connected');
  expect(third.list()).toHaveLength(50);
  db.close();
});

it('names a place only in our own code', () => {
  const error = new Error('telling');
  error.stack = `Error: telling (/own/src/telling.ts:1:1)
    at read (node:fs:12:3)
    at /home/somebody/other.js:5:6
    at async Object.run (file:///own/src/node_modules/x/index.js:1:2)
    at async go (file:///own/src/adapters/codex/index.ts:212:9)
    at /own/src/api.ts:3:4`;
  expect(placeOf(error, '/own/src')).toBe('adapters/codex/index.ts:212:9');
  expect(placeOf('telling')).toBeUndefined();
  expect(placeOf(new Error('here'))).toMatch(/^events\.test\.ts:\d+:\d+$/);
});

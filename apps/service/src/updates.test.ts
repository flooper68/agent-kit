import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import {
  boot,
  home,
  items,
  launched,
  say,
  service,
  settle,
  start,
  until,
} from './harness.ts';
import { createUpdates, scriptOf } from './updates.ts';

/** A checkout of Agent Kit, as far as the service looks. */
const checkout = () => {
  const folder = join(home, 'agent-kit');
  mkdirSync(join(folder, 'scripts'), { recursive: true });
  writeFileSync(join(folder, scriptOf()), '');
  const git = (...words: string[]) =>
    execFileSync('git', ['-C', folder, ...words], { stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  git('add', '.');
  git(
    '-c',
    'user.name=Sam',
    '-c',
    'user.email=sam@example.invalid',
    'commit',
    '-qm',
    'start'
  );
  return folder;
};
const use = (input: object) => `use service_update ${JSON.stringify(input)}`;
const said = async (id: string) =>
  (await items(id)).flatMap(({ content: c }) =>
    c.kind === 'tool' && c.name.endsWith('service_update')
      ? [c.output ?? '']
      : c.kind === 'notice'
        ? [c.text]
        : c.kind === 'user' && c.from.kind === 'outside'
          ? [`${c.from.title}: ${c.text}`]
          : []
  );
const settled = async () => {
  for (let i = 0; i < 20; i++) await settle(20);
};

it('starts the update when the turn has ended, and reports after the restart', async () => {
  const folder = checkout();
  const me = await until(
    (await start(`${use({ folder })}\nwait 300`)).id,
    'working'
  );
  await settle(100);
  // Asked, but its own turn still runs.
  expect(launched).toEqual([]);
  await until(me.id, 'idle');
  await settled();
  expect(launched).toEqual([
    {
      command: ['sh', scriptOf()],
      folder,
      log: join(home, 'update.log'),
    },
  ]);
  expect((await said(me.id)).slice(-1)[0]).toMatch(/^The update runs now\./);

  // The update restarts the service, then ends.
  await service.close();
  writeFileSync(
    join(home, 'update.log'),
    'Waiting until no thread works\ntest: updated\nother: updated\n'
  );
  writeFileSync(join(home, 'update.log.code'), '0\n');
  await boot();
  await settled();
  const last = (await said(me.id)).at(-1)!;
  expect(last).toMatch(
    /^Agent Kit update: The update you asked for is done\. This service runs Agent Kit [\d.]+\.\ntest: updated\nother: updated\nIts log: /
  );
  // It was started once only.
  expect(launched).toHaveLength(1);
});

it('says how an update failed', async () => {
  const folder = checkout();
  const me = await until((await start(use({ folder }))).id, 'idle');
  await settled();
  writeFileSync(join(home, 'update.log'), 'error: The check failed.\n');
  writeFileSync(join(home, 'update.log.code'), '1\n');
  await settled();
  expect((await said(me.id)).at(-1)).toContain(
    'failed (exit code 1). Its last lines:\n```\nerror: The check failed.\n```'
  );
});

it('takes one update at a time, from a checkout, by a thread with full access', async () => {
  const folder = checkout();
  const low = await until(
    (await start(use({ folder }), { permission: 'auto' })).id,
    'idle'
  );
  expect((await said(low.id))[0]).toContain(
    'Only a host thread with full access may ask'
  );
  const me = await until((await start(use({ folder: home }))).id, 'idle');
  expect((await said(me.id))[0]).toContain('no checkout of Agent Kit');
  await say(me.id, `${use({ folder })}\n${use({ folder })}`);
  await until(me.id, 'idle');
  await settled();
  expect((await said(me.id)).join('\n')).toContain(
    'An update was asked for already. It starts when that turn has ended.'
  );
  expect(launched).toHaveLength(1);
});

it('says when an update ended without a word, and refuses for development', async () => {
  const folder = checkout();
  const told: string[] = [];
  let alive = true;
  const updates = createUpdates({
    home,
    allowed: true,
    version: '0.0.0',
    thread: () => ({ startedAt: null, permission: 'full' }) as never,
    send: async (_, text) => void told.push(text),
    note: () => {},
    launch: () => ({ unit: 'agent-kit-update-1' }),
    runs: () => alive,
    log: () => {},
  });
  updates.ask('t_1', folder, false);
  await updates.tick();
  await updates.tick();
  expect(told).toEqual([]);
  // The computer restarted while it waited.
  alive = false;
  await updates.tick();
  expect(told[0]).toMatch(
    /^The update you asked for ended without saying how it went\.\nIts log: /
  );
  expect(() => updates.ask('t_1', folder, false)).not.toThrow();

  const development = createUpdates({
    home,
    allowed: false,
    version: '0.0.0',
    thread: () => undefined,
    send: async () => {},
    note: () => {},
    log: () => {},
  });
  expect(() => development.ask('t_1', folder, false)).toThrow(
    'for development'
  );
});

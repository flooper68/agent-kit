import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import { home, start, thread, until } from './harness.ts';
import { Busy } from './install.ts';
import { updateAll, type Target } from './remote.ts';

/** The command with a home folder of its own, where no service is installed. */
const run = (...words: string[]) =>
  new Promise<{ code: unknown; text: string }>((resolve) =>
    execFile(
      process.execPath,
      [
        // As the installed command: older Node 24 warns about SQLite.
        '--disable-warning=ExperimentalWarning',
        fileURLToPath(new URL('cli.ts', import.meta.url)),
        ...words,
      ],
      { env: { PATH: process.env.PATH, HOME: home, AGENT_KIT_HOME: home } },
      (error, out, errors) =>
        resolve({ code: error?.code ?? 0, text: out + errors })
    )
  );
const restart = async (...more: string[]) =>
  (await run('service', 'restart', ...more)).text;
const goesOn = 'The service is not installed';

it('says the one version of the service, the app and the command', async () => {
  const read = (path: string) =>
    (
      JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')) as {
        version: string;
      }
    ).version;
  const version = read('../package.json');
  expect(version).toMatch(/^\d+\.\d+\.\d+$/);
  for (const other of [
    '../../../package.json',
    '../../desktop/package.json',
    '../../../packages/protocol/package.json',
  ])
    expect(read(other)).toBe(version);
  // The service of the tests runs in the same home, with the same version.
  expect((await run('version')).text).toBe(`Agent Kit ${version}\n`);
});

it('says what works here before a restart, which --force does anyway', async () => {
  expect(await restart()).toContain(goesOn);
  const extra = { title: 'Boss' };
  const { id } = await start('wait 60000', extra);
  await until(id, 'working');
  const refused = await restart();
  expect(refused).toContain('A thread is working here:\n  “Boss” works\nWait');
  expect(refused).toContain('--force');
  expect(refused).not.toContain(goesOn);
  expect(await restart('--force')).toContain(goesOn);
  expect((await run('service', 'check')).code).toBe(3);
});

it('explains itself when it is asked to', async () => {
  for (const words of [['--help'], ['-h'], ['thread', 'start', '--help']]) {
    const { code, text } = await run(...words);
    expect(code).toBe(0);
    expect(text).toMatch(/^Agent Kit\n/);
  }
  expect((await run('nonsense')).code).toBe(1);
});

it('counts background work and open questions as work', async () => {
  const test = await start('background', { title: 'Test run' });
  await expect
    .poll(() => thread(test.id))
    .toMatchObject({ status: 'idle', background: true });
  const ask = await start('ask', { title: 'Parser', permission: 'ask' });
  await until(ask.id, 'needs_you');
  const refused = await restart();
  expect(refused).toContain('2 threads are working here:');
  expect(refused).toContain('“Test run” runs something in the background');
  expect(refused).toContain('“Parser” waits for you in its turn');

  // The app reads the same from the last line.
  const { text } = await run('service', 'restart', '--json');
  const busy = [
    { title: 'Test run', why: 'background' },
    { title: 'Parser', why: 'waits' },
  ];
  const line = text.split('\n').find((l) => l.startsWith('{"busy"'))!;
  const said = JSON.parse(line) as { busy: typeof busy };
  expect(said.busy).toHaveLength(2);
  expect(said.busy).toEqual(expect.arrayContaining(busy));
});

it('finds nothing to end in idle threads', async () => {
  await until((await start('say hello')).id, 'idle');
  const { code, text } = await run('service', 'check');
  expect(code).toBe(0);
  expect(text).toContain('Nothing works here.');
});

/** Runs the update of invented machines. Says which were updated, and the words. */
const update = async (
  machines: Record<string, Error | null | (Error | null)[]>,
  options: { force?: boolean; skipOffline?: boolean; wait?: boolean } = {}
) => {
  const updated: string[] = [];
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const targets = Object.entries(machines).map(
    ([name, problem]): Target => ({
      name,
      // A list: what it answers each time it is asked, the last one then on.
      check: async () => {
        const now = Array.isArray(problem)
          ? problem.length > 1
            ? problem.shift()
            : problem[0]
          : problem;
        if (now) throw now;
      },
      update: async () => void updated.push(name),
    })
  );
  await updateAll({ force: false, skipOffline: false, ...options }, targets, 1);
  const words = log.mock.calls.join('\n');
  log.mockRestore();
  return { updated, words };
};
afterEach(() => {
  process.exitCode = undefined;
});

it('updates all machines or, while one is busy, none', async () => {
  expect((await update({ a: null, b: null })).updated).toEqual(['a', 'b']);
  const busy = { a: null, b: new Busy('“Boss” works') };
  const { updated, words } = await update(busy, {
    skipOffline: true,
    wait: false,
  });
  expect(updated).toEqual([]);
  expect(process.exitCode).toBe(1);
  expect(words).toContain('b: “Boss” works\nNo machine was updated');
  expect((await update(busy, { force: true })).updated).toEqual(['a', 'b']);
});

it('waits until no thread works on any machine, then updates all', async () => {
  const works = new Busy('“Boss” works');
  const { updated, words } = await update({
    a: null,
    b: [works, works, new Busy('“Helper” works'), null],
  });
  expect(updated).toEqual(['a', 'b']);
  expect(process.exitCode).toBeUndefined();
  // Said once for each change of what it waits for.
  expect(words.match(/Waiting until no thread works/g)).toHaveLength(2);
  expect(words).toContain('b: “Helper” works');
});

it('leaves out a machine that is offline only when told to', async () => {
  const away = { a: null, b: new Error('It does not answer.') };
  for (const force of [false, true]) {
    const { updated, words } = await update(away, { force });
    expect(updated).toEqual([]);
    expect(words).toContain('b: It does not answer.');
    expect(words).toContain('--skip-offline');
  }
  const rest = await update(away, { skipOffline: true });
  expect(rest.updated).toEqual(['a']);
  expect(rest.words).toContain('b: not updated. It does not answer.');
  // Gone while it waited: said too.
  const works = new Busy('“Boss” works');
  const later = await update(
    { a: [works, null], b: [null, new Error('It does not answer.')] },
    { skipOffline: true }
  );
  expect(later.updated).toEqual(['a']);
  expect(later.words).toContain('b: not updated. It does not answer.');
});

it('waits for a turn that started after it asked, and runs once at a time', async () => {
  let refused = 0;
  const updated: string[] = [];
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const target: Target = {
    name: 'a',
    check: async () => {},
    update: async () => {
      if (refused++ < 2) throw new Busy('“Boss” works');
      updated.push('a');
    },
  };
  await updateAll({ force: false, skipOffline: false }, [target], 1, home);
  expect(updated).toEqual(['a']);
  writeFileSync(join(home, 'update.lock'), String(process.ppid));
  await updateAll({ force: false, skipOffline: false }, [target], 1, home);
  expect(log.mock.calls.join('\n')).toContain(
    'An update from here runs already'
  );
  expect(updated).toEqual(['a']);
  log.mockRestore();
});

import { afterEach, expect, it } from 'vitest';
import type { Machine } from '@agent-kit/protocol';
import { control } from '../control.ts';
import { call, home, meter } from '../harness.ts';
import { createMeter, watchShort } from './index.ts';
import { createJudge, type Check } from './short.ts';

const GB = 1e9;
const left = (percent: number): Check => ({
  memory: { used: 100 - percent, total: 100 },
});
const free = (gb: number, total = 1000): Check => ({
  disk: { free: gb * GB, total: total * GB },
});
const pressure = (level: number): Check => ({
  pressure: level,
  ...left(1),
});
/** One sign for each check: `m`, `d`, `md` or `-`. */
const judged = (...checks: Check[]) => {
  const judge = createJudge();
  return checks
    .map(
      (c) =>
        judge(c)
          .map((s) => s[0])
          .join('') || '-'
    )
    .join(' ');
};

afterEach(() => void (meter.numbers = {}));

it('says that memory is short after a minute, and not for a peak', () => {
  expect(judged(left(5), left(50), left(5), left(5))).toBe('- - - m');
});

it('ends only above a better limit, and after two good minutes', () => {
  const short = [left(5), left(5)];
  expect(judged(...short, left(12), left(12), left(12), left(12))).toBe(
    '- m m m m m'
  );
  expect(judged(...short, left(20), left(20), left(20))).toBe('- m m m -');
  expect(judged(...short, left(20), left(12), left(20), left(20))).toBe(
    '- m m m m m'
  );
});

it('believes macOS about its memory, not the numbers', () => {
  expect(judged(pressure(1), pressure(1))).toBe('- -');
  expect(judged(pressure(2), pressure(4))).toBe('- m');
});

it('says at once that the disk is short', () => {
  expect(judged(free(9), free(12), free(12), free(12))).toBe('d d d d');
  expect(judged(free(9), free(15), free(15), free(15))).toBe('d d d -');
  // 5% of a small disk is less than 10 GB.
  expect(judged(free(4, 64), free(3, 64))).toBe('- d');
  expect(judged({ ...free(1), ...left(1) }, { ...free(1), ...left(1) })).toBe(
    'd md'
  );
});

it('keeps its word while nothing is known', () => {
  expect(judged({}, {}, free(1), {}, {}, {})).toBe('- - d d d d');
});

it('says nothing more once it is closed, even for a check that was running', async () => {
  let answer = (_: Check) => {};
  const check = () => new Promise<Check>((resolve) => (answer = resolve));
  let changes = 0;
  const short = watchShort({ check, onChange: () => changes++ });
  short.close();
  answer(free(1));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(changes).toBe(0);
  expect(short.state()).toEqual([]);
});

it('tells the app, and not the command that agents can use', async () => {
  const short = async () => (await call<Machine>('GET', 'machine')).short;
  expect(await short()).toEqual([]);
  meter.numbers = { ...free(1), ...pressure(2) };
  await expect.poll(short).toEqual(['memory', 'disk']);
  process.env.AGENT_KIT_HOME = home;
  expect(await control('GET', 'machine')).not.toHaveProperty('short');
  delete process.env.AGENT_KIT_HOME;
  meter.numbers = { ...free(50), ...pressure(1) };
  await expect.poll(short).toEqual([]);
});

it('checks this machine', async () => {
  const { memory, disk, pressure } = await createMeter().check();
  expect(memory!.total).toBeGreaterThan(GB);
  expect(disk!.total).toBeGreaterThan(GB);
  if (process.platform === 'darwin') expect([1, 2, 4]).toContain(pressure);
});

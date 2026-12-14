import { expect, it } from 'vitest';
import {
  diskText,
  lineOf,
  memoryText,
  totalText,
  mostRoom,
  partsOf,
  percentText,
  shortText,
  withAnswer,
  type Known,
} from './resources.ts';

const GB = 1024 ** 3;

it('writes numbers short', () => {
  expect(
    [0.6, 0.999, 1.44, 19.94, 19.96, 64, 128].map((n) => memoryText(n * GB))
  ).toEqual([
    '610 MB',
    '1.0 GB',
    '1.4 GB',
    '19.9 GB',
    '20 GB',
    '64 GB',
    '128 GB',
  ]);
  expect([15.5, 16, 64].map((n) => totalText(n * GB))).toEqual([
    '15.5 GB',
    '16 GB',
    '64 GB',
  ]);
  expect([0, 7.04, 212, 1400].map((n) => diskText(n * 1e9))).toEqual([
    '0 GB',
    '7 GB',
    '212 GB',
    '1.4 TB',
  ]);
  expect([0, 0.3, 1, 33.6].map(percentText)).toEqual([
    '0%',
    '<1%',
    '1%',
    '34%',
  ]);
});

const report = (processor: number, used: number, total: number) => ({
  processor,
  memory: { used: used * GB, total: total * GB },
  idle: [],
});

it('draws the last five minutes, with a gap where nobody looked', () => {
  let known: Known | undefined;
  for (const at of [0, 150_000, 155_000, 310_000])
    known = withAnswer(known, report(at ? 50 : 0, 8, 16), at);
  expect(known!.points).toHaveLength(3);
  expect(lineOf(known!.points, 'processor')).toBe(
    'M24.3 7.0L25.1 7.0M52.0 7.0'
  );
  expect(lineOf([{ at: 1 }], 'processor')).toBe('');
});

it('names the machine with most room', () => {
  const at = 1000;
  const known = (processor: number, used: number, total: number) =>
    withAnswer(undefined, report(processor, used, total), at);
  const [small, big] = [
    { id: 'small', known: known(10, 4, 16) },
    { id: 'big', known: known(10, 20, 64) },
  ];
  expect(mostRoom([small, big], at)).toBe('big');
  expect(mostRoom([small, { id: 'big', known: known(85, 20, 64) }], at)).toBe(
    'small'
  );
  expect(mostRoom([small, { ...big, short: true }], at)).toBe('small');
  expect(mostRoom([big], at)).toBeNull();
  expect(mostRoom([big, { id: 'new', known: undefined }], at)).toBe('big');
  expect(mostRoom([small, big], at + 16_000)).toBeNull();
});

it('divides a machine into parts that add up', () => {
  const open = (id: string, agent: 'claude' | 'codex', works: boolean) => ({
    id,
    agent,
    works,
  });
  const machine = {
    ...report(50, 10, 16),
    threads: {
      a: { processor: 20, memory: 3 * GB },
      b: { processor: 1, memory: 1 * GB },
    },
    codex: { processor: 9, memory: 2 * GB },
  };
  const claude = [open('a', 'claude', true), open('b', 'claude', false)];
  const codex = [open('c', 'codex', true), open('d', 'codex', false)];

  const shared = partsOf(machine, [...claude, ...codex])!;
  expect(shared.codex).toMatchObject({ count: 2, works: true });
  expect(shared.numbersOf({ id: 'c', agent: 'codex' })).toBeUndefined();
  // The idle Codex thread has no line of its own.
  expect(shared.idle).toEqual(['b']);
  expect(shared.others).toEqual({ processor: 20, memory: 4 * GB });

  const resting = partsOf(machine, [open('c', 'codex', false), codex[1]!])!;
  expect(resting.codex!.works).toBe(false);
  expect(resting.quiet).toEqual(machine.codex);

  const alone = partsOf(machine, [...claude, codex[0]!])!;
  expect(alone.codex).toBeNull();
  expect(alone.numbersOf({ id: 'c', agent: 'codex' })).toEqual(machine.codex);
  expect(alone.others).toEqual(shared.others);
});

it('never shows less than nothing, and no number that is not known', () => {
  const open = [{ id: 'a', agent: 'claude' as const, works: true }];
  const big = { a: { memory: 20 * GB } };
  const parts = partsOf({ ...report(5, 10, 16), threads: big }, open)!;
  expect(parts.others).toEqual({ processor: 5, memory: 0 });
  expect(parts.numbersOf(open[0]!)!.processor).toBeUndefined();
  expect(partsOf({ idle: [], threads: {} }, open)!.others).toEqual({});
  // A service that knows only the machine.
  expect(partsOf(report(5, 10, 16), open)).toBeNull();
});

it('says what is short', () => {
  expect(
    [undefined, [], ['memory'], ['disk'], ['memory', 'disk']].map((s) =>
      shortText(s as never)
    )
  ).toEqual([
    null,
    null,
    'Memory is short',
    'Disk is short',
    'Memory and disk short',
  ]);
});

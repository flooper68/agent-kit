import { expect, it } from 'vitest';
import {
  diskText,
  lineOf,
  memoryText,
  mostRoom,
  percentText,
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
  expect([0, 7.04, 212, 1400].map((n) => diskText(n * 1e9))).toEqual([
    '0 GB',
    '7.0 GB',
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
  expect(mostRoom([big], at)).toBeNull();
  expect(mostRoom([big, { id: 'new', known: undefined }], at)).toBe('big');
  expect(mostRoom([small, big], at + 16_000)).toBeNull();
});

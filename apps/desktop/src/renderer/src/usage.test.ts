import { afterEach, expect, it } from 'vitest';
import type { UsageHistory, UsageRow } from '@agent-kit/protocol';
import {
  columnsOf,
  curveOf,
  dollars,
  edgesOf,
  historyOf,
  modelsOf,
  modelTitle,
  onScale,
  readSince,
  rowsOf,
  share,
  short,
  stepOf,
  typesOf,
  type Point,
  type Report,
} from './usage.ts';

const HOUR = 3_600_000;
const zone = process.env.TZ;
afterEach(() => {
  process.env.TZ = zone;
});

const row = (change: Partial<UsageRow> = {}): UsageRow => ({
  part: 0,
  kind: 'claude',
  model: 'claude-opus-5-5',
  speed: 'standard',
  input: 1,
  cached: 10,
  written: 100,
  output: 1000,
  ...change,
});
const history = (change: Partial<UsageHistory> = {}): UsageHistory => ({
  kind: 'claude',
  off: false,
  sessions: 1,
  from: 100,
  reading: null,
  problem: null,
  ...change,
});
const report = (change: Partial<Report> = {}): Report => ({
  busy: false,
  readAt: 1,
  histories: [],
  rows: [],
  edges: [],
  at: 1,
  ...change,
});

it('begins days at midnight, also when the clock changes', () => {
  process.env.TZ = 'Europe/Prague';
  const edges = edgesOf(7, new Date(2026, 9, 28, 15).getTime());
  expect(edges).toHaveLength(8);
  for (const at of edges) expect(new Date(at).getHours()).toBe(0);
  const hours = edges.slice(1).map((at, i) => (at - edges[i]!) / HOUR);
  // Summer time ended on 25 October.
  expect(hours).toEqual([24, 24, 24, 25, 24, 24, 24]);
});

it('begins hours at the hour of the person, also in zones with a half', () => {
  process.env.TZ = 'Asia/Kolkata';
  const now = new Date(2026, 11, 14, 16, 40).getTime();
  const edges = edgesOf(1, now);
  expect(edges).toHaveLength(25);
  expect(new Date(edges[23]!).getHours()).toBe(16);
  expect(new Date(edges[23]!).getMinutes()).toBe(0);
  expect((edges[0]! / HOUR) % 1).toBe(0.5);
});

it('puts an older report into the right days', () => {
  const rows = [row({ part: 0 }), row({ part: 1, output: 5 })];
  const old = report({ edges: [10, 20, 30], rows });
  expect(rowsOf([old], [20, 30, 40]).map((r) => [r.part, r.output])).toEqual([
    [0, 5],
  ]);
});

it('adds up types and models, each provider for itself', () => {
  const rows = [
    row(),
    row({ kind: 'antigravity', written: null }),
    row({ model: 'claude-opus-5-5[1m]' }),
  ];
  expect(typesOf(rows, 'tokens')).toEqual({
    input: 3,
    cached: 30,
    written: 200,
    output: 3000,
  });
  expect(
    modelsOf(rows, 'tokens').map((m) => [m.kind, m.name, m.tokens])
  ).toEqual([
    ['claude', 'Opus 5.5', 2222],
    ['antigravity', 'Opus 5.5', 1011],
  ]);
});

it('knows since when something is missing', () => {
  const reports = [
    report({ histories: [history({ from: 300, sessions: 2 })] }),
    report({
      histories: [
        history({ from: 200, problem: { since: 250, never: false } }),
      ],
    }),
    report({ histories: [history({ off: true, sessions: 0, from: null })] }),
  ];
  expect(historyOf('claude', reports)).toEqual({
    known: true,
    off: false,
    sessions: 3,
    from: 200,
    problem: 250,
    never: false,
  });
  expect(historyOf('codex', reports).known).toBe(false);
  expect(readSince([history()])).toBeNull();
  const reading = (since: number) =>
    history({ reading: { done: 1, total: 2, since } });
  expect(readSince([reading(5), reading(9), history()])).toBe(9);
});

it('has a scale with at most six lines', () => {
  for (const most of [0.004, 0.9, 3, 7, 42.48, 99, 1_234, 45e6, 1.2e9]) {
    const step = stepOf(most);
    expect(most / step).toBeLessThanOrEqual(5.2);
    expect(most / step).toBeGreaterThan(1);
  }
  expect(stepOf(42.48)).toBe(10);
  expect(stepOf(2.49)).toBe(0.5);
});

it('draws curves that stay between two neighbours', () => {
  const values = [0, 0, 8, 7.9, 0, 0, 3, 3, 100, 0];
  const points = values.map((y, i): Point => [i, y]);
  const curve = curveOf(points);
  expect(curve).toHaveLength(values.length - 1);
  curve.forEach((parts, i) => {
    const [low, high] = [values[i]!, values[i + 1]!].sort((a, b) => a - b);
    for (const [, y] of parts) {
      expect(y).toBeGreaterThanOrEqual(low! - 1e-9);
      expect(y).toBeLessThanOrEqual(high! + 1e-9);
    }
    expect(parts[2]).toEqual(points[i + 1]);
  });
  expect(curveOf([[0, 1]])).toEqual([]);
});

it('writes numbers the short way', () => {
  expect([0, 0.004, 5.5, 99.99, 1234.4].map(dollars)).toEqual([
    '$0',
    '<$0.01',
    '$5.50',
    '$99.99',
    '$1,234',
  ]);
  expect([640, 12_400, 4_210_000, 45e6, 1.111e9].map(short)).toEqual([
    '640',
    '12K',
    '4.2M',
    '45M',
    '1.11B',
  ]);
  expect([0, 2.5e6, 12.5e6, 250e3].map((x) => onScale('tokens', x))).toEqual([
    '0',
    '2.5M',
    '12.5M',
    '250K',
  ]);
  expect([0.5, 20, 2500].map((x) => onScale('cost', x))).toEqual([
    '$0.50',
    '$20',
    '$2,500',
  ]);
  expect([share(1, 300), share(1, 2), share(0, 0)]).toEqual([
    '<1%',
    '50%',
    '0%',
  ]);
});

it('names models the way people do', () => {
  expect(
    [
      'claude-opus-5-5',
      'claude-haiku-4-5-20251001',
      'claude-3-5-sonnet-20241022',
      'claude-fable-5',
      'gpt-6.1-sol',
      'gemini-4-hydrogen',
      '',
    ].map(modelTitle)
  ).toEqual([
    'Opus 5.5',
    'Haiku 4.5',
    'Sonnet 3.5',
    'Fable 5',
    'GPT-6.1-Sol',
    'Gemini 4 Hydrogen',
    'Unknown model',
  ]);
});

it('does not say 0 for a day that is not known', () => {
  const edges = [0, 10, 20, 30];
  const valuesOf = (...known: Partial<UsageHistory>[]) =>
    columnsOf(
      [row({ part: 1, input: 5, cached: 0, written: null, output: 0 })],
      edges,
      ['claude'],
      new Map([
        [
          'claude',
          historyOf(
            'claude',
            known.map((h) => report({ histories: [history(h)] }))
          ),
        ],
      ]),
      'tokens'
    ).map((c) => c.values.get('claude'));
  expect(valuesOf({ from: 12 })).toEqual([null, 5, 0]);
  // Another machine knows more.
  expect(valuesOf({ from: 12 }, { from: 3 })).toEqual([0, 5, 0]);
  expect(valuesOf({ from: 0, problem: { since: 22, never: false } })).toEqual([
    0,
    5,
    null,
  ]);
});

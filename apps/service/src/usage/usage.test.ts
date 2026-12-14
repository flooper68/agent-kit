import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { AgentKind } from '@agent-kit/protocol';
import { createUsage, type ReadHistory } from './index.ts';
import { scan, type Progress } from './scan.ts';
import { openStore } from './store.ts';

// Invented histories in the shape of the real files.

const HOUR = 3_600_000;
const day = new Date();
day.setHours(0, 0, 0, 0);
const midnight = day.getTime();
/** Yesterday at this hour. */
const at = (hour: number) => midnight - 24 * HOUR + hour * HOUR;

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'agent-kit-usage-'));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const write = (name: string, lines: unknown[], mtime?: number) => {
  const path = join(home, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
  if (mtime) utimesSync(path, mtime / 1000, mtime / 1000);
  return path;
};
const append = (path: string, ...lines: unknown[]) =>
  appendFileSync(path, lines.map((l) => `${JSON.stringify(l)}\n`).join(''));

const answer = (
  id: string,
  output: number,
  {
    hour = 10,
    session = 's1',
    usage = {},
    ...more
  }: { hour?: number; session?: string; usage?: object } & Record<
    string,
    unknown
  > = {}
) => ({
  type: 'assistant',
  timestamp: new Date(at(hour)).toISOString(),
  sessionId: session,
  requestId: `req_${id}`,
  message: {
    id,
    model: 'claude-opus-5-5',
    usage: {
      input_tokens: 2,
      cache_read_input_tokens: 1000,
      cache_creation_input_tokens: 50,
      cache_creation: {
        ephemeral_5m_input_tokens: 20,
        ephemeral_1h_input_tokens: 30,
      },
      output_tokens: output,
      speed: 'standard',
      ...usage,
    },
  },
  ...more,
});

const read = async (kind: AgentKind = 'claude', stopped?: () => boolean) => {
  const said: Progress[] = [];
  const store = join(home, 'usage.db');
  await scan(
    { store, sources: [{ kind, home }] },
    (progress) => said.push(progress),
    stopped
  );
  const db = openStore(store);
  const edges = [midnight - 24 * HOUR, midnight, midnight + 24 * HOUR];
  const result = {
    said,
    rows: db.rows([kind], { edges }),
    sessions: db.sessions(kind, edges[0]!, edges[2]!),
    history: db.history(kind),
  };
  db.close();
  return result;
};
const sum = (rows: { output: number }[]) =>
  rows.reduce((all, r) => all + r.output, 0);

it('counts an answer of Claude once, with its highest numbers', async () => {
  write('projects/one/a.jsonl', [
    { type: 'user', message: { content: 'a text with "usage" in it' } },
    answer('m1', 5),
    answer('m1', 5),
    answer('m1', 80),
    answer('m2', 10),
  ]);
  const { rows, sessions } = await read();
  expect(rows).toEqual([
    {
      part: 0,
      kind: 'claude',
      model: 'claude-opus-5-5',
      speed: 'standard',
      input: 4,
      cached: 2000,
      written: 100,
      output: 90,
    },
  ]);
  expect(sessions).toBe(1);
});

it('counts copied sessions once, and helpers of their own', async () => {
  write('projects/one/a.jsonl', [answer('m1', 10), answer('m2', 10)]);
  // A copy has a new session, and names the one it comes from.
  const forkedFrom = { sessionId: 's1' };
  write('projects/one/b.jsonl', [
    answer('m1', 10, { session: 's2', forkedFrom }),
    answer('m2', 10, { session: 's2', forkedFrom }),
    answer('m3', 10, { session: 's2' }),
  ]);
  write('projects/one/a/subagents/agent-x.jsonl', [
    answer('m4', 10, { isSidechain: true }),
  ]);
  const { rows, sessions } = await read();
  expect(sum(rows)).toBe(40);
  expect(sessions).toBe(2);
});

it('keeps speeds and unknown speeds apart, and adds the advice', async () => {
  write('projects/one/a.jsonl', [
    answer('m1', 1),
    answer('m2', 2, { usage: { speed: 'fast' } }),
    answer('m3', 4, { usage: { speed: undefined } }),
    answer('m4', 8, {
      usage: {
        iterations: [
          { type: 'message', input_tokens: 2, output_tokens: 8 },
          {
            type: 'advisor_message',
            model: 'claude-fable-5-1',
            input_tokens: 100,
            output_tokens: 16,
          },
        ],
      },
    }),
    // It is in the sum already.
    answer('m5', 32, {
      usage: {
        iterations: [
          { type: 'message', input_tokens: 2, output_tokens: 3 },
          { type: 'fallback_message', input_tokens: 2, output_tokens: 32 },
        ],
      },
    }),
  ]);
  const { rows } = await read();
  const of = (speed: string, model = 'claude-opus-5-5') =>
    sum(rows.filter((r) => r.speed === speed && r.model === model));
  expect([of('standard'), of('fast'), of('unknown')]).toEqual([41, 2, 4]);
  expect(of('standard', 'claude-fable-5-1')).toBe(16);
});

it('reads only what is new, also in the middle of an answer', async () => {
  const path = write('projects/one/a.jsonl', [answer('m1', 5)]);
  expect(sum((await read()).rows)).toBe(5);
  append(path, answer('m1', 60), answer('m2', 1));
  // A line that is being written is left for the next time.
  appendFileSync(path, JSON.stringify(answer('m3', 100)));
  expect(sum((await read()).rows)).toBe(61);
  appendFileSync(path, '\n');
  expect(sum((await read()).rows)).toBe(161);
  expect(sum((await read()).rows)).toBe(161);
  // Written anew, with other answers.
  write('projects/one/a.jsonl', [answer('m2', 1), answer('m4', 1000)]);
  expect(sum((await read()).rows)).toBe(1161);
});

it('goes on after it was stopped, the newest first', async () => {
  for (const i of [1, 2, 3])
    write(
      `projects/one/${i}.jsonl`,
      [answer(`m${i}`, 10 ** i, { session: `s${i}` })],
      at(10 + i)
    );
  let left = 2;
  const first = await read('claude', () => left-- <= 0);
  expect(sum(first.rows)).toBe(1100);
  expect(first.history.complete).toBe(false);
  expect(first.said.at(-1)).toEqual({
    kind: 'claude',
    done: 2,
    total: 3,
    since: at(11),
  });
  const second = await read();
  expect(sum(second.rows)).toBe(1110);
  expect(second.history).toMatchObject({ complete: true, problem: null });
});

it('puts an answer into the day of the person', async () => {
  write('projects/one/a.jsonl', [
    answer('m1', 1, { hour: 23.75 }),
    answer('m2', 10, { hour: 24 }),
  ]);
  const { rows } = await read();
  expect(rows.map((r) => [r.part, r.output])).toEqual([
    [0, 1],
    [1, 10],
  ]);
  // A day that begins at a quarter past, as in some zones.
  const store = openStore(join(home, 'usage.db'));
  const begin = midnight + HOUR / 4;
  const edges = [begin - 24 * HOUR, begin, begin + 24 * HOUR];
  expect(store.rows(['claude'], { edges })).toMatchObject([
    { part: 0, output: 11 },
  ]);
  store.close();
});

it('says when something does not fit, and does not guess', async () => {
  const broken = answer('m2', 1);
  (broken.message.usage as Record<string, unknown>).output_tokens = 'many';
  write('projects/one/a.jsonl', [answer('m1', 7), broken], at(12));
  const { rows, history } = await read();
  expect(sum(rows)).toBe(7);
  expect(history.problem).toBe(at(12));
});

it('says when a folder cannot be read', async () => {
  write('projects/one/a.jsonl', [answer('m1', 7)]);
  write('projects/two/b.jsonl', [answer('m2', 7)]);
  chmodSync(join(home, 'projects/two'), 0);
  const { rows, history } = await read();
  chmodSync(join(home, 'projects/two'), 0o700);
  expect(sum(rows)).toBe(7);
  expect(history.problem).not.toBeNull();
});

it('keeps the totals when Claude deletes a file, for 92 days', async () => {
  const path = write('projects/one/a.jsonl', [answer('m1', 7)]);
  await read();
  rmSync(path);
  expect(sum((await read()).rows)).toBe(7);
  const old = answer('m9', 7);
  old.timestamp = new Date(midnight - 93 * 24 * HOUR).toISOString();
  write('projects/one/b.jsonl', [old]);
  const { history } = await read();
  expect(history.from).toBe(at(10));
});

it('stores nothing of the conversation, and changes no file', async () => {
  const lines = Array.from({ length: 500 }, (_, i) =>
    answer(`m${i}`, 7, {
      hour: i / 25,
      session: `secret-session-${i}`,
      cwd: '/secret-place',
    })
  );
  const path = write('projects/secret-folder/a.jsonl', lines);
  const before = statSync(path).mtimeMs;
  await read();
  const stored = readFileSync(join(home, 'usage.db')).toString('latin1');
  expect(stored.includes('secret')).toBe(false);
  expect(statSync(path).mtimeMs).toBe(before);
});

it('shows nothing of a provider whose usage is off', async () => {
  write('projects/one/a.jsonl', [answer('m1', 7)]);
  let on = true;
  const jobs: unknown[] = [];
  const inHere: ReadHistory = (job, tell) => {
    jobs.push(job);
    return { done: scan(job, tell), stop: () => {} };
  };
  const usage = createUsage({
    home,
    kinds: ['claude'],
    setup: () => ({
      path: null,
      home,
      usage: on,
      compactAfter: null,
      signIn: 'google',
      project: null,
      location: null,
      args: [],
      env: {},
      key: null,
    }),
    read: inHere,
    log: () => {},
  });
  const edges = [midnight - 24 * HOUR, midnight + 24 * HOUR];
  expect(usage.report({ edges, read: true }).busy).toBe(true);
  await expect.poll(() => usage.report({ edges }).busy).toBe(false);
  const report = usage.report({ edges });
  expect(sum(report.rows)).toBe(7);
  expect(report.histories).toMatchObject([
    { kind: 'claude', off: false, sessions: 1, reading: null, problem: null },
  ]);
  on = false;
  const off = usage.report({ edges, read: true });
  expect(off.rows).toEqual([]);
  expect(off.histories).toMatchObject([{ off: true, sessions: 0, from: null }]);
  expect(jobs).toHaveLength(1);
  expect(() => usage.report({ edges: [2, 1] })).toThrow('in order');
  usage.close();
});

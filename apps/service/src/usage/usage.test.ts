import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { AgentKind } from '@agent-kit/protocol';
import { antigravityFile, type Invented } from './invented.ts';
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

// --- Codex

const codexLine = (type: string, payload: object, hour = 10) => ({
  timestamp: new Date(at(hour)).toISOString(),
  type,
  payload,
});
const thread = (id: string, version = '0.177.4', more = {}) =>
  codexLine('session_meta', { id, cli_version: version, ...more });
const turn = (model: string, tier: string | null = 'default') => [
  codexLine('event_msg', {
    type: 'thread_settings_applied',
    thread_settings: { model, service_tier: tier },
  }),
  codexLine('turn_context', { model }),
];
const tokens = (input: number, cached: number, output: number) => ({
  input_tokens: input,
  cached_input_tokens: cached,
  cache_write_input_tokens: 0,
  output_tokens: output,
  reasoning_output_tokens: 1,
  total_tokens: input + output,
});
const record = (id: string, output: number, more = {}) =>
  codexLine('token_usage_record', {
    response_id: id,
    usage: tokens(100, 70, output),
    ...more,
  });
const running = (total: number, last = total) =>
  codexLine('event_msg', {
    type: 'token_count',
    info: {
      total_token_usage: tokens(total * 10, 0, total),
      last_token_usage: tokens(last * 10, 0, last),
    },
  });

it('counts the records of Codex, with their speed', async () => {
  write('sessions/2026/a.jsonl', [
    thread('t1'),
    ...turn('gpt-6.1-sol'),
    record('r1', 1),
    // The running total says the same again.
    running(1),
    ...turn('gpt-6.1-sol', 'priority'),
    record('r2', 10),
    // A check by another model, with and without a record.
    record('r3', 100, { model: 'codex-auto-review' }),
    ...['r3', 'r4'].map((id) =>
      codexLine('event_msg', {
        type: 'raw_response_completed',
        response_id: id,
        guardian: { model: 'codex-auto-review' },
        token_usage: tokens(100, 70, 100),
      })
    ),
  ]);
  // A helper begins with a copy of what was before it.
  write('sessions/2026/b.jsonl', [
    thread('t2', '0.177.4', { session_id: 't1' }),
    thread('t1'),
    running(1),
    ...turn('gpt-6.1-sol'),
    record('r1', 1),
    record('r5', 1000),
  ]);
  const { rows, sessions } = await read('codex');
  expect(
    rows.map((r) => [r.model, r.speed, r.input, r.cached, r.output])
  ).toEqual([
    ['codex-auto-review', 'unknown', 60, 140, 200],
    ['gpt-6.1-sol', 'fast', 30, 70, 10],
    ['gpt-6.1-sol', 'standard', 60, 140, 1001],
  ]);
  expect(sessions).toBe(1);
});

it('counts the running totals of an older Codex once', async () => {
  const before = [
    thread('t1', '0.150.0'),
    codexLine('turn_context', { model: 'gpt-5.5' }),
    running(5),
    running(5),
    running(12, 7),
  ];
  write('sessions/a.jsonl', before, at(12));
  // Read second: what both have belongs to the session that is read first.
  write(
    'sessions/b.jsonl',
    [
      thread('t2', '0.150.0', { forked_from_id: 't1' }),
      ...before,
      running(112, 100),
    ],
    at(11)
  );
  const { rows, sessions } = await read('codex');
  expect(sum(rows)).toBe(112);
  expect(rows[0]).toMatchObject({ model: 'gpt-5.5', speed: 'unknown' });
  expect(sessions).toBe(2);
});

it('reads a file again that Codex packed, and counts it once', async () => {
  const lines = [thread('t1'), ...turn('gpt-6.1-sol'), record('r1', 5)];
  const path = write('sessions/a.jsonl', lines);
  expect(sum((await read('codex')).rows)).toBe(5);
  rmSync(path);
  const text = (lines: unknown[]) =>
    lines.map((l) => `${JSON.stringify(l)}\n`).join('');
  const packed = join(home, 'archived_sessions/a.jsonl.zst');
  mkdirSync(dirname(packed));
  writeFileSync(
    packed,
    Buffer.concat([
      zstdCompressSync(text(lines)),
      zstdCompressSync(text([record('r2', 50)])),
    ])
  );
  const { rows, history } = await read('codex');
  expect(sum(rows)).toBe(55);
  expect(history.problem).toBeNull();
  // What is not a packed file says so.
  writeFileSync(packed, 'something else');
  expect((await read('codex')).history.problem).not.toBeNull();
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

const conversation = (n: number, answers: Invented[], app = 'cli') => {
  const id = `0000000${n}-1111-4222-8333-444444444444`;
  const folder = app === 'cli' ? 'antigravity-cli' : 'antigravity';
  const path = join(home, folder, 'conversations', `${id}.db`);
  return { path, ...antigravityFile(path, answers) };
};

it('counts the answers of Antigravity once, and every try', async () => {
  conversation(1, [
    { id: 'r1', at: at(10), input: 1000, cached: 500, thought: 20, said: 30 },
    { id: 'r2', at: at(12), tries: [{ id: 'r0', input: 7, said: 1 }] },
    // After an error there are no numbers.
    { id: '', at: at(12), input: 0, thought: 0, said: 0 },
  ]).close();
  // The same answer in a conversation that goes on somewhere else.
  conversation(
    2,
    [
      { id: 'r1', at: at(10), cached: 500 },
      { id: 'r3', at: at(30), model: 'gemini-4-argon', written: 9 },
    ],
    'app'
  ).close();
  write('antigravity-cli/conversations/conversation_summaries.db', ['text']);
  const { rows, sessions, history, said } = await read('antigravity');
  expect(rows).toEqual([
    {
      part: 0,
      kind: 'antigravity',
      model: 'gemini-4-hydrogen',
      speed: 'unknown',
      input: 2007,
      cached: 500,
      written: 0,
      output: 121,
    },
    {
      part: 1,
      kind: 'antigravity',
      model: 'gemini-4-argon',
      speed: 'unknown',
      input: 1000,
      cached: 0,
      written: 9,
      output: 50,
    },
  ]);
  expect(sessions).toBe(2);
  expect(history.problem).toBeNull();
  expect(said.at(-1)).toMatchObject({ done: 2, total: 2 });
});

it('reads a conversation of Antigravity that goes on, and leaves no trace', async () => {
  const open = conversation(1, [{ id: 'r1', at: at(10) }]);
  open.add({ id: 'r2', at: null });
  const folder = dirname(open.path);
  const files = () =>
    readdirSync(folder).map((name) => {
      const { size, mtimeMs } = statSync(join(folder, name));
      return [name, size, mtimeMs];
    });
  const before = files();
  expect(before).toHaveLength(3);
  const first = await read('antigravity');
  // The second has no end yet, so its numbers can still change.
  expect(sum(first.rows)).toBe(50);
  expect(first.history.problem).toBeNull();
  expect(files()).toEqual(before);
  expect(readdirSync(home).filter((n) => n.includes('copy'))).toEqual([]);
  // Antigravity is not held up, and what it adds is found.
  open.add({ id: 'r3', at: at(11) });
  expect(sum((await read('antigravity')).rows)).toBe(100);
  open.close();
  const closed = readdirSync(folder);
  expect(closed).toHaveLength(1);
  expect(sum((await read('antigravity')).rows)).toBe(100);
  expect(readdirSync(folder)).toEqual(closed);
});

it.each<[string, (file: ReturnType<typeof conversation>) => void]>([
  [
    'numbers that do not add up',
    (f) => f.add({ id: 'x', at: at(9), odd: { 3: 999 } }),
  ],
  [
    'a number that is a text',
    (f) => f.add({ id: 'x', at: at(9), odd: { 2: 'much' } }),
  ],
  ['numbers without an answer', (f) => f.add({ id: '', at: at(9) })],
  [
    'another shape',
    (f) => f.sql.exec("INSERT INTO steps (metadata) VALUES (x'4aff')"),
  ],
  [
    'a text in place of a message',
    (f) => f.sql.exec("INSERT INTO steps (metadata) VALUES ('x')"),
  ],
  [
    'a part in another shape',
    (f) => f.add({ id: 'x', at: at(9), odd: { 11: 5 } }),
  ],
  [
    'two places that differ',
    (f) => {
      f.add({ id: 'x', at: at(9) }, { id: 'x', at: at(9), input: 7 });
    },
  ],
  [
    'a table less',
    (f) => f.sql.exec('ALTER TABLE gen_metadata RENAME TO other'),
  ],
])('does not guess about Antigravity: %s', async (_, change) => {
  const good = conversation(2, [{ id: 'r2', at: at(10) }]);
  good.close();
  const file = conversation(1, []);
  change(file);
  file.close();
  const { rows, history } = await read('antigravity');
  expect(sum(rows)).toBe(50);
  expect(history.problem).toBe(Math.floor(statSync(file.path).mtimeMs));
});

it('says that an answer of Antigravity never ended', async () => {
  const file = conversation(1, [{ id: 'r1', at: null }]);
  file.close();
  utimesSync(file.path, at(1) / 1000, at(1) / 1000);
  const { rows, history } = await read('antigravity');
  expect(rows).toEqual([]);
  expect(history.problem).toBe(at(1));
});

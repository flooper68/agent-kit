import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import type { AgentEvent, SessionConfig, Setup } from '../types.ts';
import { codexAdapter } from './index.ts';

// The real adapter with a small program in the place of Codex. Each answer it
// gives says how it was started.

let folder: string;
const setup = (value: string): Setup => ({
  path: join(folder, 'codex'),
  home: null,
  args: [`--enable=${value}`],
  env: { VALUE: value },
  usage: true,
  compactAfter: null,
  signIn: 'google',
  key: null,
  project: null,
  location: null,
});

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'agent-kit-codex-'));
  writeFileSync(
    join(folder, 'codex'),
    `#!${process.execPath}
if (process.argv[2] === '--version')
  return setTimeout(() => console.log('codex-cli 9.9.9'), 200);
const send = (m) => console.log(JSON.stringify(m));
const started = process.argv[3] + ' ' + process.env.VALUE;
const results = {
  initialize: {},
  'account/read': { account: null, requiresOpenaiAuth: false },
  'account/rateLimits/read': { rateLimits: {} },
  'model/list': {
    data: [
      {
        model: 'quick-1', displayName: 'Quick 1', description: '', hidden: false, isDefault: true,
        supportedReasoningEfforts: [],
        serviceTiers: [{ id: 'priority', name: 'Fast', description: '2x speed, increased usage' }],
      },
      { model: 'plain-1', displayName: 'Plain 1', description: '', hidden: false, isDefault: false, supportedReasoningEfforts: [], serviceTiers: [] },
    ],
    nextCursor: null,
  },
  'thread/start': { thread: { id: 'x' } },
  'turn/start': { turn: { id: 'turn' } },
};
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  // What a thread was started with, for the test to read.
  if (method === 'thread/start')
    require('node:fs').writeFileSync(require('node:path').join(__dirname, 'sent.json'), JSON.stringify(params));
  // One that hangs, and does not even end when asked.
  if (process.env.VALUE === 'hang' && method === 'thread/loaded/list') {
    process.on('SIGTERM', () => {});
    return;
  }
  if (id) send({ id, result: results[method] ?? {} });
  if (method !== 'turn/start') return;
  const tell = (method, params) => send({ method, params: { threadId: 'x', ...params } });
  tell('turn/started', { turn: { id: 'turn' } });
  setTimeout(() => {
    tell('item/completed', { turnId: 'turn', item: { type: 'agentMessage', id: 'm', text: started } });
    tell('turn/completed', { turn: { id: 'turn', status: 'completed', error: null } });
  }, 500);
});
`,
    { mode: 0o700 }
  );
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const open = async (value: string, choice: Partial<SessionConfig> = {}) => {
  const events: AgentEvent[] = [];
  const session = await codexAdapter.open(
    {
      threadId: 't',
      folder,
      model: null,
      effort: null,
      fast: false,
      permission: 'ask',
      instructions: null,
      sessionId: null,
      tools: null,
      ...choice,
    },
    setup(value),
    (event) => events.push(event)
  );
  return { events, session };
};
const types = (events: AgentEvent[]) => events.map((e) => e.type);

test('a new setup starts a new process, and an older check does not end it', async () => {
  const first = await open('one');
  // Two changes shortly after each other, each with its check, and then a turn.
  const checks = [
    codexAdapter.probe(setup('two')),
    codexAdapter.probe(setup('three')),
  ];
  const { events, session } = await open('three');
  await session.send({ text: 'hi', images: [] }, 'turn');
  await expect
    .poll(() => types(events), { timeout: 5_000 })
    .toContain('turn_ended');
  expect(types(events)).not.toContain('closed');
  expect(events).toContainEqual(
    expect.objectContaining({
      type: 'text_ended',
      text: '--enable=three three',
    })
  );
  // An open session of the old process hears that it is gone.
  expect(types(first.events)).toContain('closed');
  expect((await Promise.all(checks))[1]).toMatchObject({
    installed: true,
    version: '9.9.9',
    problem: null,
  });
  await session.close();
});

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test('a restart ends the one Codex for all threads only when it does not answer', async () => {
  const answers = await open('fine');
  const beside = await open('fine');
  await answers.session.restart!();
  expect(types(beside.events)).not.toContain('closed');
  await beside.session.close();

  const hangs = await open('hang');
  const other = await open('hang');
  const pid = hangs.session.pid!()!;
  await hangs.session.restart!();
  expect(other.events).toContainEqual({
    type: 'closed',
    error: 'Codex was restarted, because it did not answer.',
  });
  // Also when it does not listen to TERM.
  await expect.poll(() => alive(pid), { timeout: 8_000 }).toBe(false);
  const next = await open('hang');
  expect(next.session.pid!()).not.toBe(pid);
  await next.session.close();
}, 20_000);

test('asks Codex for its Fast tier only when the thread is fast, and says its words', async () => {
  const info = await codexAdapter.probe(setup('tiers'));
  expect(info.models).toMatchObject([
    { id: 'quick-1', fast: '2x speed, increased usage' },
    { id: 'plain-1' },
  ]);
  expect(info.models[1]).not.toHaveProperty('fast');
  const sent = () =>
    JSON.parse(readFileSync(join(folder, 'sent.json'), 'utf8'));
  for (const [choice, tier] of [
    [{ fast: true, model: 'quick-1' }, 'priority'],
    [{ fast: true, model: null }, 'priority'],
    [{ fast: false, model: 'quick-1' }, null],
    [{ fast: true, model: 'plain-1' }, null],
  ] as const) {
    const { session } = await open('tiers', choice);
    expect(sent().serviceTier).toBe(tier);
    await session.close();
  }
});

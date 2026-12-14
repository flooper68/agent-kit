import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { AgentEvent, Setup } from '../types.ts';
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
  'model/list': { data: [], nextCursor: null },
  'thread/start': { thread: { id: 'x' } },
  'turn/start': { turn: { id: 'turn' } },
};
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method } = JSON.parse(line);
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

const open = async (value: string) => {
  const events: AgentEvent[] = [];
  const session = await codexAdapter.open(
    {
      threadId: 't',
      folder,
      model: null,
      effort: null,
      permission: 'ask',
      instructions: null,
      sessionId: null,
      tools: null,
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

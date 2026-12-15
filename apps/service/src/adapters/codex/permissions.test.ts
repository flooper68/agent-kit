import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { PermissionLevel } from '@agent-kit/protocol';
import { codexAdapter } from './index.ts';

// The real adapter with a small program in the place of Codex, which writes
// down what it is asked.

let folder: string;
let home: string;

beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), 'agent-kit-codex-')));
  home = join(folder, 'home');
  mkdirSync(home);
  vi.stubEnv('AGENT_KIT_HOME', home);
  writeFileSync(
    join(folder, 'codex'),
    `#!${process.execPath}
const { PROFILES } = process.env;
const opened = {
  thread: { id: 'x' },
  ...(PROFILES === 'unknown' ? {} : { activePermissionProfile: { id: 'agent-kit' } }),
};
const results = {
  initialize: {},
  'account/read': { account: null, requiresOpenaiAuth: false },
  'thread/start': opened,
  'thread/resume': opened,
};
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  require('node:fs').appendFileSync(process.argv[1] + '.log', JSON.stringify({ method, params }) + '\\n');
  if (params?.permissions && PROFILES === 'refused')
    console.log(JSON.stringify({ id, error: { message: 'This permission profile is not allowed.' } }));
  else if (params?.threadId === 'gone' && method === 'thread/resume')
    console.log(JSON.stringify({ id, error: { message: 'no rollout found' } }));
  else if (id) console.log(JSON.stringify({ id, result: results[method] ?? {} }));
});
`,
    { mode: 0o700 }
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

let logged: string[];
const asked = async (
  permission: PermissionLevel,
  sessionId: string | null,
  profiles = 'known'
) => {
  logged = [];
  const session = await codexAdapter.open(
    {
      threadId: 't',
      folder,
      model: null,
      effort: null,
      fast: false,
      permission,
      instructions: null,
      sessionId,
      tools: null,
      log: (line) => logged.push(line),
    },
    {
      path: join(folder, 'codex'),
      home: null,
      args: [],
      env: { PROFILES: profiles },
      usage: true,
      compactAfter: null,
      signIn: 'google',
      key: null,
      project: null,
      location: null,
    },
    () => {}
  );
  await session.close();
  const lines = readFileSync(join(folder, 'codex.log'), 'utf8').split('\n');
  const { params } = lines
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { method: string; params: Params })
    .findLast((l) => /^thread\/(start|resume)$/.test(l.method))!;
  return params;
};
interface Params {
  threadId?: string;
  sandbox?: string;
  permissions?: string;
  config: Record<string, unknown>;
}
const profile = (network: boolean) => ({
  extends: ':workspace',
  filesystem: Object.fromEntries(
    [
      'agent-kit.db',
      'agent-kit.db-wal',
      'agent-kit.db-shm',
      'provider-secrets.json',
      'service.sock',
    ].map((name) => [join(home, name), 'deny'])
  ),
  network: { enabled: network },
});

test.each([
  ['ask', false],
  ['edits', false],
  ['auto', true],
] as const)('%s works in the folder with a profile', async (level, network) => {
  for (const sessionId of [null, 'x']) {
    const params = await asked(level, sessionId);
    expect(params.threadId).toBe(sessionId ?? undefined);
    expect(params.permissions).toBe('agent-kit');
    expect(params.config['permissions.agent-kit']).toEqual(profile(network));
    // Without this Codex refuses the first turn.
    expect(params.config.default_permissions).toBe('agent-kit');
    expect(logged).toEqual([]);
    // Codex refuses both together.
    expect(params).not.toHaveProperty('sandbox');
  }
});

test.each(['refused', 'unknown'])(
  'a thread opens without the profile when it is %s',
  async (profiles) => {
    for (const sessionId of [null, 'x', 'gone'])
      for (const level of ['ask', 'auto'] as const) {
        const params = await asked(level, sessionId, profiles);
        expect(params.threadId).toBe(sessionId === 'x' ? 'x' : undefined);
        expect(params.sandbox).toBe('workspace-write');
        expect(params).not.toHaveProperty('permissions');
        expect(params.config).not.toHaveProperty('default_permissions');
        expect(params.config['sandbox_workspace_write.network_access']).toBe(
          level === 'auto' ? true : undefined
        );
      }
  }
);

test('the log says once that the profile does not work', async () => {
  await asked('ask', null, 'refused');
  expect(logged).toEqual([
    'Codex works without our permission profile: This permission profile is not allowed.',
  ]);
  await asked('ask', null, 'refused');
  expect(logged).toEqual([]);
});

test('the commands of a thread know which thread it is', async () => {
  for (const level of ['ask', 'full'] as const) {
    const { config } = await asked(level, null);
    expect(config['shell_environment_policy.set.AGENT_KIT_THREAD']).toBe('t');
  }
});

test('full access has no profile', async () => {
  const params = await asked('full', null);
  expect(params.sandbox).toBe('danger-full-access');
  expect(params).not.toHaveProperty('permissions');
  expect(params.config).not.toHaveProperty('permissions.agent-kit');
});

test('the profile names the files in the real folder', async () => {
  const link = join(folder, 'link');
  symlinkSync(home, link);
  vi.stubEnv('AGENT_KIT_HOME', link);
  const params = await asked('ask', null);
  expect(params.config['permissions.agent-kit']).toEqual(profile(false));
});

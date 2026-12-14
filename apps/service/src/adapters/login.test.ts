import { spawn } from 'node:child_process';
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { antigravityAdapter } from './antigravity/index.ts';
import { claudeAdapter } from './claude.ts';
import { codexAdapter } from './codex/index.ts';
import type { AgentAdapter, Setup } from './types.ts';

// The sign-ins of the three programs, with scripts that say the same words.

let folder: string;
beforeEach(() => void (folder = mkdtempSync(join(tmpdir(), 'agent-kit-'))));
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const program = (text: string) => {
  const path = join(folder, 'program');
  writeFileSync(path, text);
  chmodSync(path, 0o755);
  return path;
};
const noted = () => readFileSync(join(folder, 'noted'), 'utf8').trim();
const setup = (path: string): Setup => ({
  path,
  home: null,
  usage: true,
  compactAfter: null,
  signIn: 'google',
  project: null,
  location: null,
  args: [],
  env: { NOTED: join(folder, 'noted') },
  key: null,
});
const signIn = (adapter: AgentAdapter, path: string) => {
  const said: unknown[] = [];
  const run = adapter.signIn!(setup(path), {
    link: (link) => said.push(link),
    refused: () => said.push('refused'),
    ended: (why) => said.push(why ?? 'worked'),
  });
  return { run, said };
};
const alive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

const CLAUDE = `#!/bin/sh
echo "$* $BROWSER $$" > "$NOTED"
echo "Opening browser to sign in…"
printf "If the browser didn't open, visit:\\nhttps://claude.example.com/a?b=c\\nPaste code here if prompted > "
while read -r code; do
  case "$code" in
    good*) echo "Login successful."; exit 0 ;;
    *'#'*) echo "Couldn't log in: refused" >&2; exit 1 ;;
    *) echo "That doesn't look like the full code." >&2 ;;
  esac
done
# The real one does not notice the end of its input.
sleep 60
`;

test('Claude: a link, a code, and another try for half a code', async () => {
  const { run, said } = signIn(claudeAdapter, program(CLAUDE));
  await expect.poll(() => said).toHaveLength(1);
  expect(said[0]).toEqual({ url: 'https://claude.example.com/a?b=c' });
  // It opens no browser on the machine of the service.
  expect(noted()).toMatch(/^auth login --claudeai \/\S*\/true \d+$/);
  run.finish!('half');
  await expect.poll(() => said.slice(1)).toEqual(['refused']);
  run.finish!('good#code');
  await expect.poll(() => said.slice(2)).toEqual(['worked']);
});

test('a refused code ends the program', async () => {
  const { run, said } = signIn(claudeAdapter, program(CLAUDE));
  await expect.poll(() => said).toHaveLength(1);
  run.finish!('bad#code');
  await expect.poll(() => said.slice(1)).toEqual(['code']);
});

test('Antigravity: what it logs beside the link is not read', async () => {
  const path = program(`#!/bin/sh
echo "$*" > "$NOTED"
printf 'Open this URL in a browser to sign in with Google:\\n\\n  https://google.example.com/a\\n\\nPaste the authorization code:\\n'
read -r code
echo "log: https://google.example.com/token" >&2
[ "$code" = good ]
`);
  const good = signIn(antigravityAdapter, path);
  await expect.poll(() => good.said).toHaveLength(1);
  expect(noted()).toBe('login --no-browser');
  good.run.finish!('good');
  await expect
    .poll(() => good.said)
    .toEqual([{ url: 'https://google.example.com/a' }, 'worked']);
  const bad = signIn(antigravityAdapter, path);
  await expect.poll(() => bad.said).toHaveLength(1);
  bad.run.finish!('half');
  await expect.poll(() => bad.said.slice(1)).toEqual(['code']);
});

test('a program that knows no sign-in ends it', async () => {
  const { said } = signIn(
    claudeAdapter,
    program('#!/bin/sh\necho "unknown command" >&2\nexit 1\n')
  );
  await expect.poll(() => said).toEqual(['other']);
});

const CODEX = (answer: string) => `#!${process.execPath}
const fs = require('node:fs');
const say = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
const note = (text) => fs.appendFileSync(process.env.NOTED, text + '\\n');
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  note(method);
  const login = { type: 'chatgptDeviceCode', loginId: 'l1', verificationUrl: 'https://openai.example.com/device', userCode: 'ABCD-EFGH' };
  if (method === 'account/login/start') ${answer}
  else if (id) say({ id, result: {} });
}).on('close', () => process.exit(0));
`;

test('Codex: a link and a code, and it says when it is done', async () => {
  const done = `{
    say({ id, result: login });
    setTimeout(() => say({ method: 'account/login/completed', params: { loginId: 'another', success: false } }), 20);
    setTimeout(() => say({ method: 'account/login/completed', params: { loginId: 'l1', success: true, error: null } }), 50);
  }`;
  const { run, said } = signIn(codexAdapter, program(CODEX(done)));
  expect(run.finish).toBeUndefined();
  await expect
    .poll(() => said)
    .toEqual([
      { url: 'https://openai.example.com/device', code: 'ABCD-EFGH' },
      'worked',
    ]);
});

test('Codex: says that device codes are off, and can be cancelled', async () => {
  const off = `say({ id, error: { message: 'device code login is not enabled for this server' } });`;
  const refused = signIn(codexAdapter, program(CODEX(off)));
  await expect.poll(() => refused.said).toEqual(['devices']);

  const open = signIn(
    codexAdapter,
    program(CODEX('say({ id, result: login });'))
  );
  await expect.poll(() => open.said).toHaveLength(1);
  open.run.cancel();
  await expect.poll(noted).toMatch(/account\/login\/cancel$/);
  expect(open.said).toHaveLength(1);
});

test('no program is left: after cancel, and when the service is killed', async () => {
  const { run, said } = signIn(claudeAdapter, program(CLAUDE));
  await expect.poll(() => said).toHaveLength(1);
  const first = Number(noted().split(' ').at(-1));
  expect(alive(first)).toBe(true);
  run.cancel();
  await expect.poll(() => alive(first)).toBe(false);
  expect(said).toHaveLength(1);

  const service = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { signInWithLink } from ${JSON.stringify(join(import.meta.dirname, 'login.ts'))};
      signInWithLink(
        { path: ${JSON.stringify(join(folder, 'program'))}, args: [], env: { NOTED: ${JSON.stringify(join(folder, 'noted'))} } },
        { link: () => console.log('linked'), refused() {}, ended() {} }
      );`,
    ],
    { stdio: ['ignore', 'pipe', 'inherit'] }
  );
  await new Promise((resolve) => service.stdout.once('data', resolve));
  const second = Number(noted().split(' ').at(-1));
  expect(alive(second)).toBe(true);
  service.kill('SIGKILL');
  await expect.poll(() => alive(second)).toBe(false);
});

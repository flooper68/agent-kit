import { expect, test } from 'vitest';
import { readArgs, splitArgs } from './args.ts';

test('splits words without a shell', () => {
  expect(splitArgs(`--a "b c" --d='e f' g\\ h "" "x\\"y"`)).toEqual([
    '--a',
    'b c',
    '--d=e f',
    'g h',
    '',
    'x"y',
  ]);
  expect(splitArgs('--a $(touch x); `id` > y')).toEqual([
    '--a',
    '$(touch',
    'x);',
    '`id`',
    '>',
    'y',
  ]);
  expect(() => splitArgs('--a "b')).toThrow('A quote is not closed.');
});

test('makes one word of a name and its value', () => {
  expect(readArgs('claude', '--max-turns 3 --ide --add-dir "/a b"')).toEqual([
    '--max-turns=3',
    '--ide',
    '--add-dir=/a b',
  ]);
  expect(readArgs('codex', '-c web_search=true --enable x')).toEqual([
    '--config=web_search=true',
    '--enable=x',
  ]);
  expect(readArgs('claude', '  ')).toEqual([]);
});

test('a word alone cannot become a command of the program', () => {
  expect(() => readArgs('claude', 'update')).toThrow('belongs to no argument');
  expect(() => readArgs('claude', '--add-dir a update')).toThrow('“update”');
  // As `--ide=update` the program refuses it, and does not update.
  expect(readArgs('claude', '--ide update')).toEqual(['--ide=update']);
});

test.each([
  ['claude', '--dangerously-skip-permissions'],
  ['claude', '--permission-mode bypassPermissions'],
  ['claude', '--permission-mode=bypassPermissions'],
  ['claude', '--Permission_Mode=auto'],
  ['claude', '--allowedTools Bash'],
  ['claude', '--allowed-tools=Bash'],
  ['claude', `--settings '{"permissions":{"defaultMode":"auto"}}'`],
  ['claude', '--agents {}'],
  ['claude', '--model opus'],
  ['claude', '--resume x'],
  ['claude', '--add-dir /a --session-id x'],
  ['codex', '--dangerously-bypass-approvals-and-sandbox'],
  ['codex', '--sandbox danger-full-access'],
  ['codex', '-c approval_policy=never'],
  ['codex', '--config=sandbox_mode="danger-full-access"'],
  ['codex', `-c '"approval_policy" = "never"'`],
  ['codex', '-c sandbox_workspace_write.network_access=true'],
  ['codex', '-c profiles.x.approval_policy=never'],
  ['codex', '-c mcp_servers.agent-kit.url=x'],
  ['codex', '--listen ws://0.0.0.0:1'],
  ['codex', '--startup-sign-out'],
] as const)('%s: refuses %s', (kind, text) => {
  expect(() => readArgs(kind, text)).toThrow(
    'Agent Kit or the thread decides this.'
  );
});

test('refuses short names, which can hide others', () => {
  expect(() => readArgs('claude', '-p')).toThrow('in its long form');
  expect(() => readArgs('codex', '-s danger-full-access')).toThrow('long form');
});

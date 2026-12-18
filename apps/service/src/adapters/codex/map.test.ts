import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Incoming } from '../rpc.ts';
import type { AgentEvent } from '../types.ts';
import {
  createCodexMapper,
  plainCommand,
  toCommands,
  toLimit,
  toolCall,
  toSetup,
  toUsage,
  toWindows,
} from './map.ts';
import type { RateLimitSnapshot } from './protocol/v2/RateLimitSnapshot.ts';
import type { ThreadItem } from './protocol/v2/ThreadItem.ts';

// Recorded with codex-cli 0.177.4. See scripts/fixture.ts.
const replay = (name: string, parentCall?: string) => {
  const lines = readFileSync(
    new URL(`../../../fixtures/codex/${name}.jsonl`, import.meta.url),
    'utf8'
  );
  const map = createCodexMapper();
  return lines
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Incoming)
    .filter((m) => m.id === undefined)
    .flatMap((m) => map(m.method, m.params, parentCall));
};
const of = <T extends AgentEvent['type']>(events: AgentEvent[], type: T) =>
  events.filter((e): e is Extract<AgentEvent, { type: T }> => e.type === type);

describe('What Codex has and opens', () => {
  it('keeps a page it opened as the page, and a search as the search', () => {
    const search = {
      type: 'webSearch',
      id: 'w1',
      query: 'npm pack include licence file',
    } as ThreadItem;
    expect(toolCall(search)).toMatchObject({
      name: 'WebSearch',
      input: { query: 'npm pack include licence file' },
    });
    expect(
      toolCall({
        ...search,
        action: { type: 'openPage', url: 'https://docs.example.com/pack' },
      } as ThreadItem)
    ).toMatchObject({
      name: 'WebFetch',
      input: { url: 'https://docs.example.com/pack' },
    });
  });

  it('keeps names and states of servers, skills and plugins, nothing else', () =>
    expect(
      toSetup(
        [
          { name: 'issues', runtimeStatus: 'connected', authStatus: 'oAuth' },
          { name: 'calendar', runtimeStatus: null, authStatus: 'notLoggedIn' },
          { name: 'browser', runtimeStatus: 'failed', authStatus: 'unknown' },
          { name: 'off', runtimeStatus: 'disabled', authStatus: 'unknown' },
        ],
        [
          {
            skills: [
              { name: 'triage', enabled: true },
              { name: 'unused', enabled: false },
              { name: 'app-0a1b2c:spec-to-backlog', enabled: true },
              {
                name: 'app-0a1b2c:weekly',
                enabled: true,
                interface: { displayName: 'Weekly digest' },
              },
            ],
          },
        ],
        [
          {
            plugins: [
              { name: 'docs-kit', installed: true, enabled: true },
              {
                id: 'app-0a1b2c@remote',
                name: 'app-0a1b2c',
                installed: true,
                enabled: true,
                interface: { displayName: 'Tracker' },
              },
              { name: 'other', installed: false, enabled: false },
            ],
          },
        ],
        ['/home/someone/parser/AGENTS.md']
      )
    ).toEqual({
      servers: [
        { name: 'issues', state: 'ready' },
        { name: 'calendar', state: 'sign-in' },
        { name: 'browser', state: 'failed' },
      ],
      skills: ['triage', 'Tracker:spec-to-backlog', 'Weekly digest'],
      plugins: ['docs-kit', 'Tracker'],
      files: ['/home/someone/parser/AGENTS.md'],
    }));

  it('merges Codex built-in commands with enabled skills', () => {
    const merged = toCommands(
      [{ name: 'compact', description: 'Shorten conversation' }],
      [
        {
          skills: [
            {
              name: 'review',
              enabled: true,
              shortDescription: 'Review changes',
            },
            { name: 'disabled-one', enabled: false, description: 'Ignored' },
            { name: 'compact', enabled: true, description: 'Duplicate' },
            {
              name: 'triage',
              enabled: true,
              interface: { shortDescription: 'Triage bugs' },
            },
          ],
        },
      ]
    );
    expect(merged).toEqual([
      {
        name: 'compact',
        description: 'Shorten conversation',
        kind: 'command',
      },
      { name: 'review', description: 'Review changes', kind: 'skill' },
      { name: 'triage', description: 'Triage bugs', kind: 'skill' },
    ]);
  });
});

describe('Codex notifications', () => {
  it('maps commands, declined ones too, and the text between them', () => {
    const events = replay('ask');
    expect(of(events, 'tool_started').map((e) => e.input.command)).toEqual([
      "rg --files --hidden -g AGENTS.md -g hello.txt -g ok.txt -g '!.git'",
      "printf 'hi\\n' > hello.txt",
      "node -e 'console.log(1+1)' && echo DENY-me",
      'touch ok.txt',
    ]);
    expect(of(events, 'tool_ended').map((e) => e.isError)).toEqual([
      true,
      false,
      true,
      false,
    ]);
    const streamed = of(events, 'text_delta')
      .map((e) => e.text)
      .join('');
    const whole = of(events, 'text_ended').map((e) => e.text);
    expect(whole).toHaveLength(2);
    expect(streamed).toBe(whole.join(''));
    expect(events.at(-1)).toEqual({ type: 'turn_ended', outcome: 'completed' });
  });

  it('maps a file change with its difference', () => {
    const events = replay('edits');
    const edit = of(events, 'tool_started').find((e) => e.name === 'Edit')!;
    expect(edit.input.file_path).toMatch(/^\/tmp\/work/);
    expect(edit.input.diff).toContain('@@ -1 +1 @@\n-a\n+b');
    expect(of(events, 'usage').at(-1)!.usage.total).toBe(828_400);
  });

  it('ends a stopped turn as interrupted', () => {
    expect(replay('stop').at(-1)).toEqual({
      type: 'turn_ended',
      outcome: 'interrupted',
    });
  });

  it('marks what a helper does, and ignores its turn and its context', () => {
    const events = replay('ask', 'call-1');
    expect(of(events, 'turn_ended')).toEqual([]);
    expect(of(events, 'usage')).toEqual([]);
    for (const e of of(events, 'tool_started'))
      expect(e.parentCall).toBe('call-1');
  });
});

it('reads a command out of its shell', () => {
  expect(plainCommand("/bin/zsh -lc 'ls -la'")).toBe('ls -la');
  expect(plainCommand('/bin/bash -lc "echo \\"$HOME\\""')).toBe('echo "$HOME"');
  expect(plainCommand('/bin/zsh -lc ls')).toBe('ls');
  expect(plainCommand('git status')).toBe('git status');
});

it('names the window that is used up', () => {
  const limits = {
    primary: { usedPercent: 20, windowDurationMins: 300, resetsAt: 10 },
    secondary: { usedPercent: 100, windowDurationMins: 10_080, resetsAt: 20 },
  } as RateLimitSnapshot;
  expect(toLimit(limits, 'No more.')).toEqual({
    text: 'No more.',
    resetsAt: 20_000,
  });
  expect(toLimit(null, 'No more.').resetsAt).toBeNull();
  expect(toUsage({ modelContextWindow: null } as never)).toBeNull();
});

it('names the windows by their length', () => {
  const window = (minutes: number) => ({
    usedPercent: 20,
    windowDurationMins: minutes,
    resetsAt: 1_800_000_000,
  });
  const limits = {
    primary: window(300),
    secondary: window(10_080),
  } as RateLimitSnapshot;
  expect(toWindows(limits)).toEqual([
    { name: '5 hours', percent: 20, minutes: 300, resetsAt: 1_800_000_000_000 },
    { name: 'Week', percent: 20, minutes: 10_080, resetsAt: 1_800_000_000_000 },
  ]);
  expect(toWindows(null)).toEqual([]);
});

import { describe, expect, it } from 'vitest';
import type { Thread } from '@agent-kit/protocol';
import type { Client } from './client.ts';
import { inDraft, mentionTitle, moved, toSent } from './mentions.tsx';
import { describeTool, requestTitle, toolDetails } from './tools.ts';
import {
  checkedText,
  brief,
  clock,
  dayAndTime,
  duration,
  listOf,
  mostUsed,
  noticeText,
  pathIn,
  whenText,
} from './words.ts';
import { descendants, findEntry, toTree, type Entry } from './world.ts';

it('writes times short', () => {
  expect([48_900, 134_000, 3_900_000].map(duration)).toEqual([
    '48s',
    '2m 14s',
    '1h 5m',
  ]);
  expect([5_000, 125_000, 7_200_000, 90_000_000].map(brief)).toEqual([
    '5s',
    '2m',
    '2h',
    '1d',
  ]);
  const noon = new Date(2026, 5, 10, 12).getTime();
  const day = 86_400_000;
  expect(dayAndTime(noon, noon)).toMatch(/^today at /);
  expect(dayAndTime(noon + day, noon)).toMatch(/^tomorrow at /);
  expect(dayAndTime(noon + 3 * day, noon)).toMatch(/^on \w+ at /);
});

it('writes paths and lists the way people do', () => {
  expect(pathIn('/Users/me/dev/parser', '/Users/me/dev/parser/src/a.ts')).toBe(
    'src/a.ts'
  );
  expect(pathIn('/Users/me/dev/parser', '/home/me/x')).toBe('~/x');
  expect(listOf(['A', 'B', 'C'])).toBe('A, B and C');
});

describe('tool calls', () => {
  const call = (name: string, input: Record<string, unknown>, output = '') =>
    ({ kind: 'tool', callId: 'c', name, input, output }) as const;
  it('reads as a verb and what it is about', () => {
    const edit = call('Edit', { file_path: '/w/src/a.ts' });
    expect(describeTool(edit, 'open', '/w')).toMatchObject({
      verb: 'Editing',
      arg: 'src/a.ts',
    });
    expect(
      describeTool(call('Grep', { pattern: 'x' }, 'Found 1 file'), 'done', '/w')
    ).toMatchObject({ verb: 'Searched', arg: 'x', note: '1 result' });
    expect(
      describeTool(
        call(
          'mcp__agent-kit__thread_settle',
          { thread: 'mac/t_1' },
          'Settled "Price "summary"". A scheduled message brings it back.'
        ),
        'done',
        '/w'
      )
    ).toMatchObject({ verb: 'Settled', arg: 'Price "summary"' });
    expect(
      describeTool(call('mcp__docs__find', { query: 'x' }), 'done', '/w')
    ).toMatchObject({ verb: 'docs · find', arg: 'x' });
  });
  it('shows an edit as old and new text', () => {
    const input = { file_path: '/w/a.ts', old_string: 'a', new_string: 'b' };
    expect(toolDetails('Edit', input, '/w').map((d) => d.text)).toEqual([
      'a',
      'b',
    ]);
    const request = { kind: 'approval', title: 'Edit a file', tool: 'Edit' };
    expect(requestTitle({ ...request, input } as never, '/w')).toBe(
      'Edit a.ts?'
    );
  });
});

describe('mentions', () => {
  const text = 'ask @Reviewer and @Re';
  const mentions = [
    { title: 'Re', ref: 'mac/t_1', at: 18 },
    { title: 'Reviewer', ref: 'mac/t_2', at: 4 },
  ];
  it('finds them in a draft at their places', () => {
    expect(
      inDraft(text, mentions).flatMap((p) => (p.mention ? p.text : []))
    ).toEqual(['@Reviewer', '@Re']);
  });
  it('adds the reference when it is sent', () => {
    expect(toSent(text, mentions)).toBe(
      'ask @Reviewer (mac/t_2) and @Re (mac/t_1)'
    );
  });
  it('keeps two with the same title apart, also while the text changes', () => {
    const before = '@Fix @Fix';
    const two = [
      { title: 'Fix', ref: 'mac/t_1', at: 0 },
      { title: 'Fix', ref: 'box/t_2', at: 5 },
    ];
    expect(toSent(before, two)).toBe('@Fix (mac/t_1) @Fix (box/t_2)');
    const sent = (after: string, caret: number) =>
      toSent(after, moved(two, before, after, caret));
    expect(sent('so @Fix @Fix', 3)).toBe('so @Fix (mac/t_1) @Fix (box/t_2)');
    expect(sent('@Fix or @Fix', 8)).toBe('@Fix (mac/t_1) or @Fix (box/t_2)');
    // The first one was deleted, then the second one.
    expect(sent('@Fix', 0)).toBe('@Fix (box/t_2)');
    expect(sent('@Fix ', 5)).toBe('@Fix (mac/t_1) ');
    // Changed inside, it is only text.
    expect(sent('@Fi @Fix', 3)).toBe('@Fi @Fix (box/t_2)');
    expect(sent('', 0)).toBe('');
  });
  it('can be written for every title', () => {
    expect(mentionTitle('mail @me,\n then  stop')).toBe('mail ＠me, then stop');
    expect(mentionTitle('@')).toBe('＠');
    expect(mentionTitle(' \n ')).toBe('thread');
    expect(mentionTitle('x'.repeat(200))).toHaveLength(80);
  });
});

describe('the tree of threads', () => {
  const machine = (name: string) =>
    ({ machine: { name }, connection: { id: name } }) as unknown as Client;
  const mac = machine('mac');
  const box = machine('box');
  const entry = (id: string, rest: Partial<Thread> = {}, client = mac) =>
    ({
      key: `${client.connection.id}/${id}`,
      client,
      thread: { id, parent: null, pinned: false, updatedAt: 0, ...rest },
    }) as Entry;
  const shape = (all: Entry[]) =>
    toTree(all).map((node) => [
      node.entry.thread.id,
      ...descendants(node).map((e) => e.thread.id),
    ]);

  it('puts children under their parent, also from another machine', () => {
    expect(
      shape([
        entry('a', { updatedAt: 1 }),
        entry('b', { parent: 'a', updatedAt: 9 }),
        entry('c', { parent: 'mac/a', updatedAt: 5 }, box),
        entry('d', { updatedAt: 3 }),
      ])
    ).toEqual([['d'], ['a', 'b', 'c']]);
  });
  it('lets orphans stand alone, pinned ones first', () => {
    expect(
      shape([
        entry('old', { archived: true }),
        entry('orphan', { parent: 'old', updatedAt: 2 }),
        entry('pinned', { pinned: true }),
      ])
    ).toEqual([['pinned'], ['orphan']]);
  });
  it('finds a thread by its reference', () => {
    const all = [entry('x'), entry('x', {}, box)];
    expect(findEntry(all, 'box/x')).toBe(all[1]);
    expect(findEntry(all, 'x', box)).toBe(all[1]);
    expect(findEntry(all, 'y', mac)).toBeUndefined();
  });
});

it('says when a scheduled message comes', () => {
  const days = (list: number[]) =>
    whenText({ kind: 'days', days: list, time: '08:30' });
  expect(days([5, 1, 2, 3, 4])).toBe('Monday to Friday at 08:30');
  expect(days([0, 1, 2, 3, 4, 5, 6])).toBe('Every day at 08:30');
  expect(days([0, 6])).toBe('Saturday and Sunday at 08:30');
  expect(days([1, 3, 5])).toBe('Mon, Wed and Fri at 08:30');
  expect(whenText({ kind: 'every', minutes: 45 })).toBe('Every 45 minutes');
  expect(whenText({ kind: 'every', minutes: 120 })).toBe('Every 2 hours');
});

it('names the limit that ends first', () => {
  const window = (name: string, percent: number) => ({
    name,
    percent,
    resetsAt: null,
  });
  expect(mostUsed([window('5 hours', 12), window('Week', 61.6)])).toEqual({
    text: 'Week 62% used',
    high: false,
  });
  const now = new Date(2026, 11, 14, 9).getTime();
  const resetsAt = new Date(2026, 11, 14, 17, 5).getTime();
  expect(mostUsed([{ ...window('5 hours', 80), resetsAt }], now)).toEqual({
    text: `5 hours 80% used, resets ${clock(resetsAt)}`,
    high: true,
  });
  expect(mostUsed([])).toBeNull();
});

it('says when the agent began to remember less', () => {
  const at = new Date(2026, 11, 14, 15, 10).getTime();
  // Claude also says how much it was, and the others do not.
  for (const more of ['', ' (52k → 21k tokens)'])
    expect(noticeText(`Conversation compacted${more}`, at)).toBe(
      `Conversation compacted at ${clock(at)}. The agent keeps a summary.`
    );
  expect(
    noticeText(
      'Conversation cleared. The agent starts without the messages above.',
      at
    )
  ).toBe(
    `Conversation cleared at ${clock(at)}. The agent starts without the messages above.`
  );
  expect(noticeText('Something else', at)).toBe('Something else');
});

it('says when something was checked', () => {
  const now = new Date(2026, 11, 14, 12).getTime();
  const at = (minutes: number) => checkedText(now - minutes * 60_000, now);
  expect(checkedText(null, now)).toBe('Not checked yet');
  expect(at(0.5)).toBe('Checked just now');
  expect(at(1)).toBe('Checked 1 minute ago');
  expect(at(59)).toBe('Checked 59 minutes ago');
  expect(at(120)).toMatch(/^Checked today at /);
});

import { expect, it } from 'vitest';
import type { Item, ItemContent } from '@agent-kit/protocol';
import { entryLine, outline } from './feed.ts';

let order = 0;
const item = (
  turn: number,
  content: ItemContent,
  at: number,
  state: Item['state'] = 'done'
): Item => ({
  id: `i${order}`,
  threadId: 't_1',
  order: order++,
  turn,
  state,
  content,
  createdAt: at,
  seq: order,
});
const from = { kind: 'person' } as const;
const tool = (name: string, parentCall?: string): ItemContent => ({
  kind: 'tool',
  callId: `c${order}`,
  name,
  input: {},
  output: 'ok',
  ...(parentCall && { parentCall }),
});

it('tells a thread: messages, the last words of each turn, the work between', () => {
  const items = [
    item(0, { kind: 'notice', text: '# The project', start: true }, 1),
    item(
      1,
      { kind: 'user', from, text: 'Read  the\nlexer', attachments: [] },
      2
    ),
    item(1, { kind: 'turn', model: null, endedAt: 62_003 }, 3),
    item(1, { kind: 'text', text: 'Looking.' }, 4),
    item(1, tool('Read'), 5),
    item(1, tool('Bash', 'c_helper'), 6),
    item(1, tool('mcp__agent-kit__summary_write'), 7),
    item(1, { kind: 'text', text: 'Done.' }, 8),
    item(
      2,
      {
        kind: 'user',
        from: { kind: 'thread', ref: 'mac/t_2', title: 'Lead' },
        text: 'x'.repeat(400),
        attachments: [],
      },
      9
    ),
    item(2, { kind: 'turn', model: null, endedAt: 20 }, 10),
    item(2, { kind: 'text', text: 'Yes.' }, 11),
    // A command for the program is no part of the topic.
    item(3, { kind: 'user', from, text: '/clear', attachments: [] }, 12),
    item(
      0,
      { kind: 'user', from, text: 'And then?', attachments: [] },
      12,
      'queued'
    ),
  ];
  const entries = outline(items);
  expect(entries).toEqual([
    { kind: 'in', from: null, text: 'Read the lexer', at: 2 },
    { kind: 'work', ms: 62_000, steps: 2 },
    { kind: 'summary', at: 7 },
    { kind: 'out', text: 'Done.', at: 8 },
    { kind: 'in', from: 'Lead', text: `${'x'.repeat(299)}…`, at: 9 },
    { kind: 'out', text: 'Yes.', at: 11 },
    { kind: 'in', from: null, text: 'And then?', at: 12, queued: true },
  ]);
  expect(entries.map((e) => entryLine(e, 'Builder'))).toEqual([
    'The person to you: Read the lexer',
    null,
    'You wrote your summary again.',
    'You (Builder): Done.',
    `Lead to you: ${'x'.repeat(299)}…`,
    'You (Builder): Yes.',
    'The person to you: And then?',
  ]);
});

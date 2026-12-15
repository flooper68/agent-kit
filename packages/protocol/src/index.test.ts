import { expect, it } from 'vitest';
import {
  findIn,
  fold,
  PROTOCOL_VERSION,
  tokensText,
  type Item,
  type ItemContent,
} from './index.ts';

it('has a version number', () => expect(PROTOCOL_VERSION).toBe(4));

it('writes token counts short', () => {
  expect([950, 116_500, 999_950, 1_000_000, 1_250_000].map(tokensText)).toEqual(
    ['950', '116.5K', '1M', '1M', '1.3M']
  );
});

it('folds capitals and accents for searching, and keeps the length', () => {
  const text = 'Žluťoučký KŮŇ';
  expect(fold(text)).toBe('zlutoucky kun');
  expect(fold(text)).toHaveLength(text.length);
});

it('finds the places in a thread, capitals and accents aside', () => {
  let n = 0;
  const item = (content: ItemContent, state: Item['state'] = 'done'): Item => ({
    id: `i${++n}`,
    threadId: 't',
    order: n,
    turn: 1,
    state,
    content,
    createdAt: n,
    seq: n,
  });
  const items = [
    item({
      kind: 'user',
      from: { kind: 'person' },
      text: 'Fix the Žluťoučký parser',
      attachments: [],
    }),
    item({ kind: 'reasoning', text: 'the parser, the parser' }),
    item({
      kind: 'tool',
      callId: 'a',
      name: 'Bash',
      input: { command: 'grep parser' },
      output: 'ok',
    }),
    item({
      kind: 'tool',
      callId: 'b',
      name: 'Bash',
      input: { command: 'ls' },
      output: 'PARSER.ts',
      short: true,
    }),
    item({ kind: 'text', text: 'parser inside', parentCall: 'h1' }),
    item(
      {
        kind: 'user',
        from: { kind: 'person' },
        text: 'parser later',
        attachments: [],
      },
      'queued'
    ),
    item({ kind: 'text', text: 'Done.' }),
  ];
  expect(findIn(items, 'PARSER')).toEqual({
    found: [
      { item: 'i1', in: 'text' },
      { item: 'i2', in: 'text' },
      { item: 'i3', in: 'input' },
      { item: 'i4', in: 'output' },
    ],
    helpers: 1,
    cut: true,
  });
  expect(findIn(items, 'zlutoucky').found).toEqual([
    { item: 'i1', in: 'text' },
  ]);
  expect(findIn(items, 'p').found).toEqual([]);
  expect(findIn(items, 'nowhere').found).toEqual([]);
});

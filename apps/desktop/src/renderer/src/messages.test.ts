import { describe, expect, it } from 'vitest';
import type { Item, ItemContent } from '@agent-kit/protocol';
import { toBlocks, type BlockCache } from './messages.ts';

let count = 0;
const item = (content: ItemContent, state: Item['state'] = 'done'): Item => ({
  id: `i${++count}`,
  threadId: 't',
  order: count,
  turn: 1,
  state,
  content,
  createdAt: count,
  seq: count,
});
const user = (text: string, state?: Item['state']) =>
  item(
    { kind: 'user', from: { kind: 'person' }, text, attachments: [] },
    state
  );
const tool = (callId: string, parentCall?: string, state?: Item['state']) =>
  item(
    { kind: 'tool', callId, name: 'Any', input: { command: 'ls' }, parentCall },
    state
  );

describe('toBlocks', () => {
  it('groups what the agent did between messages', () => {
    const blocks = toBlocks(
      [
        user('hello'),
        item({ kind: 'text', text: 'hi' }),
        tool('a'),
        user('more'),
        item({ kind: 'text', text: 'ok' }),
        item({ kind: 'notice', text: 'compacted' }),
        user('later', 'queued'),
        item({ kind: 'question', questions: [] }, 'open'),
      ],
      new Map()
    );
    expect(blocks.map((b) => b.kind)).toEqual([
      'item',
      'agent',
      'item',
      'agent',
      'item',
    ]);
    expect(
      blocks[1]!.kind === 'agent' && blocks[1]!.message.parts.map((p) => p.type)
    ).toEqual(['text', 'tool_invocation']);
  });

  it('shows a call that others belong to as a helper, and what it did', () => {
    const items = [
      tool('a', undefined, 'open'),
      tool('b', 'a'),
      item({ kind: 'text', text: 'found', parentCall: 'a' }),
    ];
    const [block, ...rest] = toBlocks(items, new Map());
    expect(rest).toEqual([]);
    expect(block!.kind === 'agent' && block!.message.parts).toMatchObject([
      { state: 'running', helper: { name: 'Any', latestAction: 'found' } },
    ]);
    const inside = toBlocks(items, new Map(), 'a');
    expect(
      inside[0]!.kind === 'agent' && inside[0]!.message.parts
    ).toHaveLength(2);
  });

  it('returns the same block until one of its items changes', () => {
    const cache: BlockCache = new Map();
    const items = [tool('a'), tool('b', 'a'), user('x'), tool('c')];
    const before = toBlocks(items, cache);
    expect(toBlocks(items, cache)[0]).toBe(before[0]);
    items[1] = { ...items[1]! };
    const after = toBlocks(items, cache);
    expect(after[0]).not.toBe(before[0]);
    expect(after[2]).toBe(before[2]);
  });

  it('marks a call that was cut off', () => {
    const [block] = toBlocks([tool('a', undefined, 'cancelled')], new Map());
    expect(block!.kind === 'agent' && block!.message.parts).toMatchObject([
      { state: 'error' },
      { isError: true },
    ]);
  });
});

import { describe, expect, it } from 'vitest';
import type { Item, ItemContent, Outcome } from '@agent-kit/protocol';
import { currentPlan, toRows } from './messages.ts';

let count = 0;
const item = (content: ItemContent, state: Item['state'] = 'done'): Item => ({
  id: `i${++count}`,
  threadId: 't',
  order: count,
  turn: 1,
  state,
  content,
  createdAt: count * 1000,
  seq: count,
});
const user = (text: string, state?: Item['state'], steered?: boolean) =>
  item(
    {
      kind: 'user',
      from: { kind: 'person' },
      text,
      attachments: [],
      ...(steered && { steered }),
    },
    state
  );
const turn = (
  model: string | null = null,
  outcome: Outcome | null = 'completed'
) =>
  item(
    { kind: 'turn', model, ...(outcome && { outcome, endedAt: 99_000 }) },
    outcome ? 'done' : 'open'
  );
const text = (words: string, parentCall?: string) =>
  item({ kind: 'text', text: words, parentCall });
const tool = (
  callId: string,
  name = 'Bash',
  state?: Item['state'],
  parentCall?: string
) =>
  item(
    { kind: 'tool', callId, name, input: { command: 'ls' }, parentCall },
    state
  );
const kinds = (items: Item[], within?: string) =>
  toRows(items, within).map((r) => r.kind);

describe('toRows', () => {
  it('shows a turn from its message to the copy button', () => {
    const rows = toRows([
      user('hello'),
      turn(),
      text('first'),
      tool('a'),
      text('last'),
      user('later', 'queued'),
    ]);
    expect(rows.map((r) => r.kind)).toEqual([
      'user',
      'turn',
      'text',
      'tool',
      'text',
      'end',
    ]);
    expect(rows.at(-1)).toMatchObject({ text: 'last', at: 99_000 });
  });

  it('has no copy button while the turn runs, also after a steered message', () => {
    expect(
      kinds([
        user('x'),
        turn(null, null),
        text('a'),
        user('left', undefined, true),
        text('b'),
      ])
    ).toEqual(['user', 'turn', 'text', 'user', 'text']);
  });

  it('says when the model changed, but not for the first turn', () => {
    expect(kinds([user('x'), turn('small'), user('y'), turn('large')])).toEqual(
      ['user', 'turn', 'model', 'user', 'turn']
    );
  });

  it('shows a call that others belong to as a helper, and what it did', () => {
    const items = [
      tool('a', 'Any', 'open'),
      tool('b', 'Read', 'done', 'a'),
      text('found', 'a'),
    ];
    expect(toRows(items)).toMatchObject([
      { kind: 'helper', last: { content: { text: 'found' } } },
    ]);
    expect(kinds(items, 'a')).toEqual(['tool', 'text']);
  });

  it('puts an answer to its call and keeps open requests out', () => {
    const approval = (callId: string | undefined, state: Item['state']) =>
      item(
        { kind: 'approval', title: 'Run', tool: 'Bash', input: {}, callId },
        state
      );
    const rows = toRows([
      tool('a'),
      approval('a', 'done'),
      approval('gone', 'cancelled'),
      approval(undefined, 'open'),
      item({ kind: 'question', questions: [] }, 'open'),
    ]);
    expect(rows).toMatchObject([
      { kind: 'tool', approval: { content: { callId: 'a' } } },
      { kind: 'approval' },
    ]);
  });

  it('measures thinking until the next thing happens', () => {
    const thinking = item({ kind: 'reasoning', text: 'hm' });
    const next = text('so');
    expect(toRows([thinking, next])[0]).toMatchObject({
      kind: 'thinking',
      endedAt: next.createdAt,
    });
    expect(toRows([{ ...thinking, state: 'open' }])[0]).toMatchObject({
      endedAt: null,
    });
  });
});

describe('currentPlan', () => {
  const plan = (...states: string[]) =>
    item({
      kind: 'tool',
      callId: `p${count}`,
      name: 'TodoWrite',
      input: { todos: states.map((status) => ({ content: 'Step', status })) },
    });

  it('is the last one of the latest turn', () => {
    const items = [
      turn(null, null),
      plan('in_progress', 'pending'),
      plan('completed', 'in_progress'),
    ];
    expect(currentPlan(items)).toMatchObject({ done: 1, running: true });
    expect(currentPlan([...items, turn(null, null)])).toBeNull();
  });

  it('stays after the turn only while something is open', () => {
    expect(currentPlan([turn(), plan('completed', 'pending')])).toMatchObject({
      done: 1,
      running: false,
    });
    expect(currentPlan([turn(), plan('completed')])).toBeNull();
    expect(currentPlan([turn(null, null), plan('completed')])).not.toBeNull();
    expect(currentPlan([turn(), plan()])).toBeNull();
  });
});

import { describe, expect, it } from 'vitest';
import type { Thread } from '@agent-kit/protocol';
import type { Client } from './client.ts';
import { dotOf, marksOf, strongestOf } from './When.tsx';
import {
  inbox,
  nextWaiting,
  opensInInbox,
  waitingForYou,
  type Entry,
} from './world.ts';

const at = (state: Client['state']) =>
  ({ state, name: 'mac', machine: { name: 'mac' } }) as unknown as Client;
const here = at('online');
const entry = (id: string, thread: Partial<Thread>, client = here): Entry => ({
  key: id,
  client,
  thread: {
    id,
    title: id,
    status: 'idle',
    statusReason: null,
    unread: false,
    archived: false,
    parent: null,
    startedAt: null,
    updatedAt: 0,
    schedules: [],
    ...thread,
  } as unknown as Thread,
});
const keys = (all: Entry[]) => waitingForYou(all).map((e) => e.key);

describe('who needs you', () => {
  const ask = (text: string, at: number, wanted = true) => ({
    ask: { text, wanted, at },
  });
  const all = [
    entry('failed late', { status: 'failed', updatedAt: 2 }),
    entry('asks late', { status: 'needs_you', updatedAt: 9 }),
    entry('failed early', { status: 'failed', updatedAt: 1 }),
    entry('works', { status: 'working', startedAt: 1 }),
    entry('asks early', { status: 'needs_you', updatedAt: 8 }),
    entry('its parent was told', { status: 'failed', parent: 'works' }),
    entry('away', { status: 'needs_you' }, at('offline')),
    entry('settled', { status: 'needs_you', archived: true }),
    entry('agent asked', { member: 'm1', ...ask('Merge?', 5) }),
    entry('agent told', { member: 'm1', ...ask('Done.', 0, false) }),
    entry('told and settled', { archived: true, ...ask('Done.', 0, false) }),
  ];
  const order = [
    'failed early',
    'failed late',
    'agent asked',
    'asks early',
    'asks late',
  ];

  it('has the longest wait first, and what only tells after it', () => {
    expect(keys(all)).toEqual(order);
    expect(inbox(all).map((i) => [i.entry.key, i.kind])).toEqual([
      ['failed early', 'failed'],
      ['failed late', 'failed'],
      ['agent asked', 'asked'],
      ['asks early', 'request'],
      ['asks late', 'request'],
      ['agent told', 'told'],
    ]);
  });

  it('opens a message of an agent beside the list, the rest in its thread', () => {
    const where = inbox([
      ...all,
      entry('agent failed', { status: 'failed', member: 'm1', updatedAt: 3 }),
    ]).map((i) => [i.entry.key, opensInInbox(i)]);
    expect(Object.fromEntries(where)).toEqual({
      'failed early': false,
      'failed late': false,
      'agent failed': true,
      'agent asked': true,
      'asks early': false,
      'asks late': false,
      'agent told': true,
    });
  });

  it('goes round and round, from the open thread', () => {
    const next = (open: string | null) => nextWaiting(all, open)?.entry.key;
    expect([null, 'works', ...order].map(next)).toEqual([
      'failed early',
      'failed early',
      'failed late',
      'agent asked',
      'asks early',
      'asks late',
      'failed early',
    ]);
    expect(nextWaiting([entry('idle', {})], null)).toBeUndefined();
    expect(nextWaiting([all[9]!], null)).toBeUndefined();
  });
});

describe('the dot of a thread', () => {
  const dot = (thread: Partial<Thread>) => dotOf(entry('a', thread).thread);

  it('is one at most, the strongest, and says why', () => {
    expect(
      dot({
        status: 'needs_you',
        statusReason: 'Run a command?',
        unread: true,
      })
    ).toEqual({ kind: 'needs', text: 'Needs you: Run a command' });
    expect(dot({ status: 'failed', unread: true })).toEqual({
      kind: 'failed',
      text: 'Failed',
    });
    expect(dot({ unread: true })).toEqual({ kind: 'unread', text: 'Not read' });
    expect(dot({ status: 'working', unread: true })).toBeNull();
    expect(dot({})).toBeNull();
    expect(dot({ ask: { text: 'Merge it?', wanted: true, at: 1 } })).toEqual({
      kind: 'needs',
      text: 'Waits for you: Merge it',
    });
    expect(
      dot({ ask: { text: 'Done.', wanted: false, at: 1 }, unread: true })
    ).toEqual({ kind: 'unread', text: 'Not read' });
  });

  it('of many threads: needs you, then failed, then not read; settled ones aside', () => {
    const of = (...threads: Partial<Thread>[]) =>
      strongestOf(threads.map((t, i) => entry(`t${i}`, t).thread));
    expect(
      of({ unread: true }, { status: 'failed' }, { status: 'needs_you' })
    ).toEqual({ kind: 'needs', text: '1 needs you' });
    expect(
      of({ unread: true }, { status: 'failed' }, { status: 'failed' })
    ).toEqual({ kind: 'failed', text: '2 failed' });
    // Not read counts also while it works again.
    expect(of({ unread: true }, { unread: true, status: 'working' })).toEqual({
      kind: 'unread',
      text: '2 not read',
    });
    expect(of({ unread: true, archived: true }, {})).toBeNull();
  });

  it('cuts a long reason', () => {
    const { text } = dot({ status: 'failed', statusReason: 'x'.repeat(99) })!;
    expect(text).toBe(`Failed: ${'x'.repeat(80)}…`);
  });

  it('is the strongest one of folded threads', () => {
    const below = [
      entry('a', { status: 'failed' }),
      entry('b', { status: 'working' }),
      entry('c', { status: 'working' }),
    ];
    expect(marksOf(below)?.text).toBe('1 failed');
    expect(marksOf(below.slice(1))?.text).toBe('2 work');
    expect(marksOf([...below, entry('d', { status: 'needs_you' })])?.text).toBe(
      '1 needs you'
    );
    expect(marksOf([entry('e', {})])).toBeNull();
  });
});

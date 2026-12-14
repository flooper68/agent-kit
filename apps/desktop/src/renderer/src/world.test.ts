import { describe, expect, it } from 'vitest';
import type { Thread } from '@agent-kit/protocol';
import type { Client } from './client.ts';
import { dotOf, marksOf } from './When.tsx';
import { nextWaiting, waitingForYou, type Entry } from './world.ts';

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
  const all = [
    entry('failed late', { status: 'failed', updatedAt: 2 }),
    entry('asks late', { status: 'needs_you', updatedAt: 9 }),
    entry('failed early', { status: 'failed', updatedAt: 1 }),
    entry('works', { status: 'working', startedAt: 1 }),
    entry('asks early', { status: 'needs_you', updatedAt: 8 }),
    entry('its parent was told', { status: 'failed', parent: 'works' }),
    entry('away', { status: 'needs_you' }, at('offline')),
    entry('settled', { status: 'needs_you', archived: true }),
  ];
  const order = ['asks early', 'asks late', 'failed early', 'failed late'];

  it('has those that ask first, and the longest wait first', () => {
    expect(keys(all)).toEqual(order);
  });

  it('goes round and round, from the open thread', () => {
    const next = (open: string | null) => nextWaiting(all, open)?.key;
    expect([null, 'works', ...order].map(next)).toEqual([
      'asks early',
      'asks early',
      'asks late',
      'failed early',
      'failed late',
      'asks early',
    ]);
    expect(nextWaiting([entry('idle', {})], null)).toBeUndefined();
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

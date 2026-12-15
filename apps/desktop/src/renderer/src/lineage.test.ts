import { describe, expect, it } from 'vitest';
import type { Thread } from '@agent-kit/protocol';
import type { Client } from './client.ts';
import { lineageNote, lineageOf, type Line } from './lineage.ts';
import type { Beside } from './messages.ts';
import type { Entry } from './world.ts';

const at = (state: Client['state']) =>
  ({ state, name: 'mac' }) as unknown as Client;
const here = at('online');
const entry = (id: string, thread: Partial<Thread>, client = here): Entry => ({
  key: id,
  client,
  thread: {
    id,
    title: id,
    status: 'idle',
    startedAt: null,
    updatedAt: 0,
    ...thread,
  } as unknown as Thread,
});
const helper = (id: string, state: Beside['state'], startedAt: number) =>
  ({ id, kind: 'helper', title: id, state, startedAt }) as Beside;
const names = (lines: Line[]) =>
  lines.map((l) => (l.kind === 'thread' ? l.entry.key : l.row.id));

describe('the threads of a thread', () => {
  const lineage = lineageOf(
    [
      entry('works late', { status: 'working', startedAt: 9 }),
      entry('done early', { updatedAt: 3 }),
      entry('asks', { status: 'needs_you', updatedAt: 5 }),
      entry('works early', { status: 'working', startedAt: 2 }),
      entry('failed', { status: 'failed', updatedAt: 4 }),
      entry('behind', { background: true, updatedAt: 6 }),
      entry('away', { status: 'working', startedAt: 1 }, at('offline')),
      entry('done late', { updatedAt: 8 }),
    ],
    [helper('reads', 'runs', 5), helper('read', 'finished', 7)]
  );

  it('lists what asks for you first, then what works, the oldest on top; a machine away as last known', () => {
    expect(names(lineage.active)).toEqual([
      'asks',
      'failed',
      'away',
      'works early',
      'reads',
      'works late',
      'behind',
    ]);
  });

  it('folds what ended, the newest first', () => {
    expect(names(lineage.finished)).toEqual([
      'done late',
      'read',
      'done early',
    ]);
  });

  it('shows on the card only what works or needs you, where the app sees it', () => {
    expect(names(lineage.card)).toEqual([
      'asks',
      'works early',
      'reads',
      'works late',
    ]);
    expect(lineageNote(lineage)).toBe('1 needs you · 3 running');
  });

  it('keeps a failed helper in sight, and no helper on a machine that is away', () => {
    const helpers = [helper('broke', 'failed', 1), helper('reads', 'runs', 2)];
    expect(names(lineageOf([], helpers).active)).toEqual(['broke', 'reads']);
    expect(lineageOf([], helpers, false).card).toEqual([]);
  });

  it('says nothing when nothing goes on', () => {
    const quiet = lineageOf([entry('done', {})], []);
    expect(quiet.card).toEqual([]);
    expect(lineageNote(quiet)).toBe('');
  });
});

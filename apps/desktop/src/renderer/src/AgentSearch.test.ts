import { expect, it } from 'vitest';
import type { HistoryHit } from '@agent-kit/protocol';
import { groupHits } from './AgentSearch.tsx';

const hit = (thread: string, item: string, at: number): HistoryHit => ({
  thread,
  topic: `Topic ${thread}`,
  item,
  from: null,
  text: 'tabs',
  at,
});

it('groups the lines by topic, the topic with the newest line first', () => {
  const groups = groupHits([
    hit('a', 'a1', 10),
    hit('b', 'b1', 30),
    hit('a', 'a2', 40),
    hit('b', 'b2', 20),
  ]);
  expect(groups.map((g) => [g.thread, g.hits.map((h) => h.item)])).toEqual([
    ['a', ['a2', 'a1']],
    ['b', ['b1', 'b2']],
  ]);
  expect(groupHits([])).toEqual([]);
});

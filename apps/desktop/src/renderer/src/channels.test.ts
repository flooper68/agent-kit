import { expect, it } from 'vitest';
import type { ChannelMessage } from '@agent-kit/protocol';
import {
  mergeChannelStreams,
  mergeReactions,
  reactionSummary,
} from './channels.ts';

it('merges channel streams across machines chronologically with LWW reactions', () => {
  const m1a: ChannelMessage = {
    id: 'cm_1',
    projectId: 'p_1',
    channelId: 'c_1',
    author: { kind: 'person' },
    text: 'Check parser spans',
    createdAt: 1_000,
    updatedAt: 1_000,
    reactions: [
      { emoji: '👍', by: 'person', byName: 'You', on: true, at: 1_100 },
    ],
  };
  const m1b: ChannelMessage = {
    ...m1a,
    updatedAt: 1_500,
    reactions: [
      { emoji: '👍', by: 'person', byName: 'You', on: false, at: 1_200 },
      { emoji: '👀', by: 'm_lead', byName: 'Lead', on: true, at: 1_500 },
    ],
  };
  const m2: ChannelMessage = {
    id: 'cm_2',
    projectId: 'p_1',
    channelId: 'c_1',
    replyTo: 'cm_1',
    author: { kind: 'member', id: 'm_lead', name: 'Lead' },
    text: 'On it!',
    createdAt: 2_000,
    updatedAt: 2_000,
  };

  const merged = mergeChannelStreams([[m1a], [m2, m1b]]);
  expect(merged.map((m) => m.id)).toEqual(['cm_1', 'cm_2']);
  expect(reactionSummary(merged[0]!.reactions)).toEqual([
    { emoji: '👀', count: 1, mine: false, names: ['Lead'] },
  ]);
});

it('merges seenBy receipts (earliest timestamp) and preserves attachments across machines', () => {
  const m1a: ChannelMessage = {
    id: 'cm_att',
    projectId: 'p_1',
    channelId: 'c_1',
    author: { kind: 'person' },
    text: 'Attached spec',
    createdAt: 1_000,
    updatedAt: 1_000,
    seenBy: [{ id: 'm_lead', name: 'Lead', at: 2_000 }],
    attachments: [
      { id: 'f_1', name: 'spec.txt', mimeType: 'text/plain', size: 42 },
    ],
  };
  const m1b: ChannelMessage = {
    id: 'cm_att',
    projectId: 'p_1',
    channelId: 'c_1',
    author: { kind: 'person' },
    text: 'Attached spec',
    createdAt: 1_000,
    updatedAt: 2_500,
    seenBy: [
      { id: 'm_lead', name: 'Lead', at: 1_500 },
      { id: 'm_builder', name: 'Builder', at: 2_500 },
    ],
  };
  const [merged] = mergeChannelStreams([[m1a], [m1b]]);
  expect(merged!.seenBy).toEqual([
    { id: 'm_lead', name: 'Lead', at: 1_500 },
    { id: 'm_builder', name: 'Builder', at: 2_500 },
  ]);
  expect(merged!.attachments).toEqual(m1a.attachments);
});

it('aggregates multiple reactions per emoji and flags mine', () => {
  const ops = mergeReactions(
    [{ emoji: '👍', by: 'person', byName: 'You', on: true, at: 100 }],
    [
      { emoji: '👍', by: 'm_lead', byName: 'Lead', on: true, at: 120 },
      { emoji: '🔥', by: 'm_builder', byName: 'Builder', on: true, at: 130 },
    ]
  );
  expect(reactionSummary(ops)).toEqual([
    { emoji: '👍', count: 2, mine: true, names: ['Lead', 'You'] },
    { emoji: '🔥', count: 1, mine: false, names: ['Builder'] },
  ]);
});

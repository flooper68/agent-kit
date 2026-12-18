import { expect, it } from 'vitest';
import type { Project, Thread } from '@agent-kit/protocol';
import type { Client } from './client.ts';
import { threadsOfProject } from './AllThreads.tsx';
import type { Entry } from './world.ts';

const client = {
  connection: { id: 'mac' },
  machine: { name: 'mac' },
} as unknown as Client;
const entry = (id: string, at: number, more: Partial<Thread>): Entry => ({
  key: `mac/${id}`,
  client,
  thread: {
    id,
    title: id,
    parent: null,
    updatedAt: at,
    ...more,
  } as Thread,
});
const project = {
  id: 'p_parser',
  members: [{ id: 'm_lead', name: 'Lead' }],
} as unknown as Project;

it('lists the topics and their helpers, the latest active first', () => {
  const rows = threadsOfProject(
    [
      entry('topic', 10, { project: 'p_parser', member: 'm_lead' }),
      entry('helper', 30, { project: 'p_parser', parent: 'topic' }),
      entry('deeper', 20, { project: 'p_parser', parent: 'helper' }),
      entry('other', 40, {}),
      // Started before helpers had a project: found by its topic.
      entry('older', 5, { parent: 'topic' }),
    ],
    project
  );
  expect(rows.map((r) => [r.entry.thread.id, r.agent, r.kind, r.by])).toEqual([
    ['helper', 'Lead', 'Helper', 'topic'],
    ['deeper', 'Lead', 'Helper', 'helper'],
    ['topic', 'Lead', 'Topic', null],
    ['older', 'Lead', 'Helper', 'topic'],
  ]);
});

it('resolves the channel of a channel topic', () => {
  const withChannel = {
    ...project,
    channels: [{ id: 'c_rewrite', name: 'parser-rewrite', createdAt: 1 }],
  } as unknown as Project;
  const rows = threadsOfProject(
    [
      entry('ch_topic', 20, {
        project: 'p_parser',
        member: 'm_lead',
        channel: 'c_rewrite',
      }),
      entry('dm_topic', 10, { project: 'p_parser', member: 'm_lead' }),
    ],
    withChannel
  );
  expect(rows.map((r) => [r.entry.thread.id, r.channel?.name ?? null])).toEqual(
    [
      ['ch_topic', 'parser-rewrite'],
      ['dm_topic', null],
    ]
  );
});

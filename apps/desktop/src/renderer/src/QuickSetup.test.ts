import { expect, it } from 'vitest';
import type { Machine, Thread } from '@agent-kit/protocol';
import type { Client } from './client.ts';
import { INITIAL_SETUPS, latestSetups } from './QuickSetup.tsx';
import type { Entry } from './world.ts';

function fakeClient(id: string, online = true): Client {
  const machine = {
    name: id,
    version: '0.7.0',
    home: '/work',
    folders: [],
    agents: [
      {
        kind: 'claude',
        models: [{ id: 'sonnet', name: 'Sonnet', efforts: ['medium'] }],
        permissions: ['ask', 'edits', 'all'],
        commands: [],
      },
    ],
  } as unknown as Machine;
  return {
    connection: { id, name: id, address: 'http://localhost', token: '' },
    name: id,
    state: online ? 'online' : 'offline',
    machine,
  } as unknown as Client;
}

function entry(
  client: Client,
  idx: number,
  overrides: Partial<Thread> = {}
): Entry {
  const thread = {
    id: `t_${idx}`,
    title: `Task ${idx}`,
    agent: 'claude',
    folder: `/work/repo-${idx}`,
    model: 'sonnet',
    effort: 'medium',
    permission: 'edits',
    status: 'idle',
    createdAt: 1_000 + idx * 100,
    updatedAt: 1_000 + idx * 100,
    startedAt: null,
    parent: null,
    ...overrides,
  } as unknown as Thread;
  return { key: `${client.connection.id}/${thread.id}`, client, thread };
}

it('collects more than 10 unique recent setups newest-first and supports optional cap', () => {
  const mac = fakeClient('studio-mac');
  const offline = fakeClient('old-box', false);
  const entries: Entry[] = [];
  for (let i = 1; i <= 14; i++) {
    entries.push(entry(mac, i));
  }
  // Duplicate folder+agent should collapse to the newest one, child & offline skipped.
  entries.push(entry(mac, 15, { folder: '/work/repo-14', createdAt: 9_999 }));
  entries.push(entry(mac, 16, { parent: 't_1', folder: '/work/child' }));
  entries.push(entry(offline, 17, { folder: '/work/offline' }));

  const all = latestSetups(entries);
  expect(INITIAL_SETUPS).toBe(10);
  expect(all).toHaveLength(14);
  expect(all[0]?.place.folder).toBe('/work/repo-14');
  expect(all[13]?.place.folder).toBe('/work/repo-1');

  expect(latestSetups(entries, 4)).toHaveLength(4);
});

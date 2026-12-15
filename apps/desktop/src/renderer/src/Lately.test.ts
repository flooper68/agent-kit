import { expect, it } from 'vitest';
import type { LatelyEntry } from '@agent-kit/protocol';
import type { Client } from './client.ts';
import { headOf, merge } from './Lately.tsx';

const machine = (id: string) => ({ connection: { id } }) as unknown as Client;
const mac = machine('mac');
const box = machine('box');
const message = (
  thread: string,
  from: string | null,
  to: string | null,
  at: number
): LatelyEntry => ({ kind: 'message', thread, from, to, text: 'Hi.', at });
const change: LatelyEntry = {
  kind: 'change',
  by: 'Lead',
  what: 'role',
  member: 'Builder',
  at: 15,
};

it('merges the machines by time, and shows a change both know once', () => {
  const rows = merge([
    {
      client: mac,
      lately: {
        entries: [message('t_a', 'Lead', 'Builder', 30), change],
        more: false,
      },
    },
    {
      client: box,
      lately: {
        entries: [message('t_a', null, 'Reviewer', 20), change],
        more: false,
      },
    },
  ]);
  expect(rows.map((r) => [r.client, headOf(r.entry)])).toEqual([
    [mac, 'Lead to Builder'],
    [box, 'You to Reviewer'],
    [mac, 'Lead changed the role of Builder'],
  ]);
  expect(headOf(message('t_b', 'Builder', null, 1))).toBe('Builder to You');
  expect(
    headOf({ kind: 'change', by: 'Lead', what: 'description', at: 1 })
  ).toBe('Lead changed the description');
});

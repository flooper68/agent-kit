import { expect, it } from 'vitest';
import type { Client, ClientState } from './client.ts';
import { APP, layOut, linksOf } from './links.ts';

const client = (name: string, peers: string[], state: ClientState = 'online') =>
  ({
    name,
    state,
    connection: { id: name },
    machine: { peers },
  }) as unknown as Client;
const found = (...clients: Client[]) =>
  linksOf(clients).map(({ key, state, missing }) =>
    [key, state, missing?.name].filter(Boolean).join(' ')
  );

it('finds whole, broken and uncertain links', () => {
  expect(
    found(
      client('a', ['b', 'c', 'unknown']),
      client('b', ['a']),
      client('c', [])
    )
  ).toEqual(['a|b whole', 'a|c half c']);
  // Only the side that answers counts.
  expect(found(client('a', ['b']), client('b', [], 'offline'))).toEqual([
    'a|b away',
  ]);
  expect(found(client('a', []), client('b', ['a'], 'offline'))).toEqual([]);
});

it('fits the panel, and scrolls only when it must', () => {
  const all = (n: number) =>
    Array.from({ length: n }, (_, i) =>
      Array.from({ length: n - i - 1 }, (_, k): [number, number] => [
        i,
        i + k + 1,
      ])
    ).flat();
  const room = { width: 680, height: 565 };
  for (const n of [1, 2, 4, 6]) {
    const { width, height } = layOut(n, all(n), room);
    expect([n, width, height]).toEqual([n, 680, 565]);
  }
  expect(layOut(9, all(9), room).height).toBeGreaterThan(565);

  // In a narrow panel the app moves closer, and nothing lies over it.
  const narrow = layOut(4, all(4), { width: 496, height: 565 });
  expect(narrow.width).toBe(496);
  expect(narrow.x - narrow.app.x - APP.width).toBeGreaterThanOrEqual(24);

  // No two links touch a machine at the same point.
  for (const n of [2, 6, 10]) {
    const { arcs, tops, card } = layOut(n, all(n), room);
    const points = arcs.flatMap((arc) => [arc.from, arc.to]);
    expect(new Set(points).size).toBe(points.length);
    for (const point of points)
      expect(tops.some((y) => point > y && point < y + card.height)).toBe(true);
  }
});

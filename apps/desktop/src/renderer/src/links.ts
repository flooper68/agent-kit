import type { Client } from './client.ts';

// Which machines work with each other, and where they stand on the map.

/** Two machines whose threads can start and message each other. */
export interface Link {
  key: string;
  a: Client;
  b: Client;
  /** `away`: one of them does not answer, so only the other says it. */
  state: 'whole' | 'half' | 'away';
  /** The side that does not have it, when the link is only half. */
  missing?: Client;
}

type Seen = Pick<Client, 'name' | 'state' | 'machine'>;
/** What a machine that is away said last does not count. */
const has = (one: Seen, other: Seen) =>
  one.state === 'online' && Boolean(one.machine?.peers.includes(other.name));

/** Every link once, in the order of the machines. */
export function linksOf(clients: Client[]): Link[] {
  return clients.flatMap((a, i) =>
    clients.slice(i + 1).flatMap((b): Link[] => {
      const [ab, ba] = [has(a, b), has(b, a)];
      if (!ab && !ba) return [];
      const key = `${a.connection.id}|${b.connection.id}`;
      if (a.state !== 'online' || b.state !== 'online')
        return [{ key, a, b, state: 'away' }];
      if (ab && ba) return [{ key, a, b, state: 'whole' }];
      return [{ key, a, b, state: 'half', missing: ab ? b : a }];
    })
  );
}

export const otherOf = ({ a, b }: Link, client: Client) =>
  a === client ? b : a;

// --- the places on the map

export const APP = { width: 92, height: 64 };
const GHOST = 56;
const EDGE = 16;

export interface Layout {
  /** At least the size of the room; larger when it has to scroll. */
  width: number;
  height: number;
  card: { width: number; height: number };
  /** One or two machines have room for the sign-in in words. */
  tall: boolean;
  app: { x: number; y: number };
  /** The left edge of all machines, and the top of each. */
  x: number;
  tops: number[];
  ghost: number;
  /** From the app to each machine. */
  lines: string[];
  ghostLine: string;
  arcs: { path: string; from: number; to: number }[];
}

/** How far an arc reaches out, by the number of machines it goes over. */
const reach = (span: number) => 26 + span * 30;

/** `pairs` are links between machines by their number, the smaller one first. */
export function layOut(
  count: number,
  pairs: [number, number][],
  room: { width: number; height: number },
  ghost = false
): Layout {
  const tall = count <= 2;
  const card = tall
    ? { width: 272, height: 138 }
    : { width: 232, height: count > 5 ? 58 : 66 };
  const gap = tall ? 44 : room.height < 400 || count > 5 ? 14 : 26;
  const total =
    count * card.height + (count - 1) * gap + (ghost ? gap + GHOST : 0);
  const height = Math.max(room.height, total + 2 * EDGE);
  const top = Math.round((height - total) / 2);
  const tops = Array.from(
    { length: count },
    (_, i) => top + i * (card.height + gap)
  );

  const arcRoom = Math.max(0, ...pairs.map(([i, j]) => reach(j - i)));
  const rest = room.width - 2 * EDGE - APP.width - card.width - arcRoom;
  const between = Math.min(100, Math.max(24, rest));
  const used = APP.width + between + card.width + arcRoom;
  const width = Math.max(room.width, used + 2 * EDGE);
  const left = Math.round((width - used) / 2);
  const x = left + APP.width + between;
  const middle = Math.round((tops[0]! + tops.at(-1)! + card.height) / 2);

  const line = (from: number, to: number) => {
    const start = left + APP.width;
    const bend = between * 0.56;
    return `M${start} ${from}C${start + bend} ${from} ${x - bend} ${to} ${x} ${to}`;
  };
  const right = x + card.width;
  /** Where a link touches a machine: those that go down below, the others above. */
  const touch = (at: number, pair: [number, number]) => {
    const down = pair[0] === at;
    const span = ([i, j]: [number, number]) => j - i;
    const place = pairs
      .filter((p) => p[down ? 0 : 1] === at)
      .sort((p, q) => span(p) - span(q))
      .indexOf(pair);
    const all = pairs.filter((p) => p.includes(at)).length;
    const space = card.height - 18;
    const out = space / 2 - (tall ? 17 : 0) - place * Math.min(8, space / all);
    return tops[at]! + card.height / 2 + (down ? out : -out);
  };
  return {
    width,
    height,
    card,
    tall,
    app: { x: left, y: middle - APP.height / 2 },
    x,
    tops,
    ghost: tops.at(-1)! + card.height + gap,
    lines: tops.map((y, i) =>
      line(middle + (i - (count - 1) / 2) * 7, y + card.height / 2)
    ),
    ghostLine: line(middle + 6, tops.at(-1)! + card.height + gap + GHOST / 2),
    arcs: pairs.map((pair) => {
      const [from, to] = [touch(pair[0], pair), touch(pair[1], pair)];
      const bend = right + reach(pair[1] - pair[0]) * 1.33;
      return {
        from,
        to,
        path: `M${right} ${from}C${bend} ${from} ${bend} ${to} ${right} ${to}`,
      };
    }),
  };
}

import { createContext, useContext } from 'react';
import type { AgentKind, Thread } from '@agent-kit/protocol';
import type { Client } from './client.ts';
import { count } from './words.ts';

/** A thread and the machine it lives on. */
export interface Entry {
  key: string;
  client: Client;
  thread: Thread;
}

export const keyOf = (client: Client, thread: Pick<Thread, 'id'>) =>
  `${client.connection.id}/${thread.id}`;

const machineOf = ({ client }: Entry) =>
  client.machine?.name ?? client.connection.id;

/** How agents write it down: `machine/id`. */
export const refOf = (entry: Entry) => `${machineOf(entry)}/${entry.thread.id}`;

/** Finds `machine/id`, and `id` on the machine of `near`. */
export function findEntry(all: Entry[], ref: string, near?: Client) {
  const text = ref.trim().replace(/^@/, '');
  const [machine, id] = text.includes('/')
    ? [text.slice(0, text.indexOf('/')), text.slice(text.indexOf('/') + 1)]
    : [null, text];
  // An old name of a machine still leads to it.
  const named = ({ client }: Entry) =>
    client.name === machine ||
    Boolean(client.machine?.formerNames?.includes(machine!));
  return (
    all.find((e) => refOf(e) === text) ??
    (machine === null
      ? all.find((e) => e.client === near && e.thread.id === id)
      : all.find((e) => e.thread.id === id && named(e)))
  );
}

const byActivity = (a: Entry, b: Entry) =>
  Number(b.thread.pinned) - Number(a.thread.pinned) ||
  b.thread.updatedAt - a.thread.updatedAt;

export interface Node {
  entry: Entry;
  children: Node[];
}

/**
 * Threads under the threads that started them. A thread stands by itself when
 * its parent is gone or settled.
 */
export function toTree(all: Entry[], order = byActivity): Node[] {
  const shown = all.filter((e) => !e.thread.archived).sort(order);
  const nodes = new Map(
    shown.map((entry) => [entry.key, { entry, children: [] as Node[] }])
  );
  return [...nodes.values()].filter((node) => {
    const { client, thread } = node.entry;
    if (!thread.parent) return true;
    const parent = findEntry(shown, thread.parent, client);
    if (!parent || parent.key === node.entry.key) return true;
    nodes.get(parent.key)!.children.push(node);
    return false;
  });
}

/** The threads that each thread started, without the settled ones. */
export function startedBy(all: Entry[]) {
  const started = new Map<string, Entry[]>();
  for (const entry of all) {
    const { client, thread } = entry;
    if (!thread.parent || thread.archived) continue;
    const parent = findEntry(all, thread.parent, client);
    if (!parent || parent === entry) continue;
    started.set(parent.key, [...(started.get(parent.key) ?? []), entry]);
  }
  return started;
}

export const descendants = (node: Node): Entry[] =>
  node.children.flatMap((child) => [child.entry, ...descendants(child)]);

/** The threads that this one started, and those that they started. */
export const threadsBelow = (all: Entry[], key: string): Entry[] =>
  all
    .filter(
      (e) =>
        e.thread.parent &&
        findEntry(all, e.thread.parent, e.client)?.key === key
    )
    .flatMap((e) => [e, ...threadsBelow(all, e.key)]);

/** Whether something goes on there, in a turn or in the background. */
export const isActive = ({ thread }: Entry) =>
  thread.status === 'working' ||
  thread.status === 'needs_you' ||
  Boolean(thread.background);

/** The message that lets a thread go on by itself after a limit. */
export const resumeOf = ({ status, schedules }: Thread) =>
  status === 'failed' ? schedules.find((s) => s.resume) : undefined;

/** How many threads do what, for a sentence. */
export const doing = (entries: Entry[], needs: number) => {
  const working = entries.filter((e) => e.thread.status === 'working').length;
  const behind = entries.filter((e) => e.thread.background).length;
  const say = (n: number, one: string, more: string) =>
    n ? [[n, n === 1 ? one : more] as const] : [];
  return [
    ...say(working, 'works', 'work'),
    ...say(behind, 'runs in the background', 'run in the background'),
    ...say(needs, 'needs you', 'need you'),
  ].map(([n, does], i) => `${i ? n : count(n, 'thread')} ${does}`);
};

/**
 * A thread that failed and that nobody will wake: it has no parent, nothing
 * that it started still works, and no message comes by itself.
 */
const standsStill = (
  { key, thread }: Entry,
  all: Entry[],
  started: () => Map<string, Entry[]>
) => {
  if (
    thread.status !== 'failed' ||
    thread.background ||
    thread.schedules.some((s) => s.resume)
  )
    return false;
  const { parent } = thread;
  // A parent on another machine that this app does not know was told.
  if (
    parent &&
    (parent.includes('/') || all.some((e) => e.thread.id === parent))
  )
    return false;
  const works = (key: string, depth = 0): boolean =>
    depth < 20 &&
    (started().get(key) ?? []).some(
      (e) => isActive(e) || works(e.key, depth + 1)
    );
  return !works(key);
};

/**
 * The threads that go on only when a person does something: first those with
 * a request, then those that failed, and the longest wait first.
 */
export function waitingForYou(all: Entry[]) {
  let found: Map<string, Entry[]> | undefined;
  const started = () => (found ??= startedBy(all));
  const failed = (e: Entry) => Number(e.thread.status === 'failed');
  return all
    .filter(
      (e) =>
        e.client.state === 'online' &&
        !e.thread.archived &&
        (e.thread.status === 'needs_you' || standsStill(e, all, started))
    )
    .sort(
      (a, b) => failed(a) - failed(b) || a.thread.updatedAt - b.thread.updatedAt
    );
}

/** The one after the open thread, round and round. */
export function nextWaiting(all: Entry[], open: string | null) {
  const waiting = waitingForYou(all);
  const at = waiting.findIndex((e) => e.key === open);
  return waiting[(at + 1) % waiting.length];
}

/** What every screen may need to know about the other threads. */
export interface World {
  all: Entry[];
  /** With an item, at that place of the conversation. */
  open: (key: string, itemId?: string) => void;
  /** The page that says how much of each subscription is used. */
  openLimits: () => void;
  /** The page that says what runs on each machine. */
  openOverview: () => void;
  openSignIn: (client: Client, kind: AgentKind) => void;
}
export const WorldContext = createContext<World>({
  all: [],
  open: () => {},
  openLimits: () => {},
  openOverview: () => {},
  openSignIn: () => {},
});
export const useWorld = () => useContext(WorldContext);

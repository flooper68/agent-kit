import { createContext, useContext } from 'react';
import type { Thread } from '@agent-kit/protocol';
import type { Client } from './client.ts';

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

/** Finds `machine/id`, and `id` or a name on the machine of `near`. */
export function findEntry(all: Entry[], ref: string, near?: Client) {
  const text = ref.trim().replace(/^@/, '');
  return (
    all.find((e) => refOf(e) === text) ??
    all.find((e) => e.client === near && e.thread.id === text) ??
    all.find(
      (e) =>
        (!near || e.client === near) &&
        e.thread.name?.toLowerCase() === text.toLowerCase()
    )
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
 * its parent is gone or archived, and so does a named agent.
 */
export function toTree(all: Entry[], order = byActivity): Node[] {
  const shown = all.filter((e) => !e.thread.archived).sort(order);
  const nodes = new Map(
    shown.map((entry) => [entry.key, { entry, children: [] as Node[] }])
  );
  return [...nodes.values()].filter((node) => {
    const { client, thread } = node.entry;
    if (!thread.parent || thread.name) return true;
    const parent = findEntry(shown, thread.parent, client);
    if (!parent || parent.key === node.entry.key) return true;
    nodes.get(parent.key)!.children.push(node);
    return false;
  });
}

export const descendants = (node: Node): Entry[] =>
  node.children.flatMap((child) => [child.entry, ...descendants(child)]);

/** What every screen may need to know about the other threads. */
export interface World {
  all: Entry[];
  /** With an item, at that place of the conversation. */
  open: (key: string, itemId?: string) => void;
}
export const WorldContext = createContext<World>({ all: [], open: () => {} });
export const useWorld = () => useContext(WorldContext);

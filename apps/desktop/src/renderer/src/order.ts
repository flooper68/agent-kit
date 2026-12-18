// The order a person gives to rows of the sidebar. It is a list of keys. A row
// whose key the list does not know yet is new: it stands first or last, and
// is written into the list at that place.

/** The items in the order of `order`; those it does not know first or last. */
export function arrange<T>(
  items: T[],
  keyOf: (item: T) => string,
  order: string[],
  fresh: 'first' | 'last'
): T[] {
  const at = new Map(order.map((key, i) => [key, i]));
  const known = items.filter((item) => at.has(keyOf(item)));
  const unknown = items.filter((item) => !at.has(keyOf(item)));
  known.sort((a, b) => at.get(keyOf(a))! - at.get(keyOf(b))!);
  return fresh === 'first' ? [...unknown, ...known] : [...known, ...unknown];
}

/**
 * The list with the new keys at their place. Keys of rows that are not shown
 * now stay, as their machine may only be away.
 */
export function withNew(
  order: string[],
  shown: string[],
  fresh: 'first' | 'last'
): string[] {
  const known = new Set(order);
  const added = shown.filter((key) => !known.has(key));
  if (!added.length) return order;
  return fresh === 'first' ? [...added, ...order] : [...order, ...added];
}

/**
 * Puts `key` among the `shown` keys just before `before`, or after the last
 * one when `before` is null, and gives the whole stored order with it. The
 * keys that are not shown keep their places. `order` holds every shown key.
 */
export function moveTo(
  order: string[],
  shown: string[],
  key: string,
  before: string | null
): string[] {
  const base = order.includes(key) ? order : [...order, key];
  const rest = shown.filter((k) => k !== key);
  const at = before === null ? -1 : rest.indexOf(before);
  const list =
    at < 0 ? [...rest, key] : [...rest.slice(0, at), key, ...rest.slice(at)];
  // The shown keys take the places that shown keys had, in their new order.
  const visible = new Set(list);
  let next = 0;
  return base.map((k) => (visible.has(k) ? list[next++]! : k));
}

/** One place up or down in the shown keys, or nothing at an end. */
export function step(
  shown: string[],
  key: string,
  by: -1 | 1
): { before: string | null } | null {
  const i = shown.indexOf(key);
  const to = i + by;
  if (i < 0 || to < 0 || to >= shown.length) return null;
  // Before the one after the new place.
  const rest = shown.filter((k) => k !== key);
  return { before: rest[to] ?? null };
}

/** Stored on this computer: the threads of Threads, Pinned, and Projects. */
export const THREAD_ORDER = 'thread-order';
export const PIN_ORDER = 'pin-order';
export const PROJECT_ORDER = 'project-order';

/**
 * The top level of the sidebar: the pinned threads in their order, the new
 * ones last, and the others in theirs, the new ones first.
 */
export function topLevel<T>(
  nodes: T[],
  keyOf: (node: T) => string,
  pinnedOf: (node: T) => boolean,
  pinOrder: string[],
  threadOrder: string[]
) {
  return {
    pinned: arrange(nodes.filter(pinnedOf), keyOf, pinOrder, 'last'),
    threads: arrange(
      nodes.filter((node) => !pinnedOf(node)),
      keyOf,
      threadOrder,
      'first'
    ),
  };
}

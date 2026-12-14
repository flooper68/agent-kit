import type { Item, ItemContent } from '@agent-kit/protocol';
import { aboutPlan, changesPlan, toolName } from './tools.ts';

type Of<K extends ItemContent['kind']> = Item & {
  content: Extract<ItemContent, { kind: K }>;
};
export const isKind = <K extends ItemContent['kind']>(
  item: Item | undefined,
  kind: K
): item is Of<K> => item?.content.kind === kind;

/** What the conversation shows, one under the other. */
export type Row = { key: string } & (
  | { kind: 'user'; item: Of<'user'> }
  | { kind: 'turn'; item: Of<'turn'> }
  | { kind: 'text'; item: Of<'text'> }
  | { kind: 'thinking'; item: Of<'reasoning'>; endedAt: number | null }
  | { kind: 'tool'; item: Of<'tool'>; approval?: Of<'approval'> }
  /** A helper agent inside the turn, with the last thing it did. */
  | { kind: 'helper'; item: Of<'tool'>; last?: Item }
  /** A thread that this one started, or wrote to. */
  | { kind: 'thread'; item: Of<'tool'> }
  | { kind: 'approval'; item: Of<'approval'> }
  | { kind: 'question'; item: Of<'question'> }
  | { kind: 'notice'; text: string; at: number }
  | { kind: 'model'; model: string | null }
  | { kind: 'error'; item: Of<'error'> }
  /** Under the last thing said in a turn that has ended. */
  | { kind: 'end'; text: string; at: number }
);

const parentOf = ({ content }: Item) =>
  'parentCall' in content ? content.parentCall : undefined;

export const inOrder = (items: Iterable<Item>) =>
  [...items].sort((a, b) => a.order - b.order);

const latestTurn = (all: Iterable<Item>) => {
  const items = inOrder(all).filter((i) => i.state !== 'queued');
  const at = items.findLastIndex((i) => isKind(i, 'turn'));
  return at < 0 ? [] : items.slice(at);
};

export interface Step {
  text: string;
  status: 'pending' | 'in_progress' | 'completed';
}

/**
 * What the agent means to do, when the latest turn changed it. Null without a
 * plan, and once the turn is over and all is done.
 *
 * `TodoWrite` gives the whole plan each time. `TaskCreate` and `TaskUpdate`
 * change one step of a list that lives on in later turns, so they are followed
 * from the start of the thread.
 */
export function currentPlan(all: Iterable<Item>) {
  let turn: Of<'turn'> | null = null;
  let changed = false;
  /** Steps are kept when they are `gone`, because their number stays taken. */
  let plan = new Map<string, Step & { gone?: boolean }>();
  const shown = () => [...plan.values()].filter((step) => !step.gone);

  for (const item of inOrder(all)) {
    if (isKind(item, 'turn')) {
      turn = item;
      changed = false;
      // A plan that was finished earlier is not part of the next one.
      if (shown().every((step) => step.status === 'completed'))
        for (const step of plan.values()) step.gone = true;
    }
    if (!isKind(item, 'tool')) continue;
    const { name, input, output = '', isError } = item.content;
    if (name === 'TodoWrite') {
      if (parentOf(item) || !Array.isArray(input.todos)) continue;
      plan = new Map(
        input.todos.map(
          (todo: { content?: unknown; status?: Step['status'] }, i) => [
            `todo ${i}`,
            {
              text: String(todo.content ?? ''),
              status: todo.status ?? 'pending',
            },
          ]
        )
      );
      changed = true;
    }
    // Helpers work on the same list, so theirs count too.
    if (item.state !== 'done' || isError) continue;
    if (name === 'TaskCreate') {
      const id = /^Task #(\S+) created/.exec(output)?.[1];
      if (!id) continue;
      // The numbers start again when the conversation was cleared.
      if (plan.has(id)) plan.clear();
      plan.set(id, { text: String(input.subject ?? ''), status: 'pending' });
      changed = true;
    }
    if (name === 'TaskUpdate') {
      const step = plan.get(String(input.taskId));
      // Also answers "Task not found", which is not marked as an error.
      if (!step || !output.startsWith('Updated')) continue;
      if (input.subject) step.text = String(input.subject);
      step.gone = input.status === 'deleted';
      if (input.status && !step.gone)
        step.status = input.status as Step['status'];
      changed = true;
    }
  }

  const steps = shown();
  if (!turn || !changed || !steps.length) return null;
  const running = turn.state === 'open';
  const done = steps.filter((s) => s.status === 'completed').length;
  return running || done < steps.length ? { steps, done, running } : null;
}

const isHelper = (item: Of<'tool'>, parents: Set<string | undefined>) =>
  ['Agent', 'Task'].includes(toolName(item.content.name)) ||
  parents.has(item.content.callId);

/** The helper agents of the latest turn, those that still work first. */
export function lastHelpers(all: Iterable<Item>) {
  const items = latestTurn(all);
  const parents = new Set(items.map(parentOf));
  return items
    .filter((i): i is Of<'tool'> => isKind(i, 'tool'))
    .filter((i) => !parentOf(i) && isHelper(i, parents))
    .sort((a, b) => Number(b.state === 'open') - Number(a.state === 'open'));
}

/** With `within`, only what the helper agent behind that tool call did. */
export function toRows(all: Iterable<Item>, within?: string): Row[] {
  const items = inOrder(all);
  const last = new Map<string, Item>();
  const approvals = new Map<string, Of<'approval'>>();
  const calls = new Set<string>();
  for (const item of items) {
    const parent = parentOf(item);
    if (parent) last.set(parent, item);
    if (isKind(item, 'tool')) calls.add(item.content.callId);
    if (isKind(item, 'approval') && item.content.callId)
      approvals.set(item.content.callId, item);
  }

  const rows: Row[] = [];
  let turn: Of<'turn'> | null = null;
  let reply: Of<'text'> | null = null;
  const endTurn = () => {
    const at = turn?.content.endedAt;
    if (at && reply && turn?.content.outcome === 'completed')
      rows.push({
        key: `${turn.id}-end`,
        kind: 'end',
        text: reply.content.text,
        at,
      });
    reply = null;
  };
  /** Nothing is final until the turn is over: only then comes the copy button. */
  const shown = items.filter(
    (item) => parentOf(item) === within && item.state !== 'queued'
  );
  shown.forEach((item, i) => {
    const key = item.id;
    const { content } = item;
    if (isKind(item, 'turn')) {
      endTurn();
      if (turn && turn.content.model !== item.content.model)
        // Above the message that started the turn.
        rows.splice(rows.at(-1)?.kind === 'user' ? -1 : rows.length, 0, {
          key: `${key}-model`,
          kind: 'model',
          model: item.content.model,
        });
      turn = item;
      rows.push({ key, kind: 'turn', item });
      return;
    }
    if (isKind(item, 'user')) {
      if (!item.content.steered) endTurn();
      rows.push({ key, kind: 'user', item });
    } else if (isKind(item, 'text')) {
      if (!item.content.text.trim()) return;
      if (!within) reply = item;
      rows.push({ key, kind: 'text', item });
    } else if (isKind(item, 'reasoning')) {
      if (!item.content.text.trim()) return;
      const endedAt =
        item.state === 'open'
          ? null
          : (shown[i + 1]?.createdAt ??
            turn?.content.endedAt ??
            item.createdAt);
      rows.push({ key, kind: 'thinking', item, endedAt });
    } else if (isKind(item, 'tool')) {
      const { callId, name } = item.content;
      const tool = toolName(name);
      const before = rows.at(-1);
      // The question itself is shown instead.
      if (tool === 'AskUserQuestion') return;
      if (last.has(callId) || tool === 'Agent' || tool === 'Task')
        rows.push({ key, kind: 'helper', item, last: last.get(callId) });
      else if (
        (tool === 'thread_start' || tool === 'thread_send') &&
        item.state === 'done' &&
        !item.content.isError
      )
        rows.push({ key, kind: 'thread', item });
      else if (
        aboutPlan(tool) &&
        before?.kind === 'tool' &&
        aboutPlan(before.item.content.name)
      ) {
        // Claude changes a plan step by step. Together that is one line.
        if (changesPlan(tool)) rows[rows.length - 1] = { ...before, item };
      } else
        rows.push({ key, kind: 'tool', item, approval: approvals.get(callId) });
    } else if (isKind(item, 'approval')) {
      // Open ones lie above the composer, answered ones are part of their call.
      if (item.state === 'open') return;
      if (item.content.callId && calls.has(item.content.callId)) return;
      rows.push({ key, kind: 'approval', item });
    } else if (isKind(item, 'question')) {
      if (item.state !== 'open') rows.push({ key, kind: 'question', item });
    } else if (isKind(item, 'error')) rows.push({ key, kind: 'error', item });
    else if (content.kind === 'notice')
      rows.push({
        key,
        kind: 'notice',
        text: content.text,
        at: item.createdAt,
      });
  });
  endTurn();
  return rows;
}

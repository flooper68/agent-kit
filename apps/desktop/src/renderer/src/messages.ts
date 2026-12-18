import type { FeedEntry, Item, ItemContent, Task } from '@agent-kit/protocol';
import { mediaOf } from './media.ts';
import { aboutPlan, changesPlan, toolName } from './tools.ts';

/** The tool with which an agent of a project writes to the person. */
const ASK_OWNER = /(^|\W|_)ask_owner$/;

type Of<K extends ItemContent['kind']> = Item & {
  content: Extract<ItemContent, { kind: K }>;
};
export type Message = Of<'user'>;

/**
 * Who wrote a message that a person has to let through, and why it waits: an
 * agent by its name, else the thread by its title.
 */
export function heldBy({ content: { from } }: Message) {
  const agent = from.kind === 'thread' ? from.agent : undefined;
  const name = agent ?? ('title' in from ? from.title : 'another thread');
  return {
    name,
    why: `${name} may do less than this thread, so its message waits for you.`,
  };
}
export const isKind = <K extends ItemContent['kind']>(
  item: Item | undefined,
  kind: K
): item is Of<K> => item?.content.kind === kind;

/** What the conversation shows, one under the other. */
export type Row = { key: string } & (
  | { kind: 'user'; item: Of<'user'> }
  | { kind: 'turn'; item: Of<'turn'> }
  | { kind: 'text'; item: Of<'text'>; at?: number }
  | { kind: 'thinking'; item: Of<'reasoning'>; endedAt: number | null }
  | { kind: 'tool'; item: Of<'tool'>; approval?: Of<'approval'> }
  /** A helper agent inside the turn, with the last thing it did. */
  | { kind: 'helper'; item: Of<'tool'>; last?: Item }
  /** A thread that this one started, or wrote to. */
  | { kind: 'thread'; item: Of<'tool'> }
  /** A picture that an agent drew, or one that it still draws. */
  | { kind: 'visual'; item: Of<'tool'> }
  /** An interactive MCP App (SEP-1865) widget rendered from a tool's `ui://` resource. */
  | { kind: 'mcp_app'; item: Of<'tool'>; approval?: Of<'approval'> }
  /** Consecutive image files viewed by the agent, merged into one thumbnail strip. */
  | { kind: 'images'; items: Of<'tool'>[]; aliasOf?: Record<string, string> }
  /** An agent of a project asked or told the person, with when they answered. */
  | { kind: 'ask'; item: Of<'tool'>; answeredAt?: number }
  | { kind: 'approval'; item: Of<'approval'> }
  | { kind: 'question'; item: Of<'question'> }
  | { kind: 'notice'; text: string; at: number }
  /** What a thread of an agent of a project started with. */
  | { kind: 'start'; text: string; at: number }
  | { kind: 'model'; model: string | null }
  | { kind: 'error'; item: Of<'error'> }
  /**
   * Steps that follow each other, as one line. `live` while the turn that
   * makes them runs and nothing stands after them.
   */
  | { kind: 'steps'; rows: Folded[]; live: boolean }
);
/** What is folded into a line of steps. */
export type Folded = Extract<Row, { kind: 'tool' | 'thinking' | 'approval' }>;
const isStep = (row: Row): row is Folded =>
  row.kind === 'tool' || row.kind === 'thinking' || row.kind === 'approval';

/**
 * Neighbouring steps become one line, with the key of the first, so that it
 * stays the same while it grows. One step alone stays its own line.
 */
export function toLines(rows: Row[]): Row[] {
  const lines: Row[] = [];
  let open = false;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    if (row.kind === 'turn') open = row.item.state === 'open';
    let end = i;
    while (end < rows.length && isStep(rows[end]!)) end++;
    if (end - i < 2) {
      lines.push(row);
      continue;
    }
    lines.push({
      key: row.key,
      kind: 'steps',
      rows: rows.slice(i, end) as Folded[],
      live: open && end === rows.length,
    });
    i = end - 1;
  }
  return lines;
}

const parentOf = ({ content }: Item) =>
  'parentCall' in content ? content.parentCall : undefined;

export const inOrder = (items: Iterable<Item>) =>
  [...items].sort((a, b) => a.order - b.order);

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

/** One thing that goes on, or went on, beside the conversation. */
export interface Beside {
  id: string;
  kind: Task['kind'];
  title: string;
  startedAt: number;
  /** It began before the latest turn. */
  earlier: boolean;
  state: 'runs' | 'finished' | 'failed' | 'stopped';
  callId?: string;
  /** The whole command. */
  command?: string;
}

/**
 * All that still runs, from any turn, the oldest first. Then the helpers that
 * ended since the latest turn began, or that were part of it.
 */
export function besides(all: Iterable<Item>, tasks: Task[] = []): Beside[] {
  const items = inOrder(all).filter((i) => i.state !== 'queued');
  const at = items.findLastIndex((i) => isKind(i, 'turn'));
  const turn = items[at];
  const parents = new Set(items.map(parentOf));
  const calls = new Map(
    items.flatMap((i) => (isKind(i, 'tool') ? [[i.content.callId, i]] : []))
  );
  const earlier = (startedAt: number) =>
    Boolean(turn && startedAt < turn.createdAt);

  const running = tasks.map((task): Beside => {
    const { id, kind, title, startedAt, callId } = task;
    const command = callId && calls.get(callId)?.content.input.command;
    return {
      id,
      kind,
      title,
      startedAt,
      callId,
      earlier: earlier(startedAt),
      state: 'runs',
      ...(typeof command === 'string' && { command }),
    };
  });
  const listed = new Set(tasks.map((task) => task.callId));
  const helpers = items.flatMap((item, i): Beside[] => {
    if (!isKind(item, 'tool') || parentOf(item)) return [];
    const { id, state, createdAt, content } = item;
    const { callId, name, input, isError, endedAt = 0 } = content;
    if (listed.has(callId) || !isHelper(item, parents)) return [];
    const recent = i >= at || (turn && endedAt >= turn.createdAt);
    if (state !== 'open' && !recent) return [];
    return [
      {
        id,
        kind: 'helper',
        title: String(input.description ?? input.subagent_type ?? name),
        startedAt: createdAt,
        callId,
        earlier: earlier(createdAt),
        state:
          state === 'open'
            ? 'runs'
            : state === 'cancelled'
              ? 'stopped'
              : isError
                ? 'failed'
                : 'finished',
      },
    ];
  });
  return [
    ...[...running, ...helpers.filter((h) => h.state === 'runs')].sort(
      (a, b) => a.startedAt - b.startedAt
    ),
    ...helpers.filter((h) => h.state !== 'runs'),
  ];
}

const viewedImageKey = (item: Of<'tool'>): string =>
  item.content.images?.[0]?.id ??
  (typeof item.content.input.file_path === 'string'
    ? item.content.input.file_path
    : '');

const isViewedImage = (
  item: Of<'tool'>,
  approval?: Of<'approval'>
): boolean => {
  if (item.state !== 'done' || item.content.isError) return false;
  if (approval?.state === 'open') return false;
  if (
    approval?.content.answer?.kind === 'approval' &&
    !approval.content.answer.approved
  )
    return false;
  if ((item.content.images?.length ?? 0) > 0) return true;
  const filePath = item.content.input.file_path;
  return (
    toolName(item.content.name) === 'Read' &&
    typeof filePath === 'string' &&
    mediaOf(filePath) === 'image'
  );
};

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
  let replyRow: Extract<Row, { kind: 'text' }> | null = null;
  const ended = new Set<string>();
  const endTurn = () => {
    const at = turn?.content.endedAt;
    if (
      at &&
      replyRow &&
      turn?.content.outcome === 'completed' &&
      !ended.has(turn.id)
    ) {
      ended.add(turn.id);
      replyRow.at = at;
    }
    replyRow = null;
  };
  const shown = items.filter(
    (item) =>
      parentOf(item) === within &&
      item.state !== 'queued' &&
      // A person took it back before it was sent.
      !(item.state === 'cancelled' && isKind(item, 'user'))
  );
  shown.forEach((item, i) => {
    const key = item.id;
    const { content } = item;
    if (isKind(item, 'turn')) {
      endTurn();
      // Another agent says so in its own line. Older turns do not name it.
      const other =
        turn?.content.agent &&
        item.content.agent &&
        turn.content.agent !== item.content.agent;
      if (turn && !other && turn.content.model !== item.content.model)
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
      const row: Extract<Row, { kind: 'text' }> = { key, kind: 'text', item };
      if (!within) replyRow = row;
      rows.push(row);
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
      if (ASK_OWNER.test(name) && !item.content.isError) {
        rows.push({ key, kind: 'ask', item });
        return;
      }
      if (last.has(callId) || tool === 'Agent' || tool === 'Task')
        rows.push({ key, kind: 'helper', item, last: last.get(callId) });
      else if (
        (tool === 'thread_start' || tool === 'thread_send') &&
        item.state === 'done' &&
        !item.content.isError
      )
        rows.push({ key, kind: 'thread', item });
      else if (tool === 'show_visual' && !item.content.isError)
        rows.push({ key, kind: 'visual', item });
      else if (
        item.content.mcpApp &&
        item.state === 'done' &&
        !item.content.isError &&
        (() => {
          const ap = approvals.get(callId);
          if (ap?.state === 'open') return false;
          const ans = ap?.content.answer;
          return !(ans?.kind === 'approval' && !ans.approved);
        })()
      )
        rows.push({
          key,
          kind: 'mcp_app',
          item,
          approval: approvals.get(callId),
        });
      else if (isViewedImage(item, approvals.get(callId))) {
        const id = viewedImageKey(item);
        if (before?.kind === 'images') {
          const prev = before.items.at(-1);
          if (!prev || !id || viewedImageKey(prev) !== id)
            before.items.push(item);
          else {
            before.aliasOf ??= {};
            before.aliasOf[item.id] = prev.id;
          }
        } else rows.push({ key, kind: 'images', items: [item] });
      } else if (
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
    else if (content.kind === 'notice') {
      // One that belongs to the next turn, such as another agent taking over.
      if (turn && item.turn !== turn.turn) endTurn();
      rows.push({
        key,
        kind: content.start ? 'start' : 'notice',
        text: content.text,
        at: item.createdAt,
      });
    }
  });
  endTurn();
  // A question of an agent is answered by the person's next message.
  rows.forEach((row, i) => {
    if (row.kind !== 'ask') return;
    const reply = rows.slice(i + 1).find(
      (r) =>
        r.kind === 'user' &&
        r.item.content.from.kind === 'person' &&
        // The service keeps the question open over these.
        !/^\/(compact|clear)\b/.test(r.item.content.text.trim())
    );
    if (reply?.kind === 'user') row.answeredAt = reply.item.createdAt;
  });
  return rows;
}

/** What a thread used: where it looked, and which servers and skills. */
export interface Used {
  searches: string[];
  pages: string[];
  files: string[];
  /** MCP servers, with how often. */
  servers: [string, number][];
  skills: [string, number][];
  helpers: number;
}

const tally = (names: string[]): [string, number][] => {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts];
};

export function usedOf(all: Iterable<Item>): Used {
  const tools = inOrder(all).filter((i) => isKind(i, 'tool')) as Of<'tool'>[];
  const parents = new Set(tools.map(parentOf));
  const said = (key: string) => (item: Of<'tool'>) => {
    const value = item.content.input[key];
    return typeof value === 'string' && value.trim() ? [value.trim()] : [];
  };
  const named = (...names: string[]) =>
    tools.filter((t) => names.includes(t.content.name));
  const once = (list: string[]) => [...new Set(list)];
  return {
    searches: once(named('WebSearch').flatMap(said('query'))),
    pages: once(named('WebFetch').flatMap(said('url'))),
    files: once(named('Read').flatMap(said('file_path'))),
    servers: tally(
      tools.flatMap(({ content: { name } }) => {
        const [, server] = /^mcp__(.+?)__/.exec(name) ?? [];
        return server ? [server] : [];
      })
    ),
    skills: tally(named('Skill').flatMap(said('skill'))),
    helpers: tools.filter((t) => !parentOf(t) && isHelper(t, parents)).length,
  };
}

/** When a row came, if it says. */
const rowAt = (row: Row): number | undefined =>
  'item' in row
    ? row.item.createdAt
    : 'at' in row
      ? row.at
      : row.kind === 'steps'
        ? row.rows[0]?.item.createdAt
        : row.kind === 'images'
          ? row.items[0]?.createdAt
          : undefined;

const byPerson = (row: Row): row is Extract<Row, { kind: 'user' }> =>
  row.kind === 'user' && row.item.content.from.kind === 'person';

/**
 * The row above which the "New" line stands: the first one after `since`
 * that the person did not write. Without `since`, a thread read before it
 * was kept: what came after the person's last message. Null when nothing is.
 */
export function newFrom(rows: Row[], since: number | null): string | null {
  const from =
    since ??
    rows.findLast(byPerson)?.item.createdAt ??
    Number.POSITIVE_INFINITY;
  const row = rows.find((r) => {
    const at = rowAt(r);
    return (
      at !== undefined &&
      at > from &&
      !byPerson(r) &&
      r.kind !== 'turn' &&
      r.kind !== 'model'
    );
  });
  return row?.key ?? null;
}

/**
 * Where the "New" line of a card stands: before the first entry after
 * `since` that the person did not write. -1: nowhere.
 */
export function newIndex(entries: FeedEntry[], since: number | null) {
  const mine = (e: FeedEntry) => e.kind === 'in' && e.from === null;
  const atOf = (e: FeedEntry) => ('at' in e ? e.at : undefined);
  const from =
    since ??
    atOf(entries.findLast(mine) ?? { kind: 'work', ms: 0, steps: 0 }) ??
    Number.POSITIVE_INFINITY;
  return entries.findIndex((e) => (atOf(e) ?? 0) > from && !mine(e));
}

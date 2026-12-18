import type {
  Feed,
  FeedEntry,
  HistorySearch,
  Item,
  LatelyEntry,
  Sender,
  Thread,
  Waiting,
} from '@agent-kit/protocol';
import type { Db } from './db.ts';
import { ENTRY_LONGEST } from './projects.ts';

// The life of an agent: its threads, newest first, each told in a few lines.

/** The tool of Agent Kit, whatever the program calls it. */
export const ASK_OWNER = /agent[-_]kit(\W|_)+ask_owner$/;
export const AGENT_SEND = /agent[-_]kit(\W|_)+agent_send$/;

/** Topics for each call of the feed. */
export const TOPICS = 20;

const cut = (text: string) => {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > ENTRY_LONGEST
    ? `${one.slice(0, ENTRY_LONGEST - 1)}…`
    : one;
};

/** Who wrote a message, or null for the person. Undefined: nobody to name. */
const senderOf = (from: Sender): string | null | undefined => {
  switch (from.kind) {
    case 'person':
      return null;
    case 'schedule':
      return 'A schedule';
    case 'restart':
      return undefined;
    case 'thread':
    case 'report':
      return from.agent ?? from.title;
    default:
      return 'title' in from ? from.title : undefined;
  }
};

/** Who wrote a message, for a line found: null for the person. */
const whoWrote = (from: Sender) => {
  const who = senderOf(from);
  return who === undefined ? 'Agent Kit' : who;
};

/**
 * What happened in one thread: the messages to it, the last text of each turn,
 * the work between, and each new summary. Helpers inside a turn count as work.
 */
export function outline(items: Item[]): FeedEntry[] {
  const entries: FeedEntry[] = [];
  const mine = items.filter(
    (i) =>
      !('parentCall' in i.content && i.content.parentCall) &&
      i.state !== 'cancelled'
  );
  const turns = new Map<number, Item[]>();
  for (const item of mine)
    if (item.turn > 0)
      turns.set(item.turn, [...(turns.get(item.turn) ?? []), item]);
  const told = new Set<number>();
  const tell = (turn: number) => {
    if (told.has(turn)) return;
    told.add(turn);
    const its = turns.get(turn) ?? [];
    const start = its.find((i) => i.content.kind === 'turn');
    const tools = its.filter((i) => i.content.kind === 'tool');
    const last = its.filter((i) => i.content.kind === 'text').at(-1);
    if (tools.length && start?.content.kind === 'turn')
      entries.push({
        kind: 'work',
        ms: (start.content.endedAt ?? Date.now()) - start.createdAt,
        steps: tools.length,
      });
    for (const tool of tools)
      if (
        tool.content.kind === 'tool' &&
        /summary_write$/.test(tool.content.name) &&
        !tool.content.isError
      )
        entries.push({ kind: 'summary', at: tool.createdAt });
    for (const tool of tools)
      if (
        tool.content.kind === 'tool' &&
        ASK_OWNER.test(tool.content.name) &&
        !tool.content.isError
      ) {
        const input = tool.content.input as {
          text?: string;
          wanted?: boolean;
        };
        entries.push({
          kind: 'ask',
          text: cut(String(input.text ?? '')),
          wanted: input.wanted !== false,
          at: tool.createdAt,
        });
      }
    for (const tool of tools)
      if (
        tool.content.kind === 'tool' &&
        AGENT_SEND.test(tool.content.name) &&
        !tool.content.isError
      ) {
        const input = tool.content.input as {
          agent?: string;
          message?: string;
        };
        // The answer names the agent as it is called, whatever was written.
        const named = /^(.+?) (got it \(|may do more without asking)/.exec(
          tool.content.output ?? ''
        )?.[1];
        entries.push({
          kind: 'send',
          to: named ?? String(input.agent ?? ''),
          text: cut(String(input.message ?? '')),
          at: tool.createdAt,
        });
      }
    if (last?.content.kind === 'text' && last.content.text.trim())
      entries.push({
        kind: 'out',
        text: cut(last.content.text),
        at: last.createdAt,
      });
  };
  for (const item of mine) {
    const { content } = item;
    if (content.kind !== 'user') continue;
    const from = senderOf(content.from);
    if (from === undefined) continue;
    // A command for the program, not a message: it says nothing of the topic.
    if (/^\/(clear|compact)\s*$/.test(content.text)) continue;
    entries.push({
      kind: 'in',
      from,
      text: cut(content.text),
      at: item.createdAt,
      ...(item.state === 'queued' && { queued: true }),
    });
    if (item.state !== 'queued') tell(item.turn);
  }
  // Turns that no message began, such as one after a restart.
  for (const turn of [...turns.keys()].sort((a, b) => a - b)) tell(turn);
  return entries;
}

/** An entry as a line of the text a thread starts with. */
export const entryLine = (entry: FeedEntry, name: string) => {
  switch (entry.kind) {
    case 'in':
      return `${entry.from ?? 'The person'} to you: ${entry.text}`;
    case 'out':
      return `You (${name}): ${entry.text}`;
    case 'ask':
      return `You (${name}) to the person: ${entry.text}`;
    case 'send':
      return `You (${name}) to ${entry.to}: ${entry.text}`;
    case 'summary':
      return entry.first
        ? 'You wrote your summary.'
        : 'You wrote your summary again.';
    case 'work':
      return null;
  }
};

export function createFeed(deps: {
  threads: () => Thread[];
  items: (threadId: string) => Item[];
  search?: Db['searchIn'];
}) {
  const of = (member: string) =>
    deps
      .threads()
      .filter((t) => t.member === member)
      .sort((a, b) => b.createdAt - a.createdAt);

  /** When the agent wrote its first summary: in the oldest topic that has one. */
  const firstSummary = (member: string) => {
    for (const thread of of(member).reverse()) {
      const entry = outline(deps.items(thread.id)).find(
        (e) => e.kind === 'summary'
      );
      if (entry) return entry.at;
    }
    return undefined;
  };
  const told = (thread: Thread, first: number | undefined) => {
    const entries = outline(deps.items(thread.id)).map((e) =>
      e.kind === 'summary' && e.at === first ? { ...e, first: true } : e
    );
    // Only the newest question can still wait, and only until it is answered.
    const last = entries.findLast((e) => e.kind === 'ask');
    if (last?.kind === 'ask' && last.wanted && thread.ask?.wanted)
      last.open = true;
    return entries;
  };

  /** The waiting messages of these threads, the oldest first. */
  const queueOfThreads = (list: Thread[]): Waiting[] =>
    list
      .flatMap((thread) =>
        deps.items(thread.id).flatMap((item) => {
          const { content } = item;
          if (item.state !== 'queued' || content.kind !== 'user') return [];
          const from = senderOf(content.from);
          return {
            id: item.id,
            thread: thread.id,
            topic: thread.title,
            from: from ?? null,
            sender: content.from.kind,
            text: cut(content.text.split('\n')[0] ?? ''),
            at: item.createdAt,
            ...(content.held && { held: true as const }),
          };
        })
      )
      .sort((a, b) => a.at - b.at);

  /** The waiting messages of all topics of an agent, the oldest first. */
  const queueOf = (member: string): Waiting[] => queueOfThreads(of(member));

  /**
   * The lines of the topics of an agent that have the words, the newest first.
   * `name` is who wrote the agent's own lines.
   */
  const history = (
    member: string,
    name: string,
    words: string,
    { skip, limit, size }: { skip?: string; limit: number; size?: number }
  ): HistorySearch => {
    const topics = new Map(
      of(member)
        .filter((t) => t.id !== skip)
        .map((t) => [t.id, t])
    );
    const { lines, more } = deps.search?.(
      [...topics.keys()],
      words,
      limit,
      size
    ) ?? { lines: [], more: false };
    return {
      hits: lines.map((line) => ({
        thread: line.threadId,
        topic: topics.get(line.threadId)!.title,
        item: line.itemId,
        from: line.content.kind === 'user' ? whoWrote(line.content.from) : name,
        text: line.text,
        at: line.createdAt,
      })),
      more,
    };
  };

  /** Topics of an agent, newest first, older than `before` when given. */
  const feed = (member: string, before?: number): Feed => {
    const first = firstSummary(member);
    const all = of(member).filter(
      (t) => before === undefined || t.createdAt < before
    );
    return {
      topics: all
        .slice(0, TOPICS)
        .map((thread) => ({ thread, entries: told(thread, first) })),
      more: all.length > TOPICS,
      queue: queueOf(member),
    };
  };

  /** Topics of a project channel here, newest first, older than `before` when given. */
  const channelFeed = (
    project: string,
    channel: string,
    before?: number
  ): Feed => {
    const inChannel = deps
      .threads()
      .filter((t) => t.project === project && t.channel === channel && t.member)
      .sort((a, b) => b.createdAt - a.createdAt);
    const all = inChannel.filter(
      (t) => before === undefined || t.createdAt < before
    );
    // Include same-millisecond ties so `?before=` never skips concurrent topics.
    let end = Math.min(all.length, TOPICS);
    while (
      end > 0 &&
      end < all.length &&
      all[end]!.createdAt === all[end - 1]!.createdAt
    )
      end++;
    return {
      topics: all
        .slice(0, end)
        .map((thread) => ({ thread, entries: told(thread, undefined) })),
      more: all.length > end,
      queue: queueOfThreads(inChannel),
    };
  };

  /** The last lines of an agent's feed, the oldest first. */
  const latest = (member: string, name: string, count: number) => {
    const lines: string[] = [];
    const first = firstSummary(member);
    for (const thread of of(member)) {
      const more = told(thread, first)
        .map((e) => entryLine(e, name))
        .filter((l): l is string => l !== null);
      lines.unshift(...more);
      if (lines.length >= count) break;
    }
    return lines.slice(-count);
  };

  /**
   * Who wrote to whom in the topics of these agents, before `before`. Topics
   * are read from the latest active, until `count` rows are surely the newest.
   */
  const messages = (
    members: { id: string; name: string }[],
    before = Infinity,
    count = Infinity,
    skipChannels = false
  ) => {
    const names = new Map(members.map((m) => [m.id, m.name]));
    const topics = deps
      .threads()
      .filter(
        (t) => t.member && names.has(t.member) && (!skipChannels || !t.channel)
      )
      .sort((a, b) => b.updatedAt - a.updatedAt);
    const rows: LatelyEntry[] = [];
    for (const thread of topics) {
      // Nothing in a topic is newer than its last change.
      const enough =
        rows.length >= count
          ? rows.map((r) => r.at).sort((a, b) => b - a)[count - 1]!
          : -Infinity;
      if (Math.min(thread.updatedAt, before) < enough) break;
      const name = names.get(thread.member!)!;
      rows.push(
        ...told(thread, undefined)
          .flatMap((e): LatelyEntry[] =>
            e.kind === 'in' && !e.queued
              ? [
                  {
                    kind: 'message',
                    thread: thread.id,
                    from: e.from,
                    to: name,
                    text: e.text,
                    at: e.at,
                    ...(thread.channel && { channel: thread.channel }),
                  },
                ]
              : e.kind === 'ask'
                ? [
                    {
                      kind: 'message',
                      thread: thread.id,
                      from: name,
                      to: null,
                      text: e.text,
                      at: e.at,
                      ...(thread.channel && { channel: thread.channel }),
                    },
                  ]
                : []
          )
          .filter((e) => e.at < before)
      );
    }
    return rows;
  };

  return { feed, channelFeed, latest, messages, history };
}

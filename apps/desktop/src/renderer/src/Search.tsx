import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { fold, type Found, type Search as Answer } from '@agent-kit/protocol';
import { Dialog as Base } from '@agent-kit/ui';
import {
  ArrowDown,
  ArrowUp,
  Blocks,
  ChartColumn,
  CircleHelp,
  CircleStop,
  Folder,
  Gauge,
  Laptop,
  MessageSquare,
  Monitor,
  Keyboard,
  Moon,
  PanelLeft,
  PanelRight,
  Paperclip,
  Plus,
  Search as Glass,
  Settings,
  Sparkles,
  SquarePen,
  SquareTerminal,
  TextCursorInput,
  type LucideIcon,
} from 'lucide-react';
import { commandOf, type CommandId } from '../../commands.ts';
import { keysOf } from './keys.ts';
import { openActions } from './actions.ts';
import { AgentIcon } from './AgentIcon.tsx';
import type { Client } from './client.ts';
import { useNow, useReturnFocus } from './hooks.ts';
import { Spin } from './ui.tsx';
import { Dot, dotOf } from './When.tsx';
import { ago, listOf, threadFolder } from './words.ts';
import { keyOf, useWorld, waitingForYou, type Entry } from './world.ts';

// One field over the window that finds commands, threads and messages.

/** A command that the app can do now, with what it means. */
export interface Possible {
  id: CommandId;
  run: () => void;
  /** Where it belongs, in grey. */
  context?: string;
}

const ICONS: Partial<Record<CommandId, LucideIcon>> = {
  'new-thread': SquarePen,
  'next-waiting': CircleHelp,
  'next-thread': ArrowDown,
  'previous-thread': ArrowUp,
  message: TextCursorInput,
  stop: CircleStop,
  'attach-files': Paperclip,
  'attach-folder': Folder,
  'toggle-sidebar': PanelLeft,
  'toggle-activity': PanelRight,
  'toggle-terminal': SquareTerminal,
  overview: Gauge,
  usage: ChartColumn,
  settings: Settings,
  'settings-machines': Monitor,
  'settings-providers': Blocks,
  'settings-threads': MessageSquare,
  'settings-alone': Moon,
  'settings-shortcuts': Keyboard,
  'settings-whats-new': Sparkles,
  'add-machine': Plus,
};
const QUICK: CommandId[] = ['new-thread', 'next-waiting', 'overview'];
const RECENT = 8;
/** While something is typed, the rest of the commands is behind Tab. */
const FEW_COMMANDS = 4;

type Tab = 'all' | 'threads' | 'messages' | 'commands';
const TABS: [Tab, string][] = [
  ['all', 'All'],
  ['threads', 'Threads'],
  ['messages', 'Messages'],
  ['commands', 'Commands'],
];

interface Command {
  kind: 'command';
  key: string;
  label: string;
  icon: LucideIcon;
  context?: string;
  keys?: string;
  ends: boolean;
  run: () => void;
}
type Row =
  | Command
  | { kind: 'thread'; key: string; entry: Entry }
  | { kind: 'message'; key: string; entry: Entry; found: Found };
interface Group {
  title: string;
  rows: Row[];
}

/** The words where they stand in the text, capitals and accents aside. */
export function Marked({ text, words }: { text: string; words: string }) {
  const at = words ? fold(text).indexOf(words) : -1;
  if (at < 0) return <>{text}</>;
  const end = at + words.length;
  return (
    <>
      {text.slice(0, at)}
      <mark>{text.slice(at, end)}</mark>
      {text.slice(end)}
    </>
  );
}

/** Each typed word begins a word of the name: "ne th" is New thread. */
const fits = (label: string, words: string[]) => {
  const own = fold(label).split(/[\s…]+/);
  return words.every((word) => own.some((w) => w.startsWith(word)));
};

/** Cut in front, so that the found words are in sight. */
const around = (text: string, words: string) => {
  const at = fold(text).indexOf(words);
  return at > 40 ? `…${text.slice(at - 30)}` : text;
};

interface Results {
  found: Map<string, Found>;
  silent: string[];
  /** Machines that found more threads than they gave. */
  more: string[];
}
/** The last answers, so that the palette opens with them again. */
const answered = new Map<string, Results>();

/** The messages with these words, on all machines that answer. */
function useMessages(clients: Client[], words: string) {
  const [results, setResults] = useState<Results | undefined>(() =>
    answered.get(words)
  );
  const online = clients.filter((c) => c.state === 'online');
  const where = online.map((c) => c.connection.id).join();
  useEffect(() => {
    if (!words) return setResults(undefined);
    let current = true;
    if (!answered.has(words)) setResults(undefined);
    const timer = setTimeout(() => {
      const path = `search?q=${encodeURIComponent(words)}`;
      void Promise.allSettled(
        online.map(async (client) => {
          const answer = await client.call<Answer>(
            'GET',
            path,
            undefined,
            10_000
          );
          return {
            found: answer.found.map(
              (f) => [keyOf(client, { id: f.threadId }), f] as const
            ),
            more: Boolean(answer.more),
          };
        })
      ).then((answers) => {
        if (!current) return;
        const now = {
          found: new Map(
            answers.flatMap((a) =>
              a.status === 'fulfilled' ? a.value.found : []
            )
          ),
          more: online
            .filter((_, i) => {
              const a = answers[i]!;
              return a.status === 'fulfilled' && a.value.more;
            })
            .map((c) => c.name),
          silent: online
            .filter((_, i) => answers[i]!.status === 'rejected')
            .map((c) => c.name),
        };
        answered.clear();
        answered.set(words, now);
        setResults(now);
      });
    }, 150);
    return () => {
      current = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- again when a machine comes back
  }, [words, where]);
  return results;
}

export function Search({
  clients,
  selected,
  query,
  possible,
  onQuery,
  onClose,
}: {
  clients: Client[];
  /** The open thread. */
  selected: string | null;
  query: string;
  possible: Possible[];
  onQuery: (query: string) => void;
  onClose: () => void;
}) {
  const { all, open } = useWorld();
  const now = useNow(true, 20_000);
  const returnFocus = useReturnFocus();
  const field = useRef<HTMLInputElement>(null);
  const [tab, setTab] = useState<Tab>('all');
  const words = fold(query.trim());
  const typed = words.split(/\s+/).filter(Boolean);
  const results = useMessages(clients, words);
  const [mark, setMark] = useState<{ on: string; key: string | null }>();
  const marked = useRef<HTMLDivElement>(null);
  const many = clients.length > 1;

  // --- what there is

  const thread = openActions();
  const commands: Command[] = [
    ...(thread?.key === selected ? thread.actions : [])
      .filter((a) => !a.why && !a.disabled)
      .map(
        (a): Command => ({
          kind: 'command',
          key: `command/${a.id}`,
          label: a.label,
          icon: a.icon,
          context: thread!.title,
          keys: keysOf(a.id),
          ends: a.ends ?? Boolean(commandOf(a.id)!.ends),
          run: a.run,
        })
      ),
    ...possible
      .filter(
        (p) =>
          !(
            thread?.key === selected &&
            thread?.actions.some((a) => a.id === p.id)
          )
      )
      .map((p): Command => {
        const { label, ends } = commandOf(p.id)!;
        const keys = keysOf(p.id);
        return {
          kind: 'command',
          key: `command/${p.id}`,
          label,
          icon: ICONS[p.id] ?? Glass,
          context: p.context,
          keys,
          ends: Boolean(ends),
          run: p.run,
        };
      }),
  ];
  const latest = (a: Entry, b: Entry) =>
    b.thread.updatedAt - a.thread.updatedAt;
  const threadRows = (entries: Entry[]) =>
    entries.map((entry): Row => ({ kind: 'thread', key: entry.key, entry }));

  const groups: Group[] = [];
  const add = (title: string, rows: Row[]) =>
    rows.length > 0 && groups.push({ title, rows });
  if (!words) {
    if (tab === 'all') {
      add(
        'Quick actions',
        QUICK.flatMap((id) => commands.filter((c) => c.key === `command/${id}`))
      );
      const waiting = waitingForYou(all);
      const rest = all
        .filter((e) => !e.thread.archived && !waiting.includes(e))
        .sort(latest);
      add(
        'Threads',
        threadRows(
          [...waiting, ...rest]
            .filter((e) => e.key !== selected)
            .slice(0, RECENT)
        )
      );
    }
    if (tab === 'threads')
      add(
        'Threads',
        threadRows(all.filter((e) => !e.thread.archived).sort(latest))
      );
    if (tab === 'commands') add('Commands', commands);
  } else {
    if (tab === 'all' || tab === 'commands') {
      const found = commands.filter((c) => fits(c.label, typed));
      add('Commands', tab === 'all' ? found.slice(0, FEW_COMMANDS) : found);
    }
    if (tab === 'all' || tab === 'threads')
      add(
        'Threads',
        threadRows(
          all
            .filter((e) => fold(e.thread.title).includes(words))
            .sort(
              (a, b) =>
                Number(a.thread.archived) - Number(b.thread.archived) ||
                latest(a, b)
            )
        )
      );
    if ((tab === 'all' || tab === 'messages') && results)
      add(
        'Messages',
        all
          .flatMap((entry): Row[] => {
            const found = results.found.get(entry.key);
            return found
              ? [{ kind: 'message', key: `message/${entry.key}`, entry, found }]
              : [];
          })
          .sort(
            (a, b) =>
              (b as { found: Found }).found.createdAt -
              (a as { found: Found }).found.createdAt
          )
      );
  }
  const rows = groups.flatMap((g) => g.rows);

  // --- the mark

  const on = `${tab}/${words}`;
  const first = rows[0];
  const markedKey =
    mark?.on === on
      ? mark.key
      : first && !(first.kind === 'command' && first.ends)
        ? first.key
        : null;
  const at = rows.findIndex((r) => r.key === markedKey);
  useEffect(() => {
    marked.current?.scrollIntoView({ block: 'nearest' });
  }, [markedKey]);

  const run = (row: Row) => {
    onClose();
    // After the layer gave the focus back, so that a command may take it.
    setTimeout(() => {
      if (row.kind === 'command') row.run();
      else
        open(
          row.entry.key,
          row.kind === 'message' ? row.found.itemId : undefined
        );
    });
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    const move = (to: number) => {
      e.preventDefault();
      const row = rows[(to + rows.length) % rows.length];
      if (row) setMark({ on, key: row.key });
    };
    if (e.key === 'ArrowDown') move(at + 1);
    else if (e.key === 'ArrowUp') move(at < 0 ? rows.length - 1 : at - 1);
    else if (e.key === 'Enter') {
      e.preventDefault();
      if (rows[at]) run(rows[at]!);
    } else if (e.key === 'Tab') {
      e.preventDefault();
      const i = TABS.findIndex(([t]) => t === tab);
      setTab(TABS[(i + (e.shiftKey ? -1 : 1) + TABS.length) % TABS.length]![0]);
    }
  };

  const away = [
    ...clients.filter((c) => c.state !== 'online').map((c) => c.name),
    ...(results?.silent ?? []),
  ];
  const busy = Boolean(words) && !results;
  const line = (row: Row): ReactNode => {
    if (row.kind === 'command') {
      const Icon = row.icon;
      return (
        <>
          <Icon
            size={16}
            strokeWidth={1.75}
            className="shrink-0 text-muted-foreground"
          />
          <span className="shrink-0">
            <Marked text={row.label} words={typed[0] ?? ''} />
          </span>
          {row.context && <span className="grey truncate">{row.context}</span>}
          <span className="flex-1" />
          {row.keys && (
            <kbd className="grey shrink-0 font-sans">{row.keys}</kbd>
          )}
        </>
      );
    }
    const { client, thread } = row.entry;
    const dot = dotOf(thread);
    const where = (
      <>
        <span className="grey min-w-0 shrink truncate text-right">
          {threadFolder(thread)}
        </span>
        {many && (
          <span className="grey machine flex shrink-0 items-center gap-1">
            <Laptop size={13} strokeWidth={1.75} />
            {client.name}
          </span>
        )}
      </>
    );
    if (row.kind === 'message')
      return (
        <>
          <AgentIcon kind={thread.agent} size={15} />
          <span className="max-w-[200px] shrink-0 truncate">
            {thread.title}
          </span>
          <span className="grey min-w-0 flex-1 truncate">
            <Marked text={around(row.found.text, words)} words={words} />
          </span>
          <span className="grey shrink-0">{threadFolder(thread)}</span>
          <span className="grey shrink-0">{ago(row.found.createdAt, now)}</span>
        </>
      );
    return (
      <>
        <AgentIcon kind={thread.agent} size={15} />
        <span className="min-w-0 truncate">
          <Marked text={thread.title} words={words} />
        </span>
        {(thread.archived || client.state !== 'online') && (
          <span className="grey shrink-0">
            {thread.archived ? 'Settled' : 'Offline'}
          </span>
        )}
        <span className="min-w-6 flex-1" />
        {where}
        <span className="grey flex shrink-0 items-center gap-1.5">
          {thread.startedAt !== null && <Spin size={12} />}
          {ago(thread.updatedAt, now)}
        </span>
        <span className="flex w-2 shrink-0 justify-center">
          {dot && <Dot kind={dot.kind} text={dot.text} />}
        </span>
      </>
    );
  };

  return (
    <Base open onOpenChange={(open) => !open && onClose()}>
      <Base.Content
        className="palette top-[72px] flex max-h-[606px] w-[760px] max-w-[calc(100vw-32px)] translate-y-0 flex-col gap-0 overflow-hidden rounded-2xl p-0 text-sm leading-5 max-[799px]:top-10 max-[799px]:max-h-[calc(100vh-80px)]"
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          field.current?.select();
        }}
        onCloseAutoFocus={returnFocus}
      >
        <Base.Title className="sr-only">Search</Base.Title>
        <div className="field-line">
          <Glass
            size={18}
            strokeWidth={1.75}
            className="shrink-0 text-muted-foreground"
          />
          <input
            ref={field}
            role="combobox"
            aria-label="Search"
            aria-expanded
            aria-controls="palette-list"
            aria-activedescendant={markedKey ? `row-${markedKey}` : undefined}
            placeholder="Search threads, messages and commands"
            value={query}
            onChange={(e) => onQuery(e.target.value)}
            onKeyDown={onKeyDown}
          />
        </div>
        <div
          id="palette-list"
          role="listbox"
          aria-label="Results"
          className="results"
        >
          {groups.map((group) => (
            <div key={group.title} role="group" aria-label={group.title}>
              <h3>{group.title}</h3>
              {group.rows.map((row) => (
                <div
                  key={row.key}
                  id={`row-${row.key}`}
                  ref={row.key === markedKey ? marked : undefined}
                  role="option"
                  aria-selected={row.key === markedKey}
                  data-kind={row.kind}
                  className="result"
                  onMouseMove={() =>
                    row.key !== markedKey && setMark({ on, key: row.key })
                  }
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => run(row)}
                >
                  {line(row)}
                </div>
              ))}
            </div>
          ))}
          {(tab === 'all' || tab === 'messages') &&
            Boolean(results?.more.length) && (
              <p role="status" className="none">
                {`More threads on ${listOf(results!.more)} have these words than are shown. More words find them.`}
              </p>
            )}
          {rows.length === 0 && (words || tab !== 'all') && (
            <p role="status" className="none">
              {busy ? 'Searching…' : 'Nothing found.'}
            </p>
          )}
        </div>
        <div className="bottom-line">
          <div
            role="tablist"
            aria-label="Show"
            className="flex items-center gap-1"
          >
            {TABS.map(([key, text]) => (
              <button
                key={key}
                type="button"
                role="tab"
                tabIndex={-1}
                aria-selected={tab === key}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setTab(key)}
              >
                {text}
              </button>
            ))}
            <kbd className="tab-key">Tab</kbd>
          </div>
          <span className="flex-1" />
          <span className="grey truncate">
            {away.length
              ? `${listOf(away)} ${away.length === 1 ? 'is' : 'are'} offline, titles only`
              : markedKey && '↩ open'}
          </span>
        </div>
      </Base.Content>
    </Base>
  );
}

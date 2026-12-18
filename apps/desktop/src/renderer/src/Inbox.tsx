import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useToast } from '@agent-kit/ui';
import { ArrowLeft, Inbox as Tray } from 'lucide-react';
import { keysOf } from './keys.ts';
import type { Item, Project } from '@agent-kit/protocol';
import { memberOf, useProjects } from './projects.ts';
import { Header } from './ThreadView.tsx';
import { Button, TextArea } from './ui.tsx';
import { Dot } from './When.tsx';
import { ago, clock, count, firstLine } from './words.ts';
import {
  inbox,
  opensInInbox,
  useWorld,
  waits,
  type Entry,
  type InboxEntry,
} from './world.ts';

/** Who an entry is from: the agent of a project, or the thread. */
export function fromOf({ entry, kind }: InboxEntry, projects: Project[]) {
  const found = memberOf(projects, entry.thread.member);
  const name = found?.member.name;
  return {
    name: kind === 'failed' ? 'From the app' : (name ?? entry.thread.title),
    agent: name,
    project: found?.project.name,
    member: found?.member,
  };
}

/** One line about what waits. */
export function lineOf({ entry, kind }: InboxEntry) {
  const { ask, statusReason, title } = entry.thread;
  if (kind === 'asked' || kind === 'told') return firstLine(ask!.text);
  if (kind === 'failed')
    return `${title} failed${statusReason ? `: ${statusReason}` : ''}`;
  return statusReason ?? 'Waits for an approval';
}

/** The heading of the Inbox and the line on top of Home. */
export function countsOf(entries: InboxEntry[]) {
  const waiting = entries.filter(waits).length;
  const told = entries.length - waiting;
  return [
    waiting > 0 &&
      `${waiting} ${waiting === 1 ? 'waits' : 'wait'} for your answer`,
    told > 0 && `${told} only ${told === 1 ? 'tells' : 'tell'} you something`,
  ]
    .filter(Boolean)
    .join(', ');
}

/** A row of the Inbox, and of Waiting for you on Home. */
export function InboxLine({
  item,
  now,
  selected,
  tabIndex,
  onOpen,
}: {
  item: InboxEntry;
  now: number;
  selected?: boolean;
  tabIndex?: number;
  onOpen: () => void;
}) {
  const from = fromOf(item, useProjects().projects);
  const where = [from.project, item.entry.thread.title]
    .filter(Boolean)
    .join(' · ');
  return (
    <button
      type="button"
      data-key={item.entry.key}
      aria-current={selected || undefined}
      tabIndex={tabIndex}
      className="inbox-line"
      onClick={onOpen}
    >
      <span className="mt-[5px] shrink-0">
        <Dot kind={waits(item) ? 'needs' : 'unread'} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <b className="truncate font-medium">{from.name}</b>
          <span className="ml-auto shrink-0 text-xs text-muted-foreground">
            {ago(item.at, now)}
          </span>
        </span>
        <span className="block truncate">{lineOf(item)}</span>
        <span className="block truncate text-xs text-muted-foreground">
          {where}
        </span>
      </span>
    </button>
  );
}

/** Opens an entry where the Inbox opens it. */
export function useOpenEntry() {
  const { open } = useWorld();
  const { showPage } = useProjects();
  return (item: InboxEntry) =>
    opensInInbox(item)
      ? showPage({ kind: 'inbox', key: item.entry.key })
      : open(item.entry.key);
}

/** Says what the agent does now. */
function nowOf(all: Entry[], entry: Entry, name: string) {
  const busy = all.find(
    (e) =>
      e.thread.member === entry.thread.member &&
      e.thread.status === 'working' &&
      !e.thread.archived
  );
  if (!busy) return `${name} is idle.`;
  if (busy === entry) return `${name} works on this topic.`;
  return `${name} does not wait. It works on ${busy.thread.title}.`;
}

/** Your own answer, which goes into the topic as your message. */
async function answer(entry: Entry, text: string) {
  const { client, thread } = entry;
  await client.once(`threads/${thread.id}/messages`, {
    text,
    ...(thread.status === 'working' && { how: 'queue' as const }),
  });
}

/** A topic of an agent that failed, opened again with its first message. */
async function startAgain({ client, thread }: Entry) {
  const { items } = await client.call<{ items: Item[] }>(
    'GET',
    `threads/${thread.id}/items`
  );
  // The person's first message, with its files.
  const first = items.find(
    (i) => i.content.kind === 'user' && i.content.from.kind === 'person'
  )?.content;
  if (first?.kind !== 'user')
    throw new Error('This topic has no first message of yours to send again.');
  // Settled first, so that a second click cannot start it twice.
  const path = `threads/${thread.id}`;
  await client.call('PATCH', path, { archived: true });
  try {
    const channel =
      thread.channel &&
      client.machine?.projects
        ?.find((p) => p.id === thread.project)
        ?.channels?.some((c) => c.id === thread.channel)
        ? thread.channel
        : undefined;
    await client.start({
      agent: thread.agent,
      member: thread.member,
      ...(channel && { channel }),
      message: {
        text: first.text,
        attachments: first.attachments.map((a) => a.id),
      },
    });
  } catch (error) {
    await client.call('PATCH', path, { archived: false }).catch(() => {});
    throw error;
  }
}

function Message({
  item,
  now,
  onBack,
  onSent,
}: {
  item: InboxEntry;
  now: number;
  onBack?: () => void;
  onSent: () => void;
}) {
  const { all, open } = useWorld();
  const { projects } = useProjects();
  const { addToast } = useToast();
  const { entry, kind } = item;
  const { thread } = entry;
  const from = fromOf(item, projects);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const agent = from.agent ?? 'The agent';
  const act = async (run: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await run();
    } catch (error) {
      addToast({ message: (error as Error).message });
    } finally {
      setBusy(false);
    }
  };
  const send = (words: string) =>
    act(async () => {
      if (!words.trim()) return;
      await answer(entry, words.trim());
      setText('');
      onSent();
    });

  return (
    <article
      aria-label={kind === 'failed' ? from.name : `From ${from.name}`}
      className="flex min-h-0 flex-1 flex-col overflow-y-auto px-6 pb-8 pt-3"
    >
      {onBack && (
        <button
          type="button"
          className="mb-2 flex items-center gap-1 self-start text-[13px] text-muted-foreground hover:text-foreground"
          onClick={onBack}
        >
          <ArrowLeft size={14} strokeWidth={1.75} />
          Inbox
        </button>
      )}
      <p className="text-xs text-muted-foreground">
        {[from.project, ago(item.at, now)].filter(Boolean).join(' · ')}
      </p>
      <h2 className="mt-0.5 text-base font-semibold">
        {kind === 'failed' ? 'From the app' : `${from.name} to you`}
      </h2>
      <button
        type="button"
        className="self-start text-[13px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
        onClick={() => open(entry.key, thread.ask?.item)}
      >
        In {thread.title}
      </button>
      <div className="card mt-3 whitespace-pre-wrap break-words px-3.5 py-2.5 leading-5">
        {kind === 'failed'
          ? `The topic ${thread.title} of ${agent} failed${thread.statusReason ? `: ${thread.statusReason}` : '.'}`
          : thread.ask!.text}
      </div>
      <p className="mt-2 text-[13px] text-muted-foreground">
        {nowOf(all, entry, agent)}
      </p>
      {kind === 'failed' ? (
        <div className="mt-4 flex flex-wrap gap-2">
          <Button disabled={busy} onClick={() => act(() => startAgain(entry))}>
            Start the topic again
          </Button>
          <Button kind="second" onClick={() => open(entry.key)}>
            Open the thread
          </Button>
          <Button
            kind="quiet"
            disabled={busy}
            onClick={() =>
              act(() =>
                entry.client.call('PATCH', `threads/${thread.id}`, {
                  archived: true,
                })
              )
            }
          >
            Leave it
          </Button>
        </div>
      ) : (
        <>
          {kind === 'asked' && (thread.ask?.answers?.length ?? 0) > 0 && (
            <div className="mt-4 flex flex-wrap gap-2">
              {thread.ask!.answers!.map((words) => (
                <Button
                  key={words}
                  kind="second"
                  disabled={busy}
                  onClick={() => void send(words)}
                >
                  {words}
                </Button>
              ))}
            </div>
          )}
          <form
            className="mt-4 flex flex-col gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void send(text);
            }}
          >
            <TextArea
              aria-label="Your answer"
              rows={3}
              value={text}
              placeholder={`Write to ${agent}`}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  void send(text);
                }
              }}
            />
            <div className="flex items-center gap-3">
              <span className="text-xs text-muted-foreground">
                Goes into the topic. {agent} reads it when its topic ends or
                waits.
              </span>
              <Button
                type="submit"
                className="ml-auto"
                disabled={busy || !text.trim()}
              >
                Send
              </Button>
            </div>
          </form>
        </>
      )}
    </article>
  );
}

/** The messages of agents, the requests and the failures that wait for you. */
export function InboxPage({
  before,
  now,
  openKey,
  onNext,
}: {
  before: React.ReactNode;
  now: number;
  /** The entry open beside the list. */
  openKey?: string;
  onNext: () => void;
}) {
  const { all } = useWorld();
  const { showPage } = useProjects();
  const openEntry = useOpenEntry();
  const entries = inbox(all);
  const item = entries.find((i) => i.entry.key === openKey);
  const shown = item && opensInInbox(item) ? item : undefined;
  // What you answered stays in sight, after it left the list.
  const [sent, setSent] = useState<{ key: string; at: number } | null>(null);

  // A message that only tells you something has been read once opened.
  // The entries are made anew with each change, so it goes by the key.
  const told = shown?.kind === 'told' ? shown.entry : null;
  const toldNow = useRef(told);
  toldNow.current = told ?? toldNow.current;
  useEffect(() => {
    const { client, thread } = toldNow.current ?? {};
    if (!told || !client || !thread) return;
    return () =>
      void client.call('DELETE', `threads/${thread.id}/ask`).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per message
  }, [told?.key]);

  const list = useRef<HTMLDivElement>(null);
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const lines = [
      ...(list.current?.querySelectorAll<HTMLButtonElement>('.inbox-line') ??
        []),
    ];
    const at = lines.indexOf(document.activeElement as HTMLButtonElement);
    const next = e.key === 'ArrowDown' ? at + 1 : at - 1;
    lines[Math.max(0, Math.min(lines.length - 1, next))]?.focus();
  };
  const back = () => showPage({ kind: 'inbox' });
  useEffect(() => {
    if (!openKey) return;
    const onEsc = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('[role="dialog"]'))
        return;
      // Esc in the box of an answer leaves the words where they are.
      if ((e.target as HTMLElement).closest('textarea, input')) return;
      back();
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- per open entry
  }, [openKey]);

  const counts = countsOf(entries);
  const answered = !shown && sent?.key === openKey && openKey;
  const current = entries.findIndex((i) => i.entry.key === openKey);
  return (
    <>
      <Header before={before}>
        <Tray size={16} strokeWidth={1.75} className="text-muted-foreground" />
        <h1 className="font-medium">Inbox</h1>
      </Header>
      {entries.length === 0 && !answered ? (
        <div className="flex flex-1 items-center justify-center px-6 pb-24">
          <div className="max-w-[440px] text-center">
            <h2 className="text-xl font-semibold leading-7 tracking-[-0.01em]">
              Nothing waits for you
            </h2>
            <p className="mt-2 text-muted-foreground">
              When an agent asks you something, or a thread cannot go on without
              you, it is here.
            </p>
          </div>
        </div>
      ) : (
        <div className="inbox" data-open={openKey ? '' : undefined}>
          <div className="inbox-list">
            <div className="flex items-center gap-2 px-3 pb-2 pt-1">
              <p className="text-[13px] text-muted-foreground">
                {counts || 'Nothing waits for you'}
              </p>
              {entries.some(waits) && (
                <Button
                  small
                  kind="quiet"
                  className="ml-auto"
                  data-tip-keys={keysOf('next-waiting')}
                  onClick={onNext}
                >
                  Next that waits
                </Button>
              )}
            </div>
            <div
              ref={list}
              role="list"
              aria-label="Waiting for you"
              className="min-h-0 flex-1 overflow-y-auto px-2 pb-2"
              onKeyDown={onKey}
            >
              {entries.map((i, n) => (
                <div role="listitem" key={i.entry.key}>
                  <InboxLine
                    item={i}
                    now={now}
                    selected={i.entry.key === openKey}
                    tabIndex={n === Math.max(0, current) ? 0 : -1}
                    onOpen={() => openEntry(i)}
                  />
                </div>
              ))}
            </div>
          </div>
          <div className="inbox-open">
            {shown ? (
              <Message
                key={shown.entry.key}
                item={shown}
                now={now}
                onBack={back}
                onSent={() => setSent({ key: shown.entry.key, at: Date.now() })}
              />
            ) : answered ? (
              <p className="px-6 pt-6 text-muted-foreground">
                Sent at {clock(sent!.at)}. It goes into the topic, and the agent
                reads it when its topic ends or waits.
              </p>
            ) : (
              <p className="px-6 pt-6 text-muted-foreground">
                {count(entries.length, 'message')}. Choose one to read it.
              </p>
            )}
          </div>
        </div>
      )}
    </>
  );
}

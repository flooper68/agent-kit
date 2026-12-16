import { useEffect, useRef, useState, type ReactNode } from 'react';
import type {
  Feed,
  FeedEntry,
  Member,
  Project,
  SummaryVersions,
  Topic,
  Waiting,
} from '@agent-kit/protocol';
import { DropdownMenu } from '@agent-kit/ui';
import {
  ArrowUp,
  ChevronDown,
  CircleAlert,
  History,
  Layers,
  MessagesSquare,
  Pencil,
  User,
  X,
} from 'lucide-react';
import { addToDraft } from './drafts.ts';
import type { Message } from './messages.ts';
import { writtenOf } from './Queue.tsx';
import { AgentIcon } from './AgentIcon.tsx';
import { SearchField, SearchHits } from './AgentSearch.tsx';
import type { Client } from './client.ts';
import { Composer } from './Composer.tsx';
import { Asked, historyOf, Versions, type Ask } from './Projects.tsx';
import {
  clientOf,
  pausedOf,
  saveProject,
  summaryOf,
  threadsOf,
  useProjects,
} from './projects.ts';
import { ConnectionBanner } from './Service.tsx';
import { Header } from './ThreadView.tsx';
import { useAttempt } from './hooks.ts';
import { Banner, Button, IconButton, MenuItem, TextArea } from './ui.tsx';
import { When } from './When.tsx';
import { agentName, brief, clock, count, dayAndTime } from './words.ts';
import { canSignIn, setsOf } from './standing.ts';
import { keyOf, useWorld, type Entry } from './world.ts';

// The life of an agent: its topics, oldest on top, the summary and the role
// beside them, and a message box that opens a new topic.

const Tile = ({ children }: { children: ReactNode }) => (
  <span className="tile h-6 w-6 rounded-[7px] text-[11px]">{children}</span>
);

function EntryLine({ entry, member }: { entry: FeedEntry; member: Member }) {
  switch (entry.kind) {
    case 'in':
      return (
        <li className="feed-entry">
          <Tile>
            {entry.from === null ? (
              <User size={13} strokeWidth={1.75} />
            ) : (
              entry.from.slice(0, 1)
            )}
          </Tile>
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-2">
              <b className="font-medium">{entry.from ?? 'You'}</b>
              {entry.queued && (
                <span className="text-xs text-muted-foreground">waits</span>
              )}
              <span className="ml-auto text-xs text-muted-foreground">
                {clock(entry.at)}
              </span>
            </div>
            <p className="feed-text">{entry.text}</p>
          </div>
        </li>
      );
    case 'out':
      return (
        <li className="feed-entry">
          <Tile>{member.name.slice(0, 1)}</Tile>
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-2">
              <b className="font-medium">{member.name}</b>
              <span className="ml-auto text-xs text-muted-foreground">
                {clock(entry.at)}
              </span>
            </div>
            <p className="feed-text">{entry.text}</p>
          </div>
        </li>
      );
    case 'work':
      return (
        <li className="feed-line">
          <Layers size={13} strokeWidth={1.75} />
          Worked for {brief(entry.ms)} · {count(entry.steps, 'step')}
        </li>
      );
    case 'ask':
      return (
        <li className="feed-entry">
          <Tile>{member.name.slice(0, 1)}</Tile>
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-2">
              <b className="font-medium">{member.name} to you</b>
              {entry.open && (
                <span className="text-xs text-warning-text">waits for you</span>
              )}
              <span className="ml-auto text-xs text-muted-foreground">
                {clock(entry.at)}
              </span>
            </div>
            <p className="feed-text">{entry.text}</p>
          </div>
        </li>
      );
    case 'send':
      return (
        <li className="feed-entry">
          <Tile>{member.name.slice(0, 1)}</Tile>
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-2">
              <b className="font-medium">
                {member.name} to {entry.to}
              </b>
              <span className="ml-auto text-xs text-muted-foreground">
                {clock(entry.at)}
              </span>
            </div>
            <p className="feed-text">{entry.text}</p>
          </div>
        </li>
      );
    case 'summary':
      return (
        <li className="feed-line">
          <Pencil size={13} strokeWidth={1.75} />
          {entry.first ? 'Wrote its summary' : 'Wrote its summary again'}
        </li>
      );
  }
}

function TopicCard({
  topic,
  member,
  client,
  now,
}: {
  topic: Topic;
  member: Member;
  client: Client;
  now: number;
}) {
  const { open } = useWorld();
  // The thread as the app knows it now, else as the feed brought it.
  const thread = client.threads.get(topic.thread.id) ?? topic.thread;
  const first = topic.entries.find((e) => e.kind === 'in');
  // Nothing of it ran yet: its opening message waits for another topic.
  const waits =
    topic.entries.length > 0 &&
    topic.entries.every((e) => e.kind === 'in' && e.queued);
  return (
    <section className="card topic" aria-label={thread.title}>
      <button
        type="button"
        className="topic-head"
        onClick={() => open(keyOf(client, thread))}
      >
        <MessagesSquare
          size={14}
          strokeWidth={1.75}
          className="shrink-0 text-muted-foreground"
        />
        <b className="truncate font-medium">{thread.title}</b>
        <span className="shrink-0 text-muted-foreground">
          {first?.kind === 'in' && `from ${first.from ?? 'you'} · `}
          {clock(thread.createdAt)}
        </span>
        <span className="ml-auto" />
        {waits ? (
          <span className="shrink-0 text-xs text-muted-foreground">
            Waits in the queue
          </span>
        ) : (
          <When thread={thread} now={now} />
        )}
      </button>
      <ul>
        {topic.entries.map((entry, i) => (
          <EntryLine key={i} entry={entry} member={member} />
        ))}
      </ul>
    </section>
  );
}

function SummaryPart({
  project,
  member,
  client,
}: {
  project: Project;
  member: Member;
  client: Client | undefined;
}) {
  const { clients } = useProjects();
  const summary = summaryOf(clients, member);
  const [editing, setEditing] = useState(false);
  const [versions, setVersions] = useState(false);
  const [text, setText] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const online = client?.state === 'online';
  const write = async (next: string) => {
    try {
      await client!.call('PUT', `members/${member.id}/summary`, {
        text: next,
      });
      setEditing(false);
      setVersions(false);
      setProblem(null);
    } catch (e) {
      setProblem((e as Error).message);
    }
  };
  return (
    <section aria-label="Summary">
      <div className="page-label">
        Summary
        {summary && (
          <span className="ml-auto font-normal">
            by {summary.by === 'owner' ? 'you' : member.name},{' '}
            {dayAndTime(summary.at).replace(/^today at /, '')}
          </span>
        )}
        <IconButton
          icon={History}
          size={14}
          label="Earlier summaries"
          className={summary ? 'h-6 w-6' : 'ml-auto h-6 w-6'}
          disabled={!online}
          onClick={() => setVersions(!versions)}
        />
        <IconButton
          icon={Pencil}
          size={14}
          label="Edit the summary"
          className="h-6 w-6"
          disabled={!online}
          onClick={() => {
            setText(summary?.text ?? '');
            setEditing(true);
          }}
        />
      </div>
      {editing ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void write(text);
          }}
        >
          <TextArea
            autoFocus
            aria-label="Summary"
            rows={10}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <p className="mt-1 text-xs text-muted-foreground">
            {member.name} gets your text with its next thread. It can change it
            again.
          </p>
          {problem && (
            <p role="alert" className="mt-1 text-xs text-destructive-text">
              {problem}
            </p>
          )}
          <div className="mt-2 flex justify-end gap-2">
            <Button kind="second" onClick={() => setEditing(false)}>
              Cancel
            </Button>
            <Button type="submit">Save</Button>
          </div>
        </form>
      ) : summary ? (
        <p className="whitespace-pre-wrap text-[13px] leading-[19px]">
          {summary.text}
        </p>
      ) : (
        <p className="text-[13px] text-muted-foreground">
          No summary yet. {member.name} writes it, in its own words.
        </p>
      )}
      {versions && client && (
        <Versions
          project={project}
          what="the summary"
          load={async () => {
            const { current, earlier } = await client.call<SummaryVersions>(
              'GET',
              `members/${member.id}/summary`
            );
            return [...(current ? [current] : []), ...earlier].map((s) => ({
              text: s.text,
              at: s.at,
              by: s.by === 'owner' ? 'owner' : member.id,
            }));
          }}
          after={`${member.name} gets it with its next thread.`}
          onUse={(old) => void write(old)}
          onClose={() => setVersions(false)}
        />
      )}
    </section>
  );
}

function RolePart({
  project,
  member,
  onAsk,
}: {
  project: Project;
  member: Member;
  onAsk: (ask: Ask) => void;
}) {
  const { clients } = useProjects();
  const [versions, setVersions] = useState(false);
  return (
    <section aria-label="Role">
      <div className="page-label">
        Role
        <IconButton
          icon={History}
          size={14}
          label="Earlier roles"
          className="ml-auto h-6 w-6"
          onClick={() => setVersions(!versions)}
        />
        <IconButton
          icon={Pencil}
          size={14}
          label="Edit the role"
          className="h-6 w-6"
          onClick={() => onAsk({ kind: 'edit', project, member })}
        />
      </div>
      <p className="whitespace-pre-wrap text-[13px] leading-[19px]">
        {member.role || (
          <span className="text-muted-foreground">No role yet.</span>
        )}
      </p>
      {versions && (
        <Versions
          project={project}
          what="the role"
          load={async (all) =>
            (await historyOf(all, project)).roles[member.id] ?? []
          }
          after={`${member.name} gets it with its next thread.`}
          onUse={(old) => {
            // As the dialog would: the whole record, newer.
            const next = {
              ...project,
              members: project.members.map((m) =>
                m.id === member.id ? { ...m, role: old } : m
              ),
              updated: Math.max(Date.now(), project.updated + 1),
            };
            void saveProject(clients, next).then(() => setVersions(false));
          }}
          onClose={() => setVersions(false)}
        />
      )}
    </section>
  );
}

export function AgentPage({
  project,
  member,
  before,
  now,
}: {
  project: Project;
  member: Member;
  before: ReactNode;
  now: number;
}) {
  const { all } = useWorld();
  const { clients, showPage } = useProjects();
  const client = clientOf(clients, member);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [topics, setTopics] = useState<Topic[]>([]);
  const [more, setMore] = useState(false);
  const [queue, setQueue] = useState<Waiting[]>([]);
  /** The topic a message goes into; null: a new one. */
  const [target, setTarget] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** What is searched for in its topics; empty: the feed. */
  const [words, setWords] = useState('');
  const feedBox = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const mine = threadsOf(all, member);
  // Loaded again when a topic starts, or one of them changes its state.
  const changes = mine
    .map(
      (e) =>
        `${e.thread.id}:${e.thread.status}:${e.thread.startedAt}:${e.thread.queued}`
    )
    .join();
  const online = client?.state === 'online';
  useEffect(() => {
    if (!client || !online) return;
    client
      .call<Feed>('GET', `members/${member.id}/feed`)
      .then((feed) => {
        setTopics(feed.topics);
        setMore(feed.more);
        setQueue(feed.queue ?? []);
        setProblem(null);
      })
      .catch((e: Error) => setProblem(e.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- as it changes
  }, [member.id, changes, online]);
  const searching = Boolean(words.trim());
  // To the end when the feed opens and when a new topic comes, not when older
  // ones load above or a topic changes while the person reads back.
  const newest = topics[0]?.thread.id;
  useEffect(() => {
    // Only the feed's own box: scrollIntoView would move the app's frame too.
    const box = feedBox.current;
    if (!searching && box) box.scrollTop = box.scrollHeight;
  }, [newest, searching]);
  const older = async () => {
    const oldest = topics.at(-1)?.thread.createdAt;
    const feed = await client!.call<Feed>(
      'GET',
      `members/${member.id}/feed?before=${oldest}`
    );
    setTopics([...topics, ...feed.topics]);
    setMore(feed.more);
  };
  const today = new Date().setHours(0, 0, 0, 0);
  const busy = mine.find((e) => e.thread.status === 'working');
  const working = Boolean(busy);
  const { open, openSignIn } = useWorld();
  const info = client?.machine?.agents.find((a) => a.kind === member.agent);
  const program = agentName(member.agent);
  // Its messages wait while the program is signed out (0.3 step 2).
  const signedOut = Boolean(info?.installed && !info.signedIn && !info.off);
  const set = client && setsOf(client).find((s) => s.kind === member.agent);
  const paused = pausedOf(project, member);
  // Held messages wait for a person whatever else happens.
  const why =
    queue.length > 0 && queue.every((w) => w.held)
      ? 'An agent with less access wrote. Send it now, or remove it.'
      : busy
        ? 'Next when this topic ends or waits.'
        : paused
          ? project.paused
            ? `Next when ${project.name} is resumed.`
            : `Next when ${member.name} is resumed.`
          : info?.off
            ? `Next when ${program} is on.`
            : signedOut
              ? `Next when ${program} is signed in.`
              : 'Next when its topic goes on.';
  // The choice of where a message goes: a new topic, the one that works, or
  // one of the five latest others.
  // A topic that waits for your answer comes first.
  const asked = (e: Entry) => Boolean(e.thread.ask?.wanted);
  const others = mine
    .filter((e) => e !== busy)
    .sort((a, b) => Number(asked(b)) - Number(asked(a)))
    .slice(0, 5);
  const into = mine.find((e) => e.thread.id === target);
  const choose = (
    <DropdownMenu>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          className="flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-[13px] text-muted-foreground hover:bg-accent hover:text-foreground"
          aria-label="Where it goes"
        >
          <MessagesSquare size={13} strokeWidth={1.75} className="shrink-0" />
          <span className="truncate">
            {into
              ? `In ${into.thread.title}${asked(into) ? ' · Answers its question to you' : ''}`
              : 'New topic'}
          </span>
          <ChevronDown size={13} strokeWidth={1.75} className="shrink-0" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Content side="top" align="start" className="w-[340px]">
        <MenuItem
          icon={MessagesSquare}
          chosen={!into}
          about={
            working
              ? 'Waits in the queue and starts a fresh thread.'
              : 'Starts a fresh thread.'
          }
          onSelect={() => setTarget(null)}
        >
          New topic
        </MenuItem>
        {busy && (
          <MenuItem
            chosen={into === busy}
            about={`The topic ${member.name} works on. It reads this after its current step.`}
            onSelect={() => setTarget(busy.thread.id)}
          >
            In {busy.thread.title}
          </MenuItem>
        )}
        {others.map((e) => (
          <MenuItem
            key={e.thread.id}
            chosen={into === e}
            about={
              asked(e)
                ? 'Answers its question to you.'
                : working
                  ? 'Waits in the queue.'
                  : undefined
            }
            onSelect={() => setTarget(e.thread.id)}
          >
            In {e.thread.title}
          </MenuItem>
        ))}
      </DropdownMenu.Content>
    </DropdownMenu>
  );
  return (
    <>
      <Header before={before}>
        <nav
          aria-label="Way back"
          className="flex min-w-0 items-center gap-1.5"
        >
          <button
            type="button"
            className="truncate text-muted-foreground hover:text-foreground"
            onClick={() => showPage({ kind: 'project', id: project.id })}
          >
            {project.name}
          </button>
          <span className="text-muted-foreground">/</span>
          <h1 className="truncate font-medium">{member.name}</h1>
        </nav>
      </Header>
      <div className="agent-page">
        <div className="flex min-h-0 min-w-0 flex-col">
          {client && (
            <div className="px-6">
              <SearchField
                inputRef={field}
                member={member}
                words={words}
                onWords={setWords}
              />
            </div>
          )}
          <div
            ref={feedBox}
            className="min-h-0 flex-1 overflow-y-auto px-6 pb-4"
          >
            {client && searching ? (
              <div className="mx-auto max-w-[680px]">
                <SearchHits
                  client={client}
                  member={member}
                  words={words}
                  now={now}
                  onOpen={(thread, item) => {
                    const e = mine.find((m) => m.thread.id === thread);
                    if (e) open(e.key, item);
                  }}
                  onBack={() => {
                    setWords('');
                    field.current?.focus();
                  }}
                />
              </div>
            ) : (
              <div className="mx-auto flex max-w-[680px] flex-col gap-4">
                {more && (
                  <Button
                    small
                    kind="quiet"
                    className="self-center"
                    onClick={() => void older()}
                  >
                    Older topics
                  </Button>
                )}
                {problem && (
                  <p role="alert" className="text-destructive-text">
                    {problem}
                  </p>
                )}
                {!topics.length && !problem && (
                  <p className="pt-16 text-center text-muted-foreground">
                    No topic yet. A message to {member.name} opens one: a fresh
                    thread that starts with its role and summary.
                  </p>
                )}
                {client &&
                  [...topics]
                    .reverse()
                    .map((topic) => (
                      <TopicCard
                        key={topic.thread.id}
                        topic={topic}
                        member={member}
                        client={client}
                        now={now}
                      />
                    ))}
              </div>
            )}
          </div>
          {client && (
            <div className="mx-auto w-full max-w-[720px] px-4 pb-4">
              <div className="mb-2 flex flex-col gap-2 empty:hidden">
                <ConnectionBanner client={client} />
                {online && signedOut && (
                  <Banner
                    icon={CircleAlert}
                    tone="problem"
                    action={
                      set &&
                      canSignIn(set) && (
                        <Button
                          small
                          kind="quiet"
                          onClick={() => openSignIn(client, member.agent)}
                        >
                          Sign in
                        </Button>
                      )
                    }
                  >
                    {program} is not signed in on {client.name}. The messages to{' '}
                    {member.name} wait until it is.
                  </Banner>
                )}
              </div>
              <Composer
                client={client}
                draftKey={`member/${member.id}`}
                folder={member.folder}
                commands={[]}
                placeholder={`Write to ${member.name}`}
                off={!online}
                left={choose}
                onSend={async (message) => {
                  if (into) {
                    // Into the topic that works it steers; elsewhere it waits.
                    await client.once(`threads/${into.thread.id}/messages`, {
                      ...message,
                      how: into === busy ? 'steer' : 'queue',
                    });
                    return;
                  }
                  await client.start({
                    agent: member.agent,
                    member: member.id,
                    message,
                  });
                }}
              />
            </div>
          )}
          {!client && (
            <p className="px-6 pb-6 text-muted-foreground">
              {member.machine} is not one of the machines of this app.
            </p>
          )}
        </div>
        <aside className="agent-rail" aria-label="Details">
          <SummaryPart project={project} member={member} client={client} />
          <section aria-label="Now" className="text-[13px]">
            <div className="page-label">Now</div>
            <p className="flex items-center gap-1.5">
              <AgentIcon kind={member.agent} size={13} />
              {working ? 'Works' : 'Idle'}
              {paused &&
                (working ? ', paused after this turn' : ' · Paused')} ·{' '}
              {member.machine}
            </p>
            <p className="text-muted-foreground">
              {count(
                mine.filter((e) => e.thread.createdAt >= today).length,
                'topic'
              )}{' '}
              today
            </p>
          </section>
          {client && queue.length > 0 && (
            <QueuePart
              queue={queue}
              why={why}
              client={client}
              onOpen={(id) => {
                const e = mine.find((m) => m.thread.id === id);
                if (e) open(e.key);
              }}
              onEdit={(message) => {
                setTarget(message.threadId);
                addToDraft(`member/${member.id}`, writtenOf(message, client));
              }}
            />
          )}
          <RolePart project={project} member={member} onAsk={setAsk} />
        </aside>
      </div>
      <Asked ask={ask} onClose={() => setAsk(null)} />
    </>
  );
}

/** The waiting messages of all topics of an agent, with what may be done. */
function QueuePart({
  queue,
  why,
  client,
  onOpen,
  onEdit,
}: {
  queue: Waiting[];
  why: string;
  client: Client;
  onOpen: (thread: string) => void;
  onEdit: (message: Message) => void;
}) {
  const online = client.state === 'online';
  const attempt = useAttempt();
  const take = (w: Waiting) =>
    client.call<Message>('DELETE', `threads/${w.thread}/queue/${w.id}`);
  return (
    <section aria-label="Queue" className="text-[13px]">
      <div className="page-label">Queue · {queue.length}</div>
      <p className="mb-1.5 text-xs text-muted-foreground">{why}</p>
      <ul className="flex flex-col gap-1.5">
        {queue.map((w) => (
          <li key={w.id} className="queue-line">
            <span className="flex items-baseline gap-1.5 text-xs text-muted-foreground">
              <span className="truncate">
                {w.from ?? 'You'} · {clock(w.at)}
                {w.held && ' · waits for you'}
              </span>
              <span className="ml-auto flex shrink-0">
                {w.sender === 'person' && (
                  <IconButton
                    icon={Pencil}
                    size={13}
                    label={`Edit: ${w.text}`}
                    tip="Edit"
                    className="h-5 w-5"
                    disabled={!online}
                    onClick={() =>
                      void attempt(take(w).then((message) => onEdit(message)))
                    }
                  />
                )}
                {w.held && (
                  <IconButton
                    icon={ArrowUp}
                    size={13}
                    label={`Send now: ${w.text}`}
                    tip="Send now"
                    className="h-5 w-5"
                    disabled={!online}
                    onClick={() =>
                      void attempt(
                        client.call('POST', `threads/${w.thread}/queue/${w.id}`)
                      )
                    }
                  />
                )}
                {(w.sender === 'person' ||
                  w.sender === 'schedule' ||
                  w.held) && (
                  <IconButton
                    icon={X}
                    size={13}
                    label={`Remove: ${w.text}`}
                    tip="Remove"
                    className="h-5 w-5"
                    disabled={!online}
                    onClick={() => void attempt(take(w))}
                  />
                )}
              </span>
            </span>
            <span className="block truncate">{w.text}</span>
            <button
              type="button"
              className="block max-w-full truncate text-xs text-muted-foreground hover:text-foreground"
              onClick={() => onOpen(w.thread)}
            >
              in {w.topic}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import type {
  Channel,
  Feed,
  Member,
  Project,
  SendMessage,
  Topic,
  Waiting,
} from '@agent-kit/protocol';
import { DropdownMenu } from '@agent-kit/ui';
import {
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  CircleAlert,
  Crown,
  Ellipsis,
  Hash,
  MessagesSquare,
  Pencil,
} from 'lucide-react';
import { AgentIcon } from './AgentIcon.tsx';
import {
  EntryLine,
  escapes,
  isMessage,
  LAST,
  PANEL,
  QueuePart,
  toPage,
  useReadOnScreen,
  type Fold,
} from './AgentPage.tsx';
import { useRoom, useWindowWidth } from './Activity.tsx';
import type { Client } from './client.ts';
import { Composer, ENTER } from './Composer.tsx';
import { addToDraft, draftOf } from './drafts.ts';
import { useStored } from './hooks.ts';
import { newIndex } from './messages.ts';
import { Asked, ChannelMenu, type Ask } from './Projects.tsx';
import {
  channelMembersOf,
  clientOf,
  mentionedMembers,
  pausedOf,
  threadsOf,
  threadsOfChannel,
  useProjects,
} from './projects.ts';
import { writtenOf } from './Queue.tsx';
import { Failed, Safe } from './Safe.tsx';
import { ConnectionBanner } from './Service.tsx';
import { canSignIn, setsOf } from './standing.ts';
import {
  TERMINAL_TOGGLE,
  TerminalButton,
  TerminalDrawer,
} from './TerminalDrawer.tsx';
import { Header, NO_ACTIVITY, ThreadView } from './ThreadView.tsx';
import { NewLine } from './Timeline.tsx';
import { Banner, Button, IconButton, MenuItem } from './ui.tsx';
import { isUnread, When } from './When.tsx';
import { agentName, clock, count } from './words.ts';
import { keyOf, useWorld, type Entry } from './world.ts';

// A shared channel of a project: unified chronological timeline across all
// participating agents and machines, with Slack-like right-hand thread panel
// and @Agent routing.

interface ChannelTopic {
  client: Client;
  topic: Topic;
  member: Member | undefined;
}

interface ChannelQueue {
  client: Client;
  items: Waiting[];
}

/** The topic open in the panel, per channel, while the app runs. */
const openChannelTopics = new Map<string, string>();
/** The last agent addressed in each channel, while the app runs. */
const lastChannelMembers = new Map<string, string>();

function ChannelTopicCard({
  item,
  now,
  fold,
  onFold,
  shown,
  onShow,
  moreThanOne,
}: {
  item: ChannelTopic;
  now: number;
  fold: Fold;
  onFold: (fold: Fold) => void;
  shown: boolean;
  onShow: () => void;
  moreThanOne: boolean;
}) {
  const { open } = useWorld();
  const { client, topic, member } = item;
  const thread = client.threads.get(topic.thread.id) ?? topic.thread;
  const first = topic.entries.find((e) => e.kind === 'in');
  const waits =
    topic.entries.length > 0 &&
    topic.entries.every((e) => e.kind === 'in' && e.queued);
  const starts = topic.entries.flatMap((e, i) => (isMessage(e) ? [i] : []));
  const from = fold === 'last' && starts.length > LAST ? starts.at(-LAST)! : 0;
  const hidden = topic.entries.slice(0, from).filter(isMessage).length;
  const folded = fold === 'folded';
  const card = useRef<HTMLElement>(null);
  useReadOnScreen(card, client, thread, !folded);
  const [since] = useState(() =>
    isUnread(thread) ? (thread.readAt ?? null) : undefined
  );
  const fresh = since === undefined ? -1 : newIndex(topic.entries, since);
  const lineAt = fresh < 0 ? -1 : Math.max(fresh, from);
  const speaker = member ?? { name: 'Agent' };
  return (
    <section
      ref={card}
      className="card topic"
      data-folded={folded || undefined}
      data-shown={shown || undefined}
      data-thread={thread.id}
      aria-label={thread.title}
    >
      <div className="flex items-center gap-1">
        <IconButton
          icon={folded ? ChevronRight : ChevronDown}
          size={14}
          label={folded ? 'Unfold' : 'Fold'}
          aria-expanded={!folded}
          className="-ml-1.5 h-[22px] w-[22px] shrink-0"
          onClick={() => onFold(folded ? 'last' : 'folded')}
        />
        <button
          type="button"
          className="topic-head"
          aria-expanded={shown}
          onClick={(e) => (toPage(e) ? open(keyOf(client, thread)) : onShow())}
        >
          <span className="channel-agent-badge">
            <span className="tile h-[18px] w-[18px] rounded-[5px] text-[10px]">
              {speaker.name.slice(0, 1)}
            </span>
            <span className="max-w-[110px] truncate font-medium">
              {speaker.name}
            </span>
            {moreThanOne && (
              <span className="text-muted-foreground">· {client.name}</span>
            )}
          </span>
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
          <ChevronRight
            size={14}
            strokeWidth={1.75}
            className="shrink-0 text-muted-foreground"
          />
        </button>
      </div>
      {!folded && (
        <>
          {hidden > 0 && (
            <button
              type="button"
              className="feed-line hover:text-foreground"
              onClick={() => (shown ? onFold('all') : onShow())}
            >
              <ChevronsUpDown size={13} strokeWidth={1.75} />
              {count(hidden, 'earlier message')}
            </button>
          )}
          <ul>
            {topic.entries.slice(from).map((entry, i) => (
              <Fragment key={from + i}>
                {from + i === lineAt && (
                  <li>
                    <NewLine />
                  </li>
                )}
                <EntryLine entry={entry} member={speaker} />
              </Fragment>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

/** Copies attached files from `fromClient` to `toClient` when sending across machines. */
async function transferAttachments(
  fromClient: Client,
  toClient: Client,
  draftKey: string,
  ids: string[] | undefined
): Promise<string[] | undefined> {
  if (!ids?.length || fromClient === toClient) return ids;
  const names = new Map(
    draftOf(draftKey).attachments.map((a) => [a.id, a.name])
  );
  const uploaded = await Promise.all(
    ids.map(async (id) => {
      const blob = await fromClient.file(id);
      const { id: nextId } = await toClient.upload(
        blob,
        names.get(id) ?? 'attachment'
      );
      return nextId;
    })
  );
  return uploaded;
}

export function ChannelPage({
  project,
  channel,
  before,
  now,
  sidebar,
  moreThanOne,
}: {
  project: Project;
  channel: Channel;
  before: ReactNode;
  now: number;
  sidebar: number;
  moreThanOne: boolean;
}) {
  const { all, open, openSignIn } = useWorld();
  const { clients, showPage } = useProjects();
  const [ask, setAsk] = useState<Ask | null>(null);
  const [topics, setTopics] = useState<ChannelTopic[]>([]);
  const [queues, setQueues] = useState<ChannelQueue[]>([]);
  const [moreByHost, setMoreByHost] = useState<Record<string, boolean>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [folds, setFolds] = useState<Record<string, Fold>>({});
  const [openedKeys, setOpenedKeys] = useState<Set<string>>(() => new Set());
  const [shownKey, setShownKey] = useState<string | undefined>(() =>
    openChannelTopics.get(channel.id)
  );
  const [panelWidth, setPanelWidth] = useStored('topic-panel', PANEL.usual);
  const feedBox = useRef<HTMLDivElement>(null);
  const panelBox = useRef<HTMLElement>(null);
  const lastClosedThread = useRef<string | null>(null);
  const [terminalOpen, setTerminalOpen] = useState(false);

  const participating = channelMembersOf(project, channel);
  const isMemberOnline = (m: Member) =>
    clientOf(clients, m)?.state === 'online';
  const onlineParticipating = participating.filter(isMemberOnline);
  const defaultMember =
    participating.find((m) => m.id === project.head && isMemberOnline(m)) ??
    onlineParticipating[0] ??
    participating.find((m) => m.id === project.head) ??
    participating[0];

  const [pickedMemberId, setPickedMemberId] = useState<string | undefined>(
    () => lastChannelMembers.get(channel.id) ?? defaultMember?.id
  );
  // Optional existing topic in this channel to reply into; null starts a new topic.
  const [targetTopicKey, setTargetTopicKey] = useState<string | null>(null);

  const targetMember =
    participating.find((m) => m.id === pickedMemberId) ?? defaultMember;
  const targetClient = targetMember
    ? clientOf(clients, targetMember)
    : undefined;
  const targetOnline = targetClient?.state === 'online';

  // Fallback online member/client so the composer stays usable for @mentions
  // even when the chosen default member is offline or unconnected.
  const fallbackOnlineMember = onlineParticipating[0];
  const fallbackOnlineClient = fallbackOnlineMember
    ? clientOf(clients, fallbackOnlineMember)
    : undefined;

  const selectMember = (id: string) => {
    setPickedMemberId(id);
    setTargetTopicKey(null);
    lastChannelMembers.set(channel.id, id);
  };

  const channelEntries = threadsOfChannel(all, project, channel);
  const shown = shownKey
    ? channelEntries.find((e) => e.key === shownKey)
    : undefined;
  const show = (key: string | undefined, restoreFocus = false) => {
    if (key) {
      openChannelTopics.set(channel.id, key);
      lastClosedThread.current = null;
    } else {
      if (restoreFocus && shown) lastClosedThread.current = shown.thread.id;
      openChannelTopics.delete(channel.id);
    }
    setShownKey(key);
  };

  // Restore keyboard focus to the topic card head when closing the side panel.
  useEffect(() => {
    if (shown || !lastClosedThread.current) return;
    const id = lastClosedThread.current;
    lastClosedThread.current = null;
    const head = feedBox.current?.querySelector<HTMLButtonElement>(
      `section.topic[data-thread="${id}"] .topic-head`
    );
    head?.focus();
  }, [shown]);

  // Resizable right-hand thread panel (same geometry as AgentPage).
  const room = useRoom(sidebar);
  const windowWidth = useWindowWidth();
  const most = Math.max(
    PANEL.least,
    Math.min(
      Math.round((windowWidth - sidebar) * 0.65),
      windowWidth - sidebar - PANEL.feed
    )
  );
  const wide = Math.min(Math.max(panelWidth, PANEL.least), most);
  const resize = (next: number) =>
    setPanelWidth(Math.round(Math.min(Math.max(next, PANEL.least), most)));

  useEffect(() => {
    if (!shownKey) return;
    const close = (e: KeyboardEvent) => {
      if (!escapes(e)) return;
      e.preventDefault();
      show(undefined, true);
    };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- show keeps its meaning
  }, [shownKey, shown]);

  useEffect(() => {
    const onToggle = () => setTerminalOpen((v) => !v);
    window.addEventListener(TERMINAL_TOGGLE, onToggle);
    return () => window.removeEventListener(TERMINAL_TOGGLE, onToggle);
  }, []);

  // All online machines hosting any agent of this project.
  const hosts = [
    ...new Set(
      project.members
        .map((m) => clientOf(clients, m))
        .filter((c): c is Client => c?.state === 'online')
    ),
  ];
  // Track which hosts have synced this channel so newly synced machines reload immediately.
  const hostSynced = (c: Client) =>
    Boolean(
      c.machine?.projects?.some(
        (p) =>
          p.id === project.id && p.channels?.some((ch) => ch.id === channel.id)
      )
    );
  const hostSig = hosts
    .map(
      (c) =>
        `${c.connection.id}:${c.machine?.channels ? '1' : '0'}:${hostSynced(c) ? '1' : '0'}`
    )
    .join();
  const changes = channelEntries
    .map(
      (e) =>
        `${e.key}:${e.thread.status}:${e.thread.startedAt}:${e.thread.queued}`
    )
    .join();

  const fetchHost = async (
    client: Client,
    beforeAt?: number
  ): Promise<{ feed: Feed; failed: boolean }> => {
    const query = beforeAt !== undefined ? `?before=${beforeAt}` : '';
    if (!client.machine?.channels) {
      // Older service without channel route: read local member feeds and filter.
      const localMembers = project.members.filter(
        (m) => clientOf([client], m) === client
      );
      const feeds = await Promise.all(
        localMembers.map((m) =>
          client
            .call<Feed>('GET', `members/${m.id}/feed${query}`)
            .catch(() => ({ topics: [], more: false }))
        )
      );
      return {
        failed: false,
        feed: {
          topics: feeds
            .flatMap((f) => f.topics)
            .filter((t) => t.thread.channel === channel.id),
          more: false,
          queue: [],
        },
      };
    }
    // Wait until syncProjects has delivered this channel to the machine.
    if (!hostSynced(client))
      return { failed: false, feed: { topics: [], more: false, queue: [] } };
    try {
      const feed = await client.call<Feed>(
        'GET',
        `projects/${project.id}/channels/${channel.id}${query}`
      );
      return { failed: false, feed };
    } catch {
      return {
        failed: true,
        feed: { topics: [], more: false, queue: [] },
      };
    }
  };

  useEffect(() => {
    if (!hosts.length) {
      setTopics([]);
      setQueues([]);
      setMoreByHost({});
      return;
    }
    let gone = false;
    void Promise.all(
      hosts.map(async (client) => ({ client, ...(await fetchHost(client)) }))
    ).then((results) => {
      if (gone) return;
      const byId = new Map(project.members.map((m) => [m.id, m]));
      const failed: string[] = [];
      const freshMap = new Map<string, ChannelTopic>();
      const nextQueues: ChannelQueue[] = [];
      const freshMore: Record<string, boolean> = {};
      for (const { client, feed, failed: bad } of results) {
        if (bad) failed.push(client.name);
        freshMore[client.connection.id] = feed.more;
        if (feed.queue?.length) nextQueues.push({ client, items: feed.queue });
        for (const topic of feed.topics) {
          const key = keyOf(client, topic.thread);
          freshMap.set(key, {
            client,
            topic,
            member: topic.thread.member
              ? byId.get(topic.thread.member)
              : undefined,
          });
        }
      }
      // Preserve previously loaded older pages while updating top-page topics.
      setTopics((prev) => {
        const activeHostIds = new Set(hosts.map((c) => c.connection.id));
        const merged = new Map<string, ChannelTopic>(freshMap);
        for (const old of prev) {
          const k = keyOf(old.client, old.topic.thread);
          if (merged.has(k)) continue;
          if (!activeHostIds.has(old.client.connection.id)) continue;
          // Drop deleted threads; keep older loaded threads that still exist.
          if (old.client.threads.has(old.topic.thread.id))
            merged.set(k, {
              ...old,
              member: old.topic.thread.member
                ? byId.get(old.topic.thread.member)
                : old.member,
            });
        }
        return [...merged.values()].sort(
          (a, b) => b.topic.thread.createdAt - a.topic.thread.createdAt
        );
      });
      setQueues(nextQueues);
      setMoreByHost((prev) => {
        const next: Record<string, boolean> = {};
        for (const h of hosts) {
          const cid = h.connection.id;
          // If the user already paginated past the end on a host, preserve false.
          next[cid] =
            cid in prev ? prev[cid]! && freshMore[cid]! : freshMore[cid]!;
        }
        return next;
      });
      setProblem(
        failed.length
          ? `${failed.join(' and ')} did not answer for #${channel.name}.`
          : null
      );
    });
    return () => {
      gone = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload on channel/host sync changes
  }, [project.id, channel.id, project.updated, changes, hostSig]);

  const newest = topics[0]
    ? keyOf(topics[0].client, topics[0].topic.thread)
    : undefined;
  useEffect(() => {
    const box = feedBox.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [newest]);

  const hasMore = Object.values(moreByHost).some(Boolean);
  const older = async () => {
    const eligible = hosts.filter((c) => moreByHost[c.connection.id]);
    if (!eligible.length) return;
    const byId = new Map(project.members.map((m) => [m.id, m]));
    const results = await Promise.all(
      eligible.map(async (client) => {
        // Ask each host for topics older than that host's own oldest loaded topic.
        const hostTopics = topics.filter((t) => t.client === client);
        const oldest = hostTopics.reduce<number | undefined>(
          (min, t) =>
            min === undefined
              ? t.topic.thread.createdAt
              : Math.min(min, t.topic.thread.createdAt),
          undefined
        );
        return { client, ...(await fetchHost(client, oldest)) };
      })
    );
    const failed: string[] = [];
    setTopics((prev) => {
      const merged = new Map(
        prev.map((p) => [keyOf(p.client, p.topic.thread), p])
      );
      for (const { client, feed, failed: bad } of results) {
        if (bad) failed.push(client.name);
        for (const topic of feed.topics) {
          const key = keyOf(client, topic.thread);
          if (!merged.has(key))
            merged.set(key, {
              client,
              topic,
              member: topic.thread.member
                ? byId.get(topic.thread.member)
                : undefined,
            });
        }
      }
      return [...merged.values()].sort(
        (a, b) => b.topic.thread.createdAt - a.topic.thread.createdAt
      );
    });
    setMoreByHost((prev) => {
      const next = { ...prev };
      for (const { client, feed, failed: bad } of results)
        if (!bad) next[client.connection.id] = feed.more;
      return next;
    });
    if (failed.length)
      setProblem(
        `${failed.join(' and ')} did not answer for #${channel.name}.`
      );
  };

  const targetTopic: Entry | undefined = targetTopicKey
    ? channelEntries.find((e) => e.key === targetTopicKey)
    : undefined;
  const recentTopics = channelEntries.slice(0, 5);
  const draftKey = `channel/${project.id}/${channel.id}`;

  // Composer uses the target topic's client, else the chosen member's client if
  // online, else any online participating client so @mentions always stay unblocked.
  const composerClient =
    targetTopic?.client ??
    (targetOnline ? targetClient : undefined) ??
    fallbackOnlineClient ??
    targetClient;
  const composerFolder =
    targetTopic?.thread.folder ??
    (targetOnline ? targetMember?.folder : undefined) ??
    fallbackOnlineMember?.folder ??
    targetMember?.folder;
  const composerOnline = composerClient?.state === 'online';

  const send = async (message: SendMessage) => {
    // Check @mentions against all project members first so mentioning an excluded
    // member in a scoped channel reports a clear error instead of misrouting.
    const allMentioned = mentionedMembers(message.text, project.members);
    const participatingIds = new Set(participating.map((m) => m.id));
    const excluded = allMentioned.filter((m) => !participatingIds.has(m.id));
    if (excluded.length) {
      throw new Error(
        `${excluded.map((m) => m.name).join(', ')} ${excluded.length === 1 ? 'is' : 'are'} not in #${channel.name}. Edit the channel to add them.`
      );
    }
    const mentioned = allMentioned;
    if (mentioned.length > 0) {
      const offline = mentioned.filter(
        (m) => clientOf(clients, m)?.state !== 'online'
      );
      if (offline.length) {
        throw new Error(
          `${offline.map((m) => `${m.name} (${m.machine})`).join(', ')} ${offline.length === 1 ? 'is' : 'are'} offline.`
        );
      }
      const tooOld = mentioned.filter(
        (m) => !clientOf(clients, m)?.machine?.channels
      );
      if (tooOld.length) {
        throw new Error(
          `Update Agent Kit on ${[...new Set(tooOld.map((m) => m.machine))].join(', ')} to use project channels.`
        );
      }
      if (
        mentioned.length === 1 &&
        targetTopic &&
        targetTopic.thread.member === mentioned[0]!.id
      ) {
        const attachments = composerClient
          ? await transferAttachments(
              composerClient,
              targetTopic.client,
              draftKey,
              message.attachments
            )
          : message.attachments;
        await targetTopic.client.once(
          `threads/${targetTopic.thread.id}/messages`,
          { ...message, ...(attachments && { attachments }) }
        );
        return;
      }
      const last = mentioned.at(-1)!;
      lastChannelMembers.set(channel.id, last.id);
      setPickedMemberId(last.id);
      setTargetTopicKey(null);
      const created = await Promise.all(
        mentioned.map(async (m) => {
          const c = clientOf(clients, m)!;
          const attachments = composerClient
            ? await transferAttachments(
                composerClient,
                c,
                draftKey,
                message.attachments
              )
            : message.attachments;
          const thread = await c.start(
            {
              agent: m.agent,
              member: m.id,
              channel: channel.id,
              message: { ...message, ...(attachments && { attachments }) },
            },
            `threads/channel/${channel.id}/${m.id}`
          );
          return keyOf(c, thread);
        })
      );
      setOpenedKeys((prev) => new Set([...prev, ...created]));
      return;
    }
    if (targetTopic) {
      const attachments = composerClient
        ? await transferAttachments(
            composerClient,
            targetTopic.client,
            draftKey,
            message.attachments
          )
        : message.attachments;
      await targetTopic.client.once(
        `threads/${targetTopic.thread.id}/messages`,
        { ...message, ...(attachments && { attachments }) }
      );
      return;
    }
    if (!targetMember || !targetClient || !targetOnline) {
      throw new Error(
        targetMember
          ? `${targetMember.name} (${targetMember.machine}) is offline. Pick an online agent or @mention one.`
          : 'Choose an online agent in this channel.'
      );
    }
    if (!targetClient.machine?.channels) {
      throw new Error(
        `Update Agent Kit on ${targetClient.name} to use project channels.`
      );
    }
    lastChannelMembers.set(channel.id, targetMember.id);
    const attachments = composerClient
      ? await transferAttachments(
          composerClient,
          targetClient,
          draftKey,
          message.attachments
        )
      : message.attachments;
    const thread = await targetClient.start(
      {
        agent: targetMember.agent,
        member: targetMember.id,
        channel: channel.id,
        message: { ...message, ...(attachments && { attachments }) },
      },
      `threads/channel/${channel.id}/${targetMember.id}`
    );
    setOpenedKeys((prev) => new Set([...prev, keyOf(targetClient, thread)]));
  };

  const info = targetClient?.machine?.agents.find(
    (a) => a.kind === targetMember?.agent
  );
  const program = targetMember ? agentName(targetMember.agent) : '';
  const signedOut = Boolean(info?.installed && !info.signedIn && !info.off);
  const set =
    targetClient && targetMember
      ? setsOf(targetClient).find((s) => s.kind === targetMember.agent)
      : undefined;

  const outdatedMachines = [
    ...new Set(
      participating
        .map((m) => clientOf(clients, m))
        .filter((c): c is Client =>
          Boolean(c?.state === 'online' && !c.machine?.channels)
        )
        .map((c) => c.name)
    ),
  ];

  const targetTopicMember = targetTopic
    ? project.members.find((m) => m.id === targetTopic.thread.member)
    : undefined;

  const choose = targetMember ? (
    <DropdownMenu>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          aria-label="Who gets this"
          className="flex max-w-[260px] min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-[13px] text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          {targetTopic ? (
            <>
              <MessagesSquare
                size={14}
                strokeWidth={1.75}
                className="shrink-0"
              />
              <span className="truncate">
                In {targetTopic.thread.title}
                {targetTopicMember ? ` (${targetTopicMember.name})` : ''}
              </span>
            </>
          ) : (
            <>
              <AgentIcon kind={targetMember.agent} size={13} />
              <span className="truncate">To @{targetMember.name}</span>
            </>
          )}
          <ChevronDown size={12} strokeWidth={2} className="shrink-0" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Content side="top" align="start" className="w-[300px]">
        {participating.map((m) => {
          const c = clientOf(clients, m);
          const isOnline = c?.state === 'online';
          const isHead = project.head === m.id;
          return (
            <MenuItem
              key={m.id}
              chosen={!targetTopic && targetMember.id === m.id}
              about={
                [
                  isHead && 'Head of staff',
                  moreThanOne && m.machine,
                  !isOnline && (c ? 'offline' : 'not connected'),
                  pausedOf(project, m) && 'paused',
                ]
                  .filter(Boolean)
                  .join(' · ') || undefined
              }
              onSelect={() => selectMember(m.id)}
            >
              @{m.name}
            </MenuItem>
          );
        })}
        {recentTopics.length > 0 && (
          <>
            <DropdownMenu.Separator />
            {recentTopics.map((e) => {
              const m = project.members.find((x) => x.id === e.thread.member);
              return (
                <MenuItem
                  key={e.key}
                  icon={MessagesSquare}
                  chosen={targetTopic?.key === e.key}
                  about={m ? `With ${m.name}` : undefined}
                  onSelect={() => setTargetTopicKey(e.key)}
                >
                  In {e.thread.title}
                </MenuItem>
              );
            })}
          </>
        )}
      </DropdownMenu.Content>
    </DropdownMenu>
  ) : null;

  const totalQueue = queues.reduce((n, q) => n + q.items.length, 0);
  const agentSuggestions = participating.map((m) => ({
    id: m.id,
    name: m.name,
    sub:
      [
        project.head === m.id && 'Head of staff',
        moreThanOne && m.machine,
        !isMemberOnline(m) && 'offline',
      ]
        .filter(Boolean)
        .join(' · ') || undefined,
  }));
  const keysLine = targetTopic
    ? `${ENTER} sends into ${targetTopic.thread.title}`
    : targetMember
      ? `${ENTER} sends to @${targetMember.name} · Mention @Agent to route to specific agents in this channel`
      : '';

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Header before={before}>
        <nav
          aria-label="Way back"
          className="flex min-w-0 flex-1 items-center gap-1.5"
        >
          <button
            type="button"
            className="truncate text-muted-foreground hover:text-foreground"
            onClick={() => showPage({ kind: 'project', id: project.id })}
          >
            {project.name}
          </button>
          <span className="text-muted-foreground">/</span>
          <Hash
            size={15}
            strokeWidth={2}
            className="shrink-0 text-muted-foreground"
          />
          <h1 className="truncate font-medium">{channel.name}</h1>
          {channel.description && (
            <span className="ml-2 hidden truncate text-[13px] text-muted-foreground md:inline">
              {channel.description}
            </span>
          )}
        </nav>
        {targetClient && targetMember && (
          <TerminalButton
            open={terminalOpen}
            disabled={!targetOnline}
            onClick={() => setTerminalOpen((v) => !v)}
          />
        )}
        <ChannelMenu
          project={project}
          channel={channel}
          onAsk={setAsk}
          trigger={
            <IconButton
              icon={Ellipsis}
              label={`Actions for #${channel.name}`}
            />
          }
        />
      </Header>
      <div
        className="agent-page"
        data-panel={shown ? (room ? 'beside' : 'over') : undefined}
        style={
          shown && room
            ? { gridTemplateColumns: `minmax(0, 1fr) ${wide}px` }
            : undefined
        }
      >
        <div className="agent-feed flex min-h-0 min-w-0 flex-col">
          <div
            ref={feedBox}
            className="min-h-0 flex-1 overflow-y-auto px-6 pb-4 pt-3"
          >
            <div className="mx-auto flex max-w-[680px] flex-col gap-4">
              {hasMore && (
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
                <div className="mx-auto max-w-[460px] pt-14 text-center">
                  <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-xl bg-accent text-foreground">
                    <Hash size={18} strokeWidth={2} />
                  </div>
                  <h2 className="text-base font-semibold">#{channel.name}</h2>
                  {channel.description && (
                    <p className="mt-1.5 text-[13.5px] text-muted-foreground">
                      {channel.description}
                    </p>
                  )}
                  <p className="mt-2 text-[13px] text-muted-foreground">
                    {participating.length > 0
                      ? `Shared space for ${participating.map((m) => m.name).join(', ')}. Write below or mention @Agent to bring an agent into this channel.`
                      : channel.members !== undefined
                        ? 'No participating agents in this channel yet. Edit the channel to add agents.'
                        : 'Add an agent to this project to start discussing here.'}
                  </p>
                </div>
              )}
              {[...topics].reverse().map((item) => {
                const key = keyOf(item.client, item.topic.thread);
                const defaultFold: Fold =
                  key === newest || openedKeys.has(key) ? 'last' : 'folded';
                return (
                  <ChannelTopicCard
                    key={key}
                    item={item}
                    now={now}
                    fold={folds[key] ?? defaultFold}
                    onFold={(fold) => setFolds({ ...folds, [key]: fold })}
                    shown={key === shown?.key}
                    onShow={() => show(key === shown?.key ? undefined : key)}
                    moreThanOne={moreThanOne}
                  />
                );
              })}
            </div>
          </div>
          {composerClient && targetMember && composerFolder ? (
            <div className="mx-auto w-full max-w-[720px] px-4 pb-4">
              <div className="mb-2 flex flex-col gap-2 empty:hidden">
                {targetClient && <ConnectionBanner client={targetClient} />}
                {outdatedMachines.length > 0 && (
                  <Banner icon={CircleAlert} tone="problem">
                    Update Agent Kit on {outdatedMachines.join(' and ')} to send
                    messages into #{channel.name}.
                  </Banner>
                )}
                {targetOnline && signedOut && targetClient && (
                  <Banner
                    icon={CircleAlert}
                    tone="problem"
                    action={
                      set &&
                      canSignIn(set) && (
                        <Button
                          small
                          kind="quiet"
                          onClick={() =>
                            openSignIn(targetClient, targetMember.agent)
                          }
                        >
                          Sign in
                        </Button>
                      )
                    }
                  >
                    {program} is not signed in on {targetClient.name}. Messages
                    to {targetMember.name} wait until it is.
                  </Banner>
                )}
              </div>
              <Composer
                client={composerClient}
                clients={clients}
                draftKey={draftKey}
                agents={agentSuggestions}
                folder={composerFolder}
                commands={[]}
                placeholder={`Message #${channel.name} (mention @Agent or send to ${targetMember.name})`}
                off={!composerOnline}
                left={choose}
                onSend={send}
              />
              {composerOnline && keysLine && (
                <p className="keys-line" role="note" aria-label="Keys">
                  {keysLine}
                </p>
              )}
            </div>
          ) : (
            <div className="mx-auto flex w-full max-w-[720px] items-center justify-between gap-3 px-6 pb-6 text-[13px] text-muted-foreground">
              <span>
                {participating.length === 0
                  ? channel.members !== undefined
                    ? `No agents are assigned to #${channel.name}.`
                    : `Add an agent to ${project.name} to message #${channel.name}.`
                  : `None of the machines for #${channel.name}'s agents are connected to this app.`}
              </span>
              {participating.length === 0 && channel.members !== undefined && (
                <Button
                  small
                  kind="second"
                  onClick={() =>
                    setAsk({ kind: 'edit-channel', project, channel })
                  }
                >
                  Edit channel
                </Button>
              )}
            </div>
          )}
        </div>
        {shown && (
          <aside
            ref={panelBox}
            className="topic-panel"
            aria-label={`Topic: ${shown.thread.title}`}
          >
            {room && (
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize the topic"
                aria-valuenow={wide}
                aria-valuemin={PANEL.least}
                aria-valuemax={most}
                tabIndex={0}
                className="panel-edge"
                onDoubleClick={() => setPanelWidth(PANEL.usual)}
                onKeyDown={(e) => {
                  const by =
                    e.key === 'ArrowLeft'
                      ? 16
                      : e.key === 'ArrowRight'
                        ? -16
                        : 0;
                  if (!by) return;
                  e.preventDefault();
                  resize(wide + by);
                }}
                onPointerDown={(e) =>
                  e.currentTarget.setPointerCapture(e.pointerId)
                }
                onPointerMove={(e) => {
                  const box = panelBox.current;
                  if (box && e.currentTarget.hasPointerCapture(e.pointerId))
                    resize(box.getBoundingClientRect().right - e.clientX);
                }}
              />
            )}
            <Safe
              key={shown.key}
              instead={
                <Failed
                  title="This topic could not be shown"
                  about="It goes on by itself. Open it as a page instead."
                  more={
                    <>
                      <Button
                        kind="second"
                        onClick={() => {
                          show(undefined);
                          open(shown.key);
                        }}
                      >
                        Open as page
                      </Button>
                      <Button
                        kind="second"
                        onClick={() => show(undefined, true)}
                      >
                        Close
                      </Button>
                    </>
                  }
                />
              }
            >
              <ThreadView
                entry={shown}
                before={null}
                toRequest={0}
                activity={NO_ACTIVITY}
                moreThanOne={moreThanOne}
                panel={{
                  narrow: !room,
                  onClose: () => show(undefined, true),
                  onPage: () => {
                    show(undefined);
                    open(shown.key);
                  },
                }}
              />
            </Safe>
          </aside>
        )}
        {!shown && (
          <aside className="agent-rail" aria-label="Channel details">
            <section aria-label="About">
              <div className="page-label">
                About
                <IconButton
                  icon={Pencil}
                  size={14}
                  label="Edit channel"
                  className="ml-auto h-6 w-6"
                  onClick={() =>
                    setAsk({ kind: 'edit-channel', project, channel })
                  }
                />
              </div>
              <p className="whitespace-pre-wrap text-[13px] leading-5 text-muted-foreground">
                {channel.description ||
                  'No topic description yet. Add one so every agent starts with the goal of this channel.'}
              </p>
            </section>
            <section aria-label="Channel agents">
              <div className="page-label">
                Agents · {participating.length}
                <span className="ml-auto text-xs font-normal">
                  {channel.members !== undefined ? 'selected' : 'all'}
                </span>
              </div>
              {participating.length === 0 ? (
                <p className="text-[13px] text-muted-foreground">
                  {channel.members !== undefined
                    ? 'No agents assigned. Edit this channel to add agents.'
                    : 'No agents in this project yet.'}
                </p>
              ) : (
                <ul className="flex flex-col gap-1">
                  {participating.map((member) => {
                    const working = threadsOf(all, member).some(
                      (e) =>
                        e.thread.channel === channel.id &&
                        e.thread.status === 'working'
                    );
                    const isOnline =
                      clientOf(clients, member)?.state === 'online';
                    return (
                      <li key={member.id}>
                        <button
                          type="button"
                          className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-[13px] hover:bg-accent"
                          onClick={() =>
                            showPage({ kind: 'member', id: member.id })
                          }
                        >
                          <span className="tile h-6 w-6 rounded-[7px] text-[11px]">
                            {member.name.slice(0, 1)}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center gap-1">
                              <b className="truncate font-medium">
                                {member.name}
                              </b>
                              {project.head === member.id && (
                                <Crown
                                  size={11}
                                  strokeWidth={2}
                                  className="shrink-0 text-muted-foreground"
                                />
                              )}
                            </span>
                            <span className="block truncate text-xs text-muted-foreground">
                              {working
                                ? 'Working in channel'
                                : !isOnline
                                  ? `Offline · ${member.machine}`
                                  : member.machine}
                            </span>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
            {totalQueue > 0 &&
              queues.map(({ client, items }) => (
                <QueuePart
                  key={client.connection.id}
                  queue={items}
                  why="Waiting in this channel."
                  client={client}
                  onOpen={(id) => {
                    const found = channelEntries.find(
                      (e) => e.client === client && e.thread.id === id
                    );
                    if (found) show(found.key);
                  }}
                  onEdit={(message) => {
                    const found = channelEntries.find(
                      (e) =>
                        e.client === client && e.thread.id === message.threadId
                    );
                    if (found) setTargetTopicKey(found.key);
                    addToDraft(draftKey, writtenOf(message, client));
                  }}
                />
              ))}
          </aside>
        )}
      </div>
      {targetClient && targetMember && (
        <TerminalDrawer
          client={targetClient}
          folder={targetMember.folder}
          open={terminalOpen}
          onClose={() => setTerminalOpen(false)}
        />
      )}
      <Asked ask={ask} onClose={() => setAsk(null)} />
    </div>
  );
}

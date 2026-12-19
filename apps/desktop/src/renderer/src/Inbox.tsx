import { useEffect, useMemo, useRef, useState } from 'react';
import { cn, useToast } from '@agent-kit/ui';
import {
  ArrowDown,
  CheckCheck,
  Copy,
  ExternalLink,
  Hash,
  Inbox as Tray,
  MailOpen,
} from 'lucide-react';
import type {
  AgentColor,
  Channel,
  ChannelMessage,
  Feed,
  Item,
  Member,
  Project,
  SendMessage,
  Topic,
} from '@agent-kit/protocol';
import { mergeChannelStreams } from './channels.ts';
import type { Client } from './client.ts';
import { Composer } from './Composer.tsx';
import { keysOf } from './keys.ts';
import {
  channelMembersOf,
  channelsOf,
  clientOf,
  memberOf,
  mentionedMembers,
  useProjects,
} from './projects.ts';
import {
  AgentAvatar,
  clearThreadManuallyUnread,
  getChannelReadAt,
  hasYouMention,
  isChannelTopicManualUnread,
  markChannelTopicRead,
  PersonAvatar,
  setChannelTopicReadAt,
  SlackBody,
  subscribeChannelRead,
  UnreadJumpPill,
} from './slack.tsx';
import { Header } from './ThreadView.tsx';
import {
  Button,
  contextPoint,
  CopyButton,
  IconButton,
  MenuItem,
  PointMenu,
} from './ui.tsx';
import { isUnread } from './When.tsx';
import { clock, count } from './words.ts';
import { inbox, useWorld, type Entry, type InboxEntry } from './world.ts';

// T-11 Board 4.1: Slack-like unified Inbox of topics and mentions.
// Unread until opened; nothing to mark done; reply in place.

interface CardMsg {
  id: string;
  authorName: string;
  member?: Member;
  isPerson: boolean;
  isHead?: boolean;
  text: string;
  at: number;
  seenBy?: Array<{
    id: string;
    name: string;
    color?: AgentColor;
    icon?: Member['icon'];
    at?: number;
  }>;
}

interface ChannelTopicCard {
  kind: 'channel';
  id: string;
  project: Project;
  channel: Channel;
  root: ChannelMessage;
  topicMessages: ChannelMessage[];
  messages: CardMsg[];
  participants: string[];
  memberNames: string[];
  mentionsYou: boolean;
  unread: boolean;
  updatedAt: number;
  lastAgent?: Member;
}

interface ThreadTopicCard {
  kind: 'thread';
  id: string;
  entry: Entry;
  inboxKind?: InboxEntry['kind'];
  project?: Project;
  member?: Member;
  channel?: Channel;
  messages: CardMsg[];
  participants: string[];
  memberNames: string[];
  mentionsYou: boolean;
  unread: boolean;
  updatedAt: number;
}

type InboxCardItem = ChannelTopicCard | ThreadTopicCard;

/** Your own answer, which goes into the topic as your message. */
async function answerThread(entry: Entry, message: SendMessage) {
  const { client, thread } = entry;
  await client.once(`threads/${thread.id}/messages`, {
    ...message,
    ...(thread.status === 'working' && { how: 'queue' as const }),
  });
}

/** A topic of an agent that failed, opened again with its first message. */
async function startAgain({ client, thread }: Entry) {
  const { items } = await client.call<{ items: Item[] }>(
    'GET',
    `threads/${thread.id}/items`
  );
  const first = items.find(
    (i) => i.content.kind === 'user' && i.content.from.kind === 'person'
  )?.content;
  if (first?.kind !== 'user')
    throw new Error('This topic has no first message of yours to send again.');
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

function formatParticipants(names: string[]): string {
  if (names.length === 0) return '';
  if (names.length === 1) return names[0]!;
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

function formatInboxTime(at: number, now: number): string {
  const d = new Date(at);
  const startToday = new Date(now);
  startToday.setHours(0, 0, 0, 0);
  const startDay = new Date(at);
  startDay.setHours(0, 0, 0, 0);
  const diffDays = Math.round(
    (startToday.getTime() - startDay.getTime()) / 86_400_000
  );
  if (diffDays === 0) return clock(at);
  if (diffDays > 0 && diffDays < 7) {
    return d.toLocaleDateString(window.desktop.locale, { weekday: 'short' });
  }
  return d.toLocaleDateString(window.desktop.locale, {
    day: 'numeric',
    month: 'short',
  });
}

function InboxTopicCardView({
  card,
  now,
  highlighted,
  clients,
  onMarkRead,
  onMarkUnread,
}: {
  card: InboxCardItem;
  now: number;
  highlighted: boolean;
  clients: Client[];
  onMarkRead: () => void;
  onMarkUnread: () => void;
}) {
  const { open } = useWorld();
  const { showPage } = useProjects();
  const { addToast } = useToast();
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const cardRef = useRef<HTMLElement>(null);
  const [ctxAt, setCtxAt] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (highlighted) {
      cardRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [highlighted]);

  const visibleMessages = expanded ? card.messages : card.messages.slice(-2);
  const hiddenCount = card.messages.length - visibleMessages.length;

  const markRead = () => {
    if (card.unread) onMarkRead();
  };

  const composerClient =
    card.kind === 'channel'
      ? (clients.find(
          (c) => c.state === 'online' && Boolean(c.machine?.channelChat)
        ) ?? clients[0])
      : card.entry.client;

  const sendReply = async (outgoing: SendMessage) => {
    const clean = outgoing.text.trim();
    const attachments = outgoing.attachments ?? [];
    if ((!clean && !attachments.length) || busy) return;
    setBusy(true);
    try {
      if (card.kind === 'channel') {
        const chatClients = clients.filter(
          (c) => c.state === 'online' && Boolean(c.machine?.channelChat)
        );
        if (!chatClients.length) {
          throw new Error('No online machine supports channel chat.');
        }
        const participating = channelMembersOf(card.project, card.channel);
        const participatingIds = new Set(participating.map((m) => m.id));
        const allMentioned = mentionedMembers(clean, card.project.members);
        const excluded = allMentioned.filter(
          (m) => !participatingIds.has(m.id)
        );
        if (excluded.length) {
          throw new Error(
            `${excluded.map((m) => m.name).join(', ')} ${excluded.length === 1 ? 'is' : 'are'} not in #${card.channel.name}.`
          );
        }
        const fallbackAgent =
          card.lastAgent && participatingIds.has(card.lastAgent.id)
            ? card.lastAgent
            : undefined;
        const targets = allMentioned.length
          ? allMentioned
          : fallbackAgent
            ? [fallbackAgent]
            : [];
        const offline = targets.filter(
          (m) => clientOf(clients, m)?.state !== 'online'
        );
        if (offline.length) {
          throw new Error(
            `${offline.map((m) => `${m.name} (${m.machine})`).join(', ')} ${offline.length === 1 ? 'is' : 'are'} offline.`
          );
        }
        const outdated = targets.filter(
          (m) => !clientOf(clients, m)?.machine?.channelChat
        );
        if (outdated.length) {
          throw new Error(
            `Update Agent Kit on ${[...new Set(outdated.map((m) => m.machine))].join(', ')} to use channel chat.`
          );
        }

        const sourceIsOnlineChat = Boolean(
          composerClient && chatClients.includes(composerClient)
        );
        const primary =
          (attachments.length && sourceIsOnlineChat && composerClient) ||
          (targets[0] && clientOf(chatClients, targets[0])) ||
          chatClients[0]!;
        let primaryAttachments = attachments;
        if (attachments.length && primary !== composerClient) {
          if (!composerClient || composerClient.state !== 'online') {
            throw new Error(
              'The machine holding the attached files is offline. Attach them again.'
            );
          }
          const reuploaded: string[] = [];
          for (const attId of attachments) {
            const blob = await composerClient.file(attId);
            const uploaded = await primary.upload(blob, attId);
            reuploaded.push(uploaded.id);
          }
          primaryAttachments = reuploaded;
        }
        const ensureTopicSynced = async (client: Client) => {
          const hasRoot = client
            .channelMessagesOf(card.channel.id)
            .some((m) => m.id === card.root.id);
          if (hasRoot || !card.topicMessages.length) return;
          const compatible = client.machine?.projectNotes
            ? card.topicMessages
            : card.topicMessages.filter((m) => m.text.trim().length > 0);
          if (!compatible.length) return;
          await client.call('POST', `channels/${card.channel.id}/sync`, {
            messages: compatible,
          });
        };
        await ensureTopicSynced(primary);

        const id = `cm_${crypto.randomUUID().replace(/-/g, '').slice(0, 9)}`;
        const createdAt = Date.now();
        const primaryTargets = targets
          .filter((m) => clientOf(chatClients, m) === primary)
          .map((m) => m.id);
        const { message } = await primary.call<{ message: ChannelMessage }>(
          'POST',
          `channels/${card.channel.id}/messages`,
          {
            id,
            projectId: card.project.id,
            replyTo: card.root.id,
            text: clean,
            ...(primaryAttachments.length
              ? { attachments: primaryAttachments }
              : {}),
            author: { kind: 'person' },
            createdAt,
            localOnly: true,
            targets: primaryTargets,
            wake: primaryTargets.length > 0,
          }
        );
        primary.putChannelMessage(message);

        const others = chatClients.filter((c) => c !== primary);
        const hasAttachments = Boolean(
          primaryAttachments.length && message.attachments?.length
        );
        const blobs =
          others.length && hasAttachments
            ? (
                await Promise.all(
                  message.attachments!.map(async (att) => {
                    try {
                      const blob = await primary.file(att.id);
                      return { name: att.name, blob };
                    } catch {
                      return null;
                    }
                  })
                )
              ).filter((x): x is { name: string; blob: Blob } => x !== null)
            : [];
        const replicate = async (other: Client): Promise<string | null> => {
          const otherTargets = targets
            .filter((m) => clientOf(chatClients, m) === other)
            .map((m) => m.id);
          const remoteAttachments: string[] = [];
          for (const { blob, name } of blobs) {
            try {
              const uploaded = await other.upload(blob, name);
              remoteAttachments.push(uploaded.id);
            } catch {
              // Keep trying remaining attachments; text still replicates if present.
            }
          }
          if (!clean && !remoteAttachments.length) {
            return otherTargets.length > 0
              ? `Could not send attachments to ${other.machine?.name ?? other.name}; mentioned agents there were not woken.`
              : null;
          }
          try {
            await ensureTopicSynced(other);
            const res = await other.call<{ message: ChannelMessage }>(
              'POST',
              `channels/${card.channel.id}/messages`,
              {
                id,
                projectId: card.project.id,
                replyTo: card.root.id,
                text: clean,
                ...(remoteAttachments.length
                  ? { attachments: remoteAttachments }
                  : {}),
                author: { kind: 'person' },
                createdAt,
                localOnly: true,
                targets: otherTargets,
                wake: otherTargets.length > 0,
              }
            );
            other.putChannelMessage(res.message);
            return null;
          } catch {
            return otherTargets.length > 0
              ? `Could not wake mentioned agents on ${other.machine?.name ?? other.name}.`
              : null;
          }
        };
        const targetedOthers = others.filter((other) =>
          targets.some((m) => clientOf(chatClients, m) === other)
        );
        const passiveOthers = others.filter(
          (other) => !targetedOthers.includes(other)
        );
        for (const other of passiveOthers) void replicate(other);
        if (targetedOthers.length) {
          const warnings = (
            await Promise.all(targetedOthers.map(replicate))
          ).filter((w): w is string => w !== null);
          if (warnings.length) {
            addToast({ message: warnings.join(' ') });
          }
        }
        markChannelTopicRead(
          card.root.id,
          Math.max(Date.now(), message.createdAt)
        );
      } else {
        await answerThread(card.entry, { ...outgoing, text: clean });
      }
      onMarkRead();
    } finally {
      setBusy(false);
    }
  };

  const isFailed = card.kind === 'thread' && card.inboxKind === 'failed';
  const isApproval =
    card.kind === 'thread' &&
    card.entry.thread.status === 'needs_you' &&
    !card.entry.thread.ask;
  const quickAnswers =
    card.kind === 'thread' && card.entry.thread.ask?.wanted
      ? (card.entry.thread.ask.answers ?? [])
      : [];
  const memberOnline =
    card.kind === 'thread' && card.member
      ? clientOf(clients, card.member)?.state === 'online'
      : false;

  const openTarget = () => {
    markRead();
    if (card.kind === 'channel') {
      showPage({
        kind: 'channel',
        project: card.project.id,
        id: card.channel.id,
      });
    } else if (card.member) {
      showPage({ kind: 'member', id: card.member.id });
    } else {
      open(card.entry.key);
    }
  };

  const titleLabel =
    card.kind === 'channel'
      ? `#${card.channel.name}`
      : card.member
        ? card.member.name
        : card.entry.thread.title;

  const subline =
    card.kind === 'channel'
      ? `${card.project.name} · ${formatParticipants(card.participants)}`
      : card.project && card.member
        ? `${card.project.name} · ${formatParticipants(card.participants)}`
        : card.entry.client.name;

  const placeholder =
    card.kind === 'channel'
      ? 'Reply in the topic…'
      : card.member
        ? `Reply to ${card.member.name}…`
        : 'Reply in the topic…';

  const canReply =
    card.kind === 'channel'
      ? clients.some(
          (c) => c.state === 'online' && Boolean(c.machine?.channelChat)
        )
      : card.entry.client.state === 'online';

  const composerFolder =
    card.kind === 'channel'
      ? (channelMembersOf(card.project, card.channel).find(
          (m) => composerClient && clientOf(clients, m) === composerClient
        )?.folder ??
        card.project.members[0]?.folder ??
        '')
      : (card.member?.folder ?? card.entry.thread.folder ?? '');

  const agentSuggestions =
    card.kind === 'channel'
      ? channelMembersOf(card.project, card.channel).map((m) => ({
          id: m.id,
          name: m.name,
          sub:
            [
              card.project.head === m.id && 'Head of staff',
              clients.length > 1 && m.machine,
              clientOf(clients, m)?.state !== 'online' && 'offline',
            ]
              .filter(Boolean)
              .join(' · ') || undefined,
        }))
      : undefined;

  const openLabel =
    card.kind === 'channel'
      ? `Open in #${card.channel.name}`
      : card.member
        ? `Open in ${card.member.name}`
        : 'Open thread';
  const latestText = card.messages.at(-1)?.text ?? '';

  return (
    <article
      ref={cardRef}
      data-inbox-id={card.id}
      data-unread={card.unread || undefined}
      aria-label={`Topic in ${titleLabel}`}
      className="inbox-topic-card group"
      onClick={(e) => {
        if (window.getSelection()?.toString()) return;
        if (
          e.target instanceof Element &&
          e.target.closest(
            'a, button, input, textarea, [role="listbox"], [role="option"]'
          )
        ) {
          return;
        }
        markRead();
      }}
      onContextMenu={(e) => {
        if (window.getSelection()?.toString()) return;
        if (
          e.target instanceof Element &&
          e.target.closest('input, textarea')
        ) {
          return;
        }
        e.preventDefault();
        setCtxAt(contextPoint(e));
      }}
    >
      <PointMenu at={ctxAt} onClose={() => setCtxAt(null)}>
        <MenuItem icon={ExternalLink} onSelect={openTarget}>
          {openLabel}
        </MenuItem>
        {card.unread ? (
          <MenuItem icon={CheckCheck} onSelect={markRead}>
            Mark as read
          </MenuItem>
        ) : (
          <MenuItem icon={MailOpen} onSelect={onMarkUnread}>
            Mark as unread
          </MenuItem>
        )}
        {latestText && (
          <MenuItem
            icon={Copy}
            onSelect={() => void navigator.clipboard.writeText(latestText)}
          >
            Copy latest message
          </MenuItem>
        )}
      </PointMenu>
      <header className="flex items-start gap-2.5 px-0.5">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            {card.kind === 'channel' ? (
              <button
                type="button"
                className="inline-flex items-center gap-1 text-[14px] font-semibold text-foreground hover:underline"
                onClick={(e) => {
                  e.stopPropagation();
                  openTarget();
                }}
              >
                <Hash
                  size={14}
                  strokeWidth={2}
                  className="shrink-0 text-muted-foreground"
                />
                <span className="truncate">{card.channel.name}</span>
              </button>
            ) : card.member ? (
              <button
                type="button"
                className="inline-flex items-center gap-1.5 text-[14px] font-semibold text-foreground hover:underline"
                onClick={(e) => {
                  e.stopPropagation();
                  openTarget();
                }}
              >
                <AgentAvatar
                  name={card.member.name}
                  color={card.member.color}
                  icon={card.member.icon}
                  size="xs"
                  online={memberOnline}
                />
                <span className="truncate">{card.member.name}</span>
              </button>
            ) : (
              <button
                type="button"
                className="truncate text-[14px] font-semibold text-foreground hover:underline"
                onClick={(e) => {
                  e.stopPropagation();
                  openTarget();
                }}
              >
                {card.entry.thread.title}
              </button>
            )}
          </div>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">
            {subline}
          </p>
        </div>
        <div
          className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
          role="toolbar"
          aria-label="Topic actions"
        >
          <button
            type="button"
            className="channel-action-btn"
            aria-label={openLabel}
            data-tip={openLabel}
            onClick={(e) => {
              e.stopPropagation();
              openTarget();
            }}
          >
            <ExternalLink size={14} strokeWidth={1.75} />
          </button>
          <button
            type="button"
            className="channel-action-btn"
            aria-label={card.unread ? 'Mark as read' : 'Mark as unread'}
            data-tip={card.unread ? 'Mark as read' : 'Mark as unread'}
            onClick={(e) => {
              e.stopPropagation();
              if (card.unread) markRead();
              else onMarkUnread();
            }}
          >
            {card.unread ? (
              <CheckCheck size={14} strokeWidth={1.75} />
            ) : (
              <MailOpen size={14} strokeWidth={1.75} />
            )}
          </button>
          {latestText && (
            <CopyButton
              text={latestText}
              label="Copy latest message"
              size={14}
              className="channel-action-btn h-7 w-7"
            />
          )}
        </div>
      </header>

      <div
        className={cn(
          'inbox-topic-box flex flex-col gap-3 px-4 py-3.5',
          highlighted && 'ring-2 ring-info/60'
        )}
      >
        {hiddenCount > 0 && (
          <button
            type="button"
            className="self-start text-xs font-medium text-info-text hover:underline"
            onClick={(e) => {
              e.stopPropagation();
              setExpanded(true);
              markRead();
            }}
          >
            {count(hiddenCount, 'more reply', 'more replies')}
          </button>
        )}

        <div className="flex flex-col gap-3">
          {visibleMessages.map((msg) => {
            return (
              <div key={msg.id} className="flex items-start gap-2.5">
                {msg.isPerson ? (
                  <PersonAvatar size="md" />
                ) : (
                  <AgentAvatar
                    name={msg.authorName}
                    color={msg.member?.color}
                    icon={msg.member?.icon}
                    size="md"
                  />
                )}
                <div className="min-w-0 flex-1">
                  <div className="mb-0.5 flex flex-wrap items-center gap-1.5">
                    <span className="text-[13.5px] font-semibold text-foreground">
                      {msg.authorName}
                    </span>
                    <time className="text-[11.5px] tabular-nums text-muted-foreground">
                      {formatInboxTime(msg.at, now)}
                    </time>
                  </div>
                  <div className="text-[13.5px] leading-[20px] text-foreground">
                    <SlackBody
                      content={msg.text}
                      memberNames={card.memberNames}
                    />
                  </div>
                </div>
                {msg.seenBy && msg.seenBy.length > 0 && (
                  <div
                    className="ml-2 inline-flex shrink-0 items-center gap-0.5 self-end pb-0.5"
                    role="group"
                    aria-label={`Seen by ${msg.seenBy.map((s) => s.name).join(', ')}`}
                  >
                    {msg.seenBy.map((s) => (
                      <span
                        key={s.id}
                        data-tip={`Seen by ${s.name}${s.at ? ` · ${clock(s.at)}` : ''}`}
                        className="inline-flex"
                      >
                        <AgentAvatar
                          name={s.name}
                          color={s.color}
                          icon={s.icon}
                          size="xs"
                        />
                      </span>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {isFailed && card.kind === 'thread' && (
          <div className="flex flex-col gap-2 pt-1">
            <p className="text-[13px] text-destructive-text">
              The topic failed
              {card.entry.thread.statusReason
                ? `: ${card.entry.thread.statusReason}`
                : '.'}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                small
                disabled={busy}
                onClick={(e) => {
                  e.stopPropagation();
                  setBusy(true);
                  void startAgain(card.entry)
                    .catch((err: Error) => addToast({ message: err.message }))
                    .finally(() => setBusy(false));
                }}
              >
                Start the topic again
              </Button>
              <Button
                small
                kind="second"
                onClick={(e) => {
                  e.stopPropagation();
                  open(card.entry.key);
                }}
              >
                Open the thread
              </Button>
              <Button
                small
                kind="quiet"
                disabled={busy}
                onClick={(e) => {
                  e.stopPropagation();
                  setBusy(true);
                  void card.entry.client
                    .call('PATCH', `threads/${card.entry.thread.id}`, {
                      archived: true,
                    })
                    .catch((err: Error) => addToast({ message: err.message }))
                    .finally(() => setBusy(false));
                }}
              >
                Leave it
              </Button>
            </div>
          </div>
        )}

        {isApproval && card.kind === 'thread' && (
          <div className="flex flex-wrap gap-2 pt-1">
            <Button
              small
              onClick={(e) => {
                e.stopPropagation();
                open(card.entry.key);
              }}
            >
              Open thread to review
            </Button>
          </div>
        )}

        {quickAnswers.length > 0 && (
          <div className="flex flex-wrap gap-1.5 pt-0.5">
            {quickAnswers.map((words) => (
              <Button
                key={words}
                small
                kind="second"
                disabled={busy}
                onClick={(e) => {
                  e.stopPropagation();
                  void sendReply({ text: words }).catch((error: Error) => {
                    addToast({ message: error.message });
                  });
                }}
              >
                {words}
              </Button>
            ))}
          </div>
        )}

        {!isFailed && !isApproval && composerClient && (
          <div className="pt-0.5" onClick={(e) => e.stopPropagation()}>
            <Composer
              key={`inbox:${card.id}`}
              client={composerClient}
              clients={clients}
              folder={composerFolder}
              workspaceFolder={composerFolder || undefined}
              draftKey={`inbox/${card.id}`}
              autoFocus={false}
              commands={[]}
              placeholder={canReply ? placeholder : 'Machine is offline'}
              working={false}
              off={!canReply || busy}
              agents={agentSuggestions}
              onSend={sendReply}
              onStop={() => {}}
            />
          </div>
        )}
      </div>
    </article>
  );
}

/** Slack-like unified Inbox of topics and mentions (Board 4.1). */
export function InboxPage({
  before,
  now,
  openKey,
  onNext,
}: {
  before: React.ReactNode;
  now: number;
  openKey?: string;
  onNext: () => void;
}) {
  const { all } = useWorld();
  const { projects, clients } = useProjects();
  const [tick, setTick] = useState(0);
  const [focusedId, setFocusedId] = useState<string | undefined>(openKey);
  const [feedsByMember, setFeedsByMember] = useState<Map<string, Topic[]>>(
    () => new Map()
  );

  useEffect(() => {
    if (openKey) setFocusedId(openKey);
  }, [openKey]);

  useEffect(() => subscribeChannelRead(() => setTick((n) => n + 1)), []);

  const activeProjects = useMemo(
    () => projects.filter((p) => !p.archived),
    [projects]
  );

  const onlineChatClients = useMemo(
    () =>
      clients.filter(
        (c) => c.state === 'online' && Boolean(c.machine?.channelChat)
      ),
    [clients]
  );
  const chatSig = onlineChatClients
    .map((c) => c.connection.id)
    .sort()
    .join(',');

  // Subscribe to live WS channel_message events across online machines.
  useEffect(() => {
    const unsubs = onlineChatClients.map((c) =>
      c.channelChanged.subscribe(() => setTick((n) => n + 1))
    );
    return () => unsubs.forEach((u) => u());
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by chatSig
  }, [chatSig]);

  // Fetch messages for all active project channels so Inbox reflects channel topics live.
  const channelIdsSig = activeProjects
    .flatMap((p) => channelsOf(p).map((c) => c.id))
    .sort()
    .join(',');

  useEffect(() => {
    if (!onlineChatClients.length || !channelIdsSig) return;
    let cancelled = false;
    const ids = channelIdsSig.split(',');
    void Promise.all(
      ids.flatMap((chId) =>
        onlineChatClients.map(async (client) => {
          try {
            const { messages } = await client.call<{
              messages: ChannelMessage[];
            }>('GET', `channels/${chId}/messages`);
            if (cancelled) return;
            for (const m of messages) client.putChannelMessage(m);
          } catch {
            /* ignore unavailable channel */
          }
        })
      )
    ).then(() => {
      if (!cancelled) setTick((n) => n + 1);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload when channels or online machines change
  }, [channelIdsSig, chatSig]);

  // Fetch recent feed summaries incrementally per member so streaming in one
  // thread doesn't cancel and refetch every other agent's feed.
  const memberSpecs = useMemo(
    () =>
      activeProjects.flatMap((p) =>
        p.members
          .map((m) => {
            const client = clientOf(clients, m);
            if (!client || client.state !== 'online') return null;
            const sig = `${client.connection.id}:${all
              .filter((e) => !e.thread.archived && e.thread.member === m.id)
              .map(
                (e) =>
                  `${e.thread.id}:${e.thread.updatedAt}:${e.thread.ask?.at ?? 0}`
              )
              .join(',')}`;
            return { member: m, client, sig };
          })
          .filter(
            (x): x is { member: Member; client: Client; sig: string } =>
              x !== null
          )
      ),
    [activeProjects, all, clients]
  );
  const loadedMemberSigRef = useRef<Map<string, string>>(new Map());

  useEffect(() => {
    const activeIds = new Set(memberSpecs.map((s) => s.member.id));
    let removed = false;
    for (const id of [...loadedMemberSigRef.current.keys()]) {
      if (!activeIds.has(id)) {
        loadedMemberSigRef.current.delete(id);
        removed = true;
      }
    }
    if (removed) {
      setFeedsByMember((prev) => {
        const next = new Map(prev);
        for (const id of [...next.keys()]) {
          if (!activeIds.has(id)) next.delete(id);
        }
        return next;
      });
    }
    const dirty = memberSpecs.filter(
      (s) => loadedMemberSigRef.current.get(s.member.id) !== s.sig
    );
    if (!dirty.length) return;
    let cancelled = false;
    for (const { member, client, sig } of dirty) {
      loadedMemberSigRef.current.set(member.id, sig);
      void client
        .call<Feed>('GET', `members/${member.id}/feed`)
        .then((feed) => {
          if (cancelled) return;
          setFeedsByMember((prev) => {
            const next = new Map(prev);
            next.set(member.id, feed.topics);
            return next;
          });
        })
        .catch(() => {
          if (loadedMemberSigRef.current.get(member.id) === sig) {
            loadedMemberSigRef.current.delete(member.id);
          }
        });
    }
    return () => {
      cancelled = true;
    };
  }, [memberSpecs]);

  // Build unified Slack-style Inbox topic cards (channel topics + DM topics + waiting/failed).
  const cards = useMemo<InboxCardItem[]>(() => {
    void tick;
    const out: InboxCardItem[] = [];
    const seenChannelTopicIds = new Set<string>();

    // 1. Channel topics across active projects.
    for (const project of activeProjects) {
      const membersById = new Map(project.members.map((m) => [m.id, m]));
      const memberNames = project.members.map((m) => m.name);
      for (const channel of channelsOf(project)) {
        const stream = mergeChannelStreams(
          onlineChatClients.map((c) => c.channelMessagesOf(channel.id))
        );
        if (!stream.length) continue;
        const roots: ChannelMessage[] = [];
        const repliesByRoot = new Map<string, ChannelMessage[]>();
        for (const msg of stream) {
          if (msg.replyTo) {
            const list = repliesByRoot.get(msg.replyTo) ?? [];
            list.push(msg);
            repliesByRoot.set(msg.replyTo, list);
          } else {
            roots.push(msg);
          }
        }
        for (const root of roots) {
          const replies = repliesByRoot.get(root.id) ?? [];
          const full = [root, ...replies];
          const mentionsYou = full.some(
            (m) => m.author.kind !== 'person' && hasYouMention(m.text)
          );
          const hasPerson = full.some((m) => m.author.kind === 'person');
          if (!replies.length && !mentionsYou && !hasPerson) continue;
          seenChannelTopicIds.add(root.id);
          const participants: string[] = [];
          const seenWho = new Set<string>();
          let lastAgent: Member | undefined;
          const messages: CardMsg[] = [];
          for (const m of full) {
            const isPerson = m.author.kind === 'person';
            const mem =
              m.author.kind === 'member'
                ? membersById.get(m.author.id)
                : undefined;
            const authorName =
              m.author.kind === 'person' ? 'You' : (mem?.name ?? m.author.name);
            if (!seenWho.has(authorName)) {
              seenWho.add(authorName);
              participants.push(authorName);
            }
            if (mem) lastAgent = mem;
            const body =
              m.text.trim() ||
              (m.attachments?.length
                ? `Attached ${m.attachments.map((a) => a.name).join(', ')}`
                : '');
            if (body) {
              messages.push({
                id: m.id,
                authorName,
                member: mem,
                isPerson,
                isHead: Boolean(mem && project.head === mem.id),
                text: body,
                at: m.createdAt,
                seenBy: m.seenBy?.map((s) => {
                  const sm = membersById.get(s.id);
                  return {
                    id: s.id,
                    name: sm?.name ?? s.name,
                    color: sm?.color,
                    icon: sm?.icon,
                    at: s.at,
                  };
                }),
              });
            }
          }
          if (!messages.length) continue;
          const updatedAt = Math.max(...full.map((m) => m.createdAt));
          const lastMsg = full.at(-1)!;
          const readAt = getChannelReadAt(root.id);
          const unread =
            isChannelTopicManualUnread(root.id) ||
            (lastMsg.author.kind !== 'person' && updatedAt > readAt);
          out.push({
            kind: 'channel',
            id: `ch:${root.id}`,
            project,
            channel,
            root,
            topicMessages: full,
            messages,
            participants,
            memberNames,
            mentionsYou,
            unread,
            updatedAt,
            lastAgent,
          });
        }
      }
    }

    // 2. Agent DM topics & waiting/failed threads.
    const inboxByKey = new Map(inbox(all).map((i) => [i.entry.key, i]));
    const topicByThreadId = new Map<string, Topic>();
    for (const list of feedsByMember.values()) {
      for (const t of list) topicByThreadId.set(t.thread.id, t);
    }

    for (const entry of all) {
      const { thread } = entry;
      if (thread.archived) continue;
      const inboxItem = inboxByKey.get(entry.key);
      // Skip non-urgent channel-backed sessions that are already shown as a
      // channel topic card; keep failed / needs_you / ask_owner items visible.
      if (
        !inboxItem &&
        thread.channelReplyTo &&
        seenChannelTopicIds.has(thread.channelReplyTo)
      ) {
        continue;
      }
      const foundActive = memberOf(activeProjects, thread.member);
      // Include every active DM topic of an active project member, plus any waiting/failed thread.
      const isDirectProjectTopic = Boolean(foundActive && !thread.channel);
      if (!isDirectProjectTopic && !inboxItem) continue;

      const found = foundActive ?? memberOf(projects, thread.member);
      const project = found?.project;
      const member = found?.member;
      const memberNames = project ? project.members.map((m) => m.name) : [];
      const feedTopic = topicByThreadId.get(thread.id);
      const messages: CardMsg[] = [];
      if (feedTopic) {
        for (let idx = 0; idx < feedTopic.entries.length; idx++) {
          const e = feedTopic.entries[idx]!;
          if (e.kind === 'in') {
            const fromMember =
              e.from !== null
                ? project?.members.find((m) => m.name === e.from)
                : undefined;
            const hasLaterAgentStep = feedTopic.entries
              .slice(idx + 1)
              .some(
                (next) =>
                  next.kind === 'out' ||
                  next.kind === 'ask' ||
                  next.kind === 'work'
              );
            const seenByAgent =
              member &&
              !e.queued &&
              (hasLaterAgentStep || thread.startedAt !== undefined);
            messages.push({
              id: `${thread.id}:in:${e.at}:${idx}`,
              authorName: e.from ?? 'You',
              member: fromMember,
              isPerson: e.from === null,
              isHead: Boolean(fromMember && project?.head === fromMember.id),
              text: e.text,
              at: e.at,
              ...(seenByAgent && {
                seenBy: [
                  {
                    id: member.id,
                    name: member.name,
                    color: member.color,
                    icon: member.icon,
                    at: hasLaterAgentStep
                      ? undefined
                      : (thread.startedAt ?? undefined),
                  },
                ],
              }),
            });
          } else if (e.kind === 'out') {
            messages.push({
              id: `${thread.id}:out:${e.at}:${idx}`,
              authorName: member?.name ?? thread.title,
              member,
              isPerson: false,
              isHead: Boolean(member && project?.head === member.id),
              text: e.text,
              at: e.at,
            });
          } else if (e.kind === 'ask') {
            const decorate = e.wanted && !hasYouMention(e.text);
            messages.push({
              id: `${thread.id}:ask:${e.at}:${idx}`,
              authorName: member?.name ?? thread.title,
              member,
              isPerson: false,
              isHead: Boolean(member && project?.head === member.id),
              text: decorate ? `@you ${e.text}` : e.text,
              at: e.at,
            });
          }
        }
      }
      // Ensure an active ask_owner is always shown even if the cached feed lags.
      if (
        thread.ask &&
        !messages.some(
          (m) => m.at === thread.ask!.at && m.text.includes(thread.ask!.text)
        )
      ) {
        const decorate = thread.ask.wanted && !hasYouMention(thread.ask.text);
        messages.push({
          id: `${thread.id}:ask:${thread.ask.at}`,
          authorName: member?.name ?? thread.title,
          member,
          isPerson: false,
          isHead: Boolean(member && project?.head === member.id),
          text: decorate ? `@you ${thread.ask.text}` : thread.ask.text,
          at: thread.ask.at,
        });
      }
      if (!messages.length && inboxItem?.kind !== 'failed') {
        messages.push({
          id: `${thread.id}:title`,
          authorName: member?.name ?? thread.title,
          member,
          isPerson: false,
          text: thread.statusReason ?? thread.title,
          at: thread.updatedAt,
        });
      }
      const mentionsYou =
        Boolean(thread.ask?.wanted) ||
        thread.status === 'needs_you' ||
        messages.some((m) => !m.isPerson && hasYouMention(m.text));
      const unread =
        isUnread(thread) ||
        Boolean(thread.ask) ||
        thread.status === 'needs_you' ||
        thread.status === 'failed';
      const participants = member ? ['You', member.name] : ['You'];
      out.push({
        kind: 'thread',
        id: entry.key,
        entry,
        inboxKind: inboxItem?.kind,
        project,
        member,
        messages,
        participants,
        memberNames,
        mentionsYou,
        unread,
        updatedAt: Math.max(thread.updatedAt, thread.ask?.at ?? 0),
      });
    }

    return out.sort(
      (a, b) =>
        Number(b.mentionsYou && b.unread) - Number(a.mentionsYou && a.unread) ||
        b.updatedAt - a.updatedAt
    );
  }, [activeProjects, all, feedsByMember, onlineChatClients, projects, tick]);

  const markCardRead = (card: InboxCardItem) => {
    if (card.kind === 'channel') {
      markChannelTopicRead(card.root.id, Math.max(Date.now(), card.updatedAt));
      for (const { client, thread, key } of all) {
        if (
          thread.unread &&
          client.state === 'online' &&
          thread.channel === card.channel.id &&
          thread.channelReplyTo === card.root.id
        ) {
          clearThreadManuallyUnread(key);
          void client
            .call('PATCH', `threads/${thread.id}`, { unread: false })
            .catch(() => {});
        }
      }
    } else {
      const { client, thread, key } = card.entry;
      if (isUnread(thread)) {
        clearThreadManuallyUnread(key);
        void client
          .call('PATCH', `threads/${thread.id}`, { unread: false })
          .catch(() => {});
      }
      if (thread.ask && !thread.ask.wanted) {
        void client.call('DELETE', `threads/${thread.id}/ask`).catch(() => {});
      }
    }
  };

  const markCardUnread = (card: InboxCardItem) => {
    if (card.kind === 'channel') {
      const latestAt = card.topicMessages.at(-1)?.createdAt ?? card.updatedAt;
      setChannelTopicReadAt(card.root.id, Math.max(0, latestAt - 1));
      for (const { client, thread } of all) {
        if (
          !thread.unread &&
          client.state === 'online' &&
          thread.channel === card.channel.id &&
          thread.channelReplyTo === card.root.id
        ) {
          void client
            .call('PATCH', `threads/${thread.id}`, { unread: true })
            .catch(() => {});
        }
      }
    } else {
      const { client, thread } = card.entry;
      if (client.state === 'online') {
        void client
          .call('PATCH', `threads/${thread.id}`, { unread: true })
          .catch(() => {});
      }
    }
  };

  const unreadCards = useMemo(() => cards.filter((c) => c.unread), [cards]);
  const markableCards = useMemo(
    () =>
      cards.filter((c) =>
        c.kind === 'channel'
          ? c.unread
          : c.entry.client.state === 'online' &&
            (isUnread(c.entry.thread) ||
              Boolean(c.entry.thread.ask && !c.entry.thread.ask.wanted))
      ),
    [cards]
  );
  const anyUnread = unreadCards.length > 0;
  const anyMarkable = markableCards.length > 0;
  const unreadSig = unreadCards.map((c) => c.id).join(',');
  const feedBox = useRef<HTMLDivElement>(null);
  const [headerMenuAt, setHeaderMenuAt] = useState<{
    x: number;
    y: number;
  } | null>(null);

  const markAllRead = () => {
    for (const card of markableCards) markCardRead(card);
  };

  const jumpNextUnread = () => {
    if (!unreadCards.length) {
      onNext();
      return;
    }
    const idx = unreadCards.findIndex((c) => c.id === focusedId);
    const next = unreadCards[(idx + 1) % unreadCards.length]!;
    setFocusedId(next.id);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        onContextMenu={(e) => {
          e.preventDefault();
          setHeaderMenuAt(contextPoint(e));
        }}
      >
        <Header before={before}>
          <Tray
            size={16}
            strokeWidth={1.75}
            className="text-muted-foreground"
          />
          <h1 className="font-medium">Inbox</h1>
          <span className="ml-1 hidden truncate text-xs text-muted-foreground sm:inline">
            Topics and mentions. New replies first.
          </span>
          <span className="ml-auto" />
          {anyUnread && (
            <IconButton
              icon={ArrowDown}
              label="Next unread"
              keys={keysOf('next-waiting')}
              onClick={jumpNextUnread}
            />
          )}
        </Header>
      </div>
      <PointMenu at={headerMenuAt} onClose={() => setHeaderMenuAt(null)}>
        <MenuItem
          icon={CheckCheck}
          about={anyMarkable ? undefined : 'Nothing new to read'}
          disabled={!anyMarkable}
          onSelect={markAllRead}
        >
          Mark all as read
        </MenuItem>
      </PointMenu>

      <div className="relative flex min-h-0 flex-1 flex-col">
        <div ref={feedBox} className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
          <div className="flex w-full flex-col gap-5 pb-8">
            {cards.length === 0 ? (
              <div className="mx-auto max-w-[440px] py-20 text-center">
                <h2 className="text-base font-semibold">
                  Nothing waits for you
                </h2>
                <p className="mt-1.5 text-[13px] text-muted-foreground">
                  Topics and mentions across channels and direct messages appear
                  here.
                </p>
              </div>
            ) : (
              cards.map((card) => (
                <InboxTopicCardView
                  key={card.id}
                  card={card}
                  now={now}
                  highlighted={Boolean(focusedId && card.id === focusedId)}
                  clients={clients}
                  onMarkRead={() => markCardRead(card)}
                  onMarkUnread={() => markCardUnread(card)}
                />
              ))
            )}
          </div>
        </div>
        <UnreadJumpPill
          scrollerRef={feedBox}
          signature={unreadSig}
          singular="thread"
          plural="threads"
          onBeforeJump={(el) => {
            if (el.dataset.inboxId) setFocusedId(el.dataset.inboxId);
          }}
        />
      </div>
    </div>
  );
}

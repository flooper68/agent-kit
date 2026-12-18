import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  mergeReactions,
  mergeSeenBy,
  type Channel,
  type ChannelMessage,
  type Member,
  type PostChannelMessage,
  type Project,
  type ReactionOp,
  type ToggleReaction,
} from '@agent-kit/protocol';
export { mergeReactions, mergeSeenBy };
import type { Client } from './client.ts';
import { clientOf } from './projects.ts';

// Shared Slack-style channel chat state, LWW reaction aggregation, and
// cross-machine sync across all online channelChat-capable services.

export const QUICK_EMOJIS = ['👍', '👀', '✅', '🔥'] as const;
export const PICKER_EMOJIS = [
  '👍',
  '👎',
  '👀',
  '✅',
  '❤️',
  '🔥',
  '🎉',
  '🚀',
  '🤔',
  '💡',
  '🙌',
  '⚡',
] as const;

export interface ReactionSummary {
  emoji: string;
  count: number;
  mine: boolean;
  names: string[];
}

/** Merges two copies of the same ChannelMessage across machines. */
export function mergeChannelMessage(
  existing: ChannelMessage | undefined,
  incoming: ChannelMessage
): ChannelMessage {
  if (!existing) return incoming;
  const reactions = mergeReactions(existing.reactions, incoming.reactions);
  const seenBy = mergeSeenBy(existing.seenBy, incoming.seenBy);
  const threadRef = existing.threadRef ?? incoming.threadRef;
  const attachments = existing.attachments?.length
    ? existing.attachments
    : incoming.attachments;
  const latestReactionAt = reactions.reduce((m, r) => Math.max(m, r.at), 0);
  const latestSeenAt = seenBy.reduce((m, s) => Math.max(m, s.at), 0);
  const updatedAt = Math.max(
    existing.updatedAt,
    incoming.updatedAt,
    latestReactionAt,
    latestSeenAt
  );
  return {
    ...existing,
    updatedAt,
    ...(threadRef ? { threadRef } : {}),
    ...(attachments?.length ? { attachments } : {}),
    ...(reactions.length ? { reactions } : {}),
    ...(seenBy.length ? { seenBy } : {}),
  };
}

const SYNC_CHUNK = 500;

async function syncInChunks(
  client: Client,
  channelId: string,
  messages: ChannelMessage[]
) {
  // Services before 0.6 reject empty-text attachment-only messages on sync;
  // skip those on older services so the rest of the chunk still converges.
  const compatible = client.machine?.projectNotes
    ? messages
    : messages.filter((m) => m.text.trim().length > 0);
  for (let i = 0; i < compatible.length; i += SYNC_CHUNK) {
    await client.call('POST', `channels/${channelId}/sync`, {
      messages: compatible.slice(i, i + SYNC_CHUNK),
    });
  }
}

/** Merges channel message lists from multiple machines into chronological order. */
export function mergeChannelStreams(
  lists: ChannelMessage[][]
): ChannelMessage[] {
  const byId = new Map<string, ChannelMessage>();
  for (const list of lists) {
    for (const msg of list) {
      byId.set(msg.id, mergeChannelMessage(byId.get(msg.id), msg));
    }
  }
  return [...byId.values()].sort(
    (a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)
  );
}

/** Summarizes active (`on === true`) emoji reactions for display as pills. */
export function reactionSummary(reactions?: ReactionOp[]): ReactionSummary[] {
  if (!reactions?.length) return [];
  const active = mergeReactions(reactions).filter((r) => r.on);
  const byEmoji = new Map<string, ReactionSummary>();
  for (const op of active) {
    let entry = byEmoji.get(op.emoji);
    if (!entry) {
      entry = { emoji: op.emoji, count: 0, mine: false, names: [] };
      byEmoji.set(op.emoji, entry);
    }
    entry.count++;
    if (op.by === 'person') entry.mine = true;
    entry.names.push(op.byName ?? (op.by === 'person' ? 'You' : op.by));
  }
  return [...byEmoji.values()];
}

const sameMessage = (a: ChannelMessage, b: ChannelMessage): boolean => {
  if (
    a.text !== b.text ||
    a.updatedAt !== b.updatedAt ||
    a.threadRef !== b.threadRef ||
    Boolean(a.attachments?.length) !== Boolean(b.attachments?.length)
  )
    return false;
  const ar = mergeReactions(a.reactions);
  const br = mergeReactions(b.reactions);
  if (ar.length !== br.length) return false;
  if (
    !ar.every(
      (x, i) =>
        x.emoji === br[i]!.emoji &&
        x.by === br[i]!.by &&
        x.on === br[i]!.on &&
        x.at === br[i]!.at
    )
  )
    return false;
  const as = mergeSeenBy(a.seenBy);
  const bs = mergeSeenBy(b.seenBy);
  if (as.length !== bs.length) return false;
  return as.every(
    (x, i) => x.id === bs[i]!.id && x.name === bs[i]!.name && x.at === bs[i]!.at
  );
};

const randomMessageId = () => {
  const bytes = new Uint8Array(9);
  crypto.getRandomValues(bytes);
  const chars = '0123456789abcdefghijklmnopqrstuvwxyz';
  let out = 'cm_';
  for (const b of bytes) out += chars[b % chars.length];
  return out;
};

/**
 * Live Slack-style channel chat across all online `channelChat`-capable machines:
 * subscribes to live WS `channel_message` events, merges history across machines,
 * syncs behind machines idempotently, and exposes `postMessage` + `toggleReaction`.
 */
export function useChannelChat(
  clients: Client[],
  project: Project,
  channel: Channel
) {
  const [tick, setTick] = useState(0);
  const [loaded, setLoaded] = useState(false);

  const onlineChatClients = useMemo(
    () =>
      clients.filter(
        (c) => c.state === 'online' && Boolean(c.machine?.channelChat)
      ),
    [clients]
  );

  const onlineSig = onlineChatClients
    .map((c) => c.connection.id)
    .sort()
    .join(',');

  // Subscribe to live WS channel_message updates from every online machine.
  useEffect(() => {
    const unsubs = onlineChatClients.map((c) =>
      c.channelChanged.subscribe(() => setTick((n) => n + 1))
    );
    return () => unsubs.forEach((u) => u());
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by onlineSig
  }, [onlineSig]);

  // Fetch initial channel messages from all online machines and converge diffs.
  useEffect(() => {
    let gone = false;
    if (!onlineChatClients.length) {
      setLoaded(true);
      return;
    }
    void Promise.all(
      onlineChatClients.map(async (client) => {
        try {
          const { messages } = await client.call<{
            messages: ChannelMessage[];
          }>('GET', `channels/${channel.id}/messages`);
          for (const msg of messages) client.putChannelMessage(msg);
          return { client, messages };
        } catch {
          return { client, messages: [] as ChannelMessage[] };
        }
      })
    ).then((results) => {
      if (gone) return;
      setLoaded(true);
      setTick((n) => n + 1);
      // Push any messages or newer reaction ops missing on another online machine.
      if (results.length < 2) return;
      const merged = mergeChannelStreams(results.map((r) => r.messages));
      for (const { client, messages } of results) {
        const localById = new Map(messages.map((m) => [m.id, m]));
        const diff = merged.filter((m) => {
          const local = localById.get(m.id);
          return !local || !sameMessage(local, m);
        });
        if (diff.length) {
          void syncInChunks(client, channel.id, diff).catch(() => {});
        }
      }
    });
    return () => {
      gone = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload when channel or online machines change
  }, [channel.id, onlineSig]);

  const messages = useMemo(
    () => {
      void tick;
      return mergeChannelStreams(
        onlineChatClients.map((c) => c.channelMessagesOf(channel.id))
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- tick tracks WS + fetch updates
    [channel.id, onlineSig, tick]
  );

  // Sync any newly arrived WS message from one machine to other online machines.
  const syncedDigest = useRef<Map<string, string>>(new Map());
  useEffect(() => {
    if (!loaded || onlineChatClients.length < 2 || !messages.length) return;
    for (const client of onlineChatClients) {
      const localById = new Map(
        client.channelMessagesOf(channel.id).map((m) => [m.id, m])
      );
      const diff = messages.filter((m) => {
        const local = localById.get(m.id);
        return !local || !sameMessage(local, m);
      });
      if (!diff.length) continue;
      const digest = diff
        .map(
          (m) =>
            `${m.id}:${m.updatedAt}:${m.reactions?.length ?? 0}:${m.seenBy?.length ?? 0}:${m.attachments?.length ?? 0}`
        )
        .join('|');
      const key = `${client.connection.id}:${channel.id}`;
      if (syncedDigest.current.get(key) === digest) continue;
      syncedDigest.current.set(key, digest);
      void syncInChunks(client, channel.id, diff).catch(() => {
        syncedDigest.current.delete(key);
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- driven by merged messages + onlineSig + loaded
  }, [loaded, messages, channel.id, onlineSig]);

  const postMessage = useCallback(
    async (
      text: string,
      opts?: {
        replyTo?: string;
        targets?: Member[];
        attachments?: string[];
        sourceClient?: Client;
        onWarning?: (message: string) => void;
      }
    ): Promise<ChannelMessage> => {
      if (!onlineChatClients.length) {
        throw new Error('No online machine supports channel chat yet.');
      }
      const id = randomMessageId();
      const createdAt = Date.now();
      const targets = opts?.targets ?? [];
      const attachmentIds = opts?.attachments?.length
        ? opts.attachments
        : undefined;
      // Group target members by their host client so every online machine wakes its own agents.
      const targetsByClient = new Map<Client, string[]>();
      for (const m of targets) {
        const host = clientOf(onlineChatClients, m);
        if (host) {
          const list = targetsByClient.get(host) ?? [];
          list.push(m.id);
          targetsByClient.set(host, list);
        }
      }
      // Prefer the client that already holds uploaded attachments as primary.
      const sourceIsOnlineChat = Boolean(
        opts?.sourceClient && onlineChatClients.includes(opts.sourceClient)
      );
      const primary =
        (attachmentIds && sourceIsOnlineChat && opts?.sourceClient) ||
        [...targetsByClient.keys()][0] ||
        onlineChatClients[0]!;

      let primaryAttachments = attachmentIds;
      if (attachmentIds && !sourceIsOnlineChat) {
        if (!opts?.sourceClient || opts.sourceClient.state !== 'online') {
          throw new Error(
            'The machine holding the attached files is offline. Attach them again.'
          );
        }
        const reuploaded: string[] = [];
        for (const attId of attachmentIds) {
          const blob = await opts.sourceClient.file(attId);
          const uploaded = await primary.upload(blob, attId);
          reuploaded.push(uploaded.id);
        }
        primaryAttachments = reuploaded;
      }

      const basePayload: PostChannelMessage = {
        id,
        projectId: project.id,
        text,
        ...(opts?.replyTo ? { replyTo: opts.replyTo } : {}),
        author: { kind: 'person' },
        createdAt,
        localOnly: true,
      };
      const primaryTargets = targetsByClient.get(primary) ?? [];
      const { message } = await primary.call<{
        message: ChannelMessage;
        woken: string[];
      }>('POST', `channels/${channel.id}/messages`, {
        ...basePayload,
        ...(primaryAttachments ? { attachments: primaryAttachments } : {}),
        targets: primaryTargets,
        wake: primaryTargets.length > 0,
      });
      primary.putChannelMessage(message);

      // Replicate to every other online machine (copying attached files so remote mentioned agents receive them).
      const others = onlineChatClients.filter((c) => c !== primary);
      if (others.length) {
        const hasAttachments = Boolean(
          primaryAttachments && message.attachments?.length
        );
        const downloaded = hasAttachments
          ? await Promise.all(
              message.attachments!.map(async (att) => {
                try {
                  const blob = await primary.file(att.id);
                  return { name: att.name, blob };
                } catch {
                  return null;
                }
              })
            )
          : [];
        const blobs = downloaded.filter(
          (x): x is { name: string; blob: Blob } => x !== null
        );
        const downloadMissed =
          hasAttachments && blobs.length < (message.attachments?.length ?? 0);

        const replicate = async (client: Client): Promise<string | null> => {
          const remoteTargets = targetsByClient.get(client) ?? [];
          const machineLabel = client.machine?.name ?? client.name;
          const remoteAttachments: string[] = [];
          let uploadFailed = false;
          for (const { blob, name } of blobs) {
            try {
              const uploaded = await client.upload(blob, name);
              remoteAttachments.push(uploaded.id);
            } catch {
              uploadFailed = true;
            }
          }
          if (!text.trim() && !remoteAttachments.length) {
            return remoteTargets.length > 0
              ? `Could not send attachments to ${machineLabel}; mentioned agents there were not woken.`
              : null;
          }
          try {
            const res = await client.call<{ message: ChannelMessage }>(
              'POST',
              `channels/${channel.id}/messages`,
              {
                ...basePayload,
                ...(remoteAttachments.length
                  ? { attachments: remoteAttachments }
                  : {}),
                targets: remoteTargets,
                wake: remoteTargets.length > 0,
              }
            );
            client.putChannelMessage(res.message);
            if (remoteTargets.length > 0 && (downloadMissed || uploadFailed)) {
              return `Message sent to ${machineLabel}, but one or more attachments could not be copied there.`;
            }
            return null;
          } catch {
            return remoteTargets.length > 0
              ? `Could not wake mentioned agents on ${machineLabel}.`
              : null;
          }
        };

        const targetedOthers = others.filter(
          (c) => (targetsByClient.get(c)?.length ?? 0) > 0
        );
        const passiveOthers = others.filter(
          (c) => (targetsByClient.get(c)?.length ?? 0) === 0
        );
        for (const client of passiveOthers) {
          void replicate(client);
        }
        if (targetedOthers.length) {
          const warnings = (
            await Promise.all(targetedOthers.map(replicate))
          ).filter((w): w is string => w !== null);
          if (warnings.length) {
            opts?.onWarning?.(warnings.join(' '));
          }
        }
      }
      return message;
    },
    [onlineChatClients, project.id, channel.id]
  );

  const toggleReaction = useCallback(
    async (messageId: string, emoji: string) => {
      if (!onlineChatClients.length) return;
      const current = messages.find((m) => m.id === messageId);
      const prevOp = current?.reactions?.find(
        (r) => r.emoji === emoji && r.by === 'person'
      );
      const nextOn = !(prevOp?.on ?? false);
      const at = Math.max(Date.now(), (prevOp?.at ?? 0) + 1);
      const payload: ToggleReaction = {
        emoji,
        by: 'person',
        byName: 'You',
        on: nextOn,
        at,
      };
      const primary =
        onlineChatClients.find((c) =>
          c.channelMessagesOf(channel.id).some((m) => m.id === messageId)
        ) ?? onlineChatClients[0]!;
      if (
        current &&
        !primary.channelMessagesOf(channel.id).some((m) => m.id === messageId)
      ) {
        await primary.call('POST', `channels/${channel.id}/sync`, {
          messages: [current],
        });
      }
      const updated = await primary.call<ChannelMessage>(
        'POST',
        `channel-messages/${messageId}/reactions`,
        payload
      );
      primary.putChannelMessage(updated);
      const others = onlineChatClients.filter((c) => c !== primary);
      for (const client of others) {
        void client
          .call('POST', `channels/${channel.id}/sync`, { messages: [updated] })
          .catch(() => {});
      }
    },
    [onlineChatClients, messages, channel.id]
  );

  return {
    supported: onlineChatClients.length > 0,
    loaded,
    messages,
    clients: onlineChatClients,
    postMessage,
    toggleReaction,
  };
}

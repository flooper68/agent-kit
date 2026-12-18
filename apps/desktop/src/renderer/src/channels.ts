import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  mergeReactions,
  type Channel,
  type ChannelMessage,
  type Member,
  type PostChannelMessage,
  type Project,
  type ReactionOp,
  type ToggleReaction,
} from '@agent-kit/protocol';
export { mergeReactions };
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
  const threadRef = existing.threadRef ?? incoming.threadRef;
  const latestReactionAt = reactions.reduce((m, r) => Math.max(m, r.at), 0);
  const updatedAt = Math.max(
    existing.updatedAt,
    incoming.updatedAt,
    latestReactionAt
  );
  return {
    ...existing,
    updatedAt,
    ...(threadRef ? { threadRef } : {}),
    ...(reactions.length ? { reactions } : {}),
  };
}

const SYNC_CHUNK = 500;

async function syncInChunks(
  client: Client,
  channelId: string,
  messages: ChannelMessage[]
) {
  for (let i = 0; i < messages.length; i += SYNC_CHUNK) {
    await client.call('POST', `channels/${channelId}/sync`, {
      messages: messages.slice(i, i + SYNC_CHUNK),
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
    a.threadRef !== b.threadRef
  )
    return false;
  const ar = mergeReactions(a.reactions);
  const br = mergeReactions(b.reactions);
  if (ar.length !== br.length) return false;
  return ar.every(
    (x, i) =>
      x.emoji === br[i]!.emoji &&
      x.by === br[i]!.by &&
      x.on === br[i]!.on &&
      x.at === br[i]!.at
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
      const digest = diff.map((m) => `${m.id}:${m.updatedAt}`).join('|');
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
      opts?: { replyTo?: string; targets?: Member[] }
    ): Promise<ChannelMessage> => {
      if (!onlineChatClients.length) {
        throw new Error('No online machine supports channel chat yet.');
      }
      const id = randomMessageId();
      const createdAt = Date.now();
      const targets = opts?.targets ?? [];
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
      const primary = [...targetsByClient.keys()][0] ?? onlineChatClients[0]!;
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
        targets: primaryTargets,
        wake: primaryTargets.length > 0,
      });
      primary.putChannelMessage(message);

      // Replicate to every other online machine (and wake any targeted agents hosted there).
      const others = onlineChatClients.filter((c) => c !== primary);
      await Promise.all(
        others.map(async (client) => {
          const remoteTargets = targetsByClient.get(client) ?? [];
          try {
            const res = await client.call<{ message: ChannelMessage }>(
              'POST',
              `channels/${channel.id}/messages`,
              {
                ...basePayload,
                targets: remoteTargets,
                wake: remoteTargets.length > 0,
              }
            );
            client.putChannelMessage(res.message);
          } catch {
            /* catch-up sync handles transient failures */
          }
        })
      );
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
    postMessage,
    toggleReaction,
  };
}

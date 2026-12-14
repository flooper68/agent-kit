import { useSyncExternalStore } from 'react';
import type { Attachment } from '@agent-kit/protocol';
import { readStored } from './hooks.ts';
import type { Mention } from './mentions.tsx';

// What a person has written and not sent. It outlives the composer and the app.

interface Written {
  text: string;
  attachments: Attachment[];
  mentions?: Mention[];
  /** The machine that has the files: the id of its connection. */
  from?: string;
}
export interface Draft extends Written {
  /** On its way. What is written meanwhile is the next message. */
  sending?: Written;
}

const EMPTY: Written = { text: '', attachments: [] };
const nameOf = (key: string) => `draft:${key}`;

const drafts = new Map<string, Draft>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

const put = (key: string, draft: Draft) => {
  drafts.set(key, draft);
  if (draft.text || draft.attachments.length || draft.sending)
    localStorage.setItem(nameOf(key), JSON.stringify(draft));
  else localStorage.removeItem(nameOf(key));
  for (const listener of [...listeners]) listener();
};

/** What was not sent comes before what was written after it. */
export const putBack = ({ sending, ...now }: Draft): Draft =>
  !sending
    ? now
    : {
        text: [sending.text, now.text].filter(Boolean).join('\n'),
        attachments: [...sending.attachments, ...now.attachments],
        mentions: [
          ...(sending.mentions ?? []),
          ...(now.mentions ?? []).map((m) => ({
            ...m,
            at: m.at + (sending.text ? sending.text.length + 1 : 0),
          })),
        ],
        from: now.from ?? sending.from,
      };

export const draftOf = (key: string): Draft => {
  let draft = drafts.get(key);
  if (!draft) {
    // The app was closed before the message had an answer.
    const stored = putBack(readStored<Draft>(nameOf(key), EMPTY));
    // An older app did not keep their places.
    const mentions = stored.mentions
      ?.map((m) => ({ ...m, at: m.at ?? stored.text.indexOf(`@${m.title}`) }))
      .filter((m) => m.at >= 0);
    draft = { ...stored, mentions };
    drafts.set(key, draft);
  }
  return draft;
};
export const changeDraft = (key: string, part: Partial<Written>) =>
  put(key, { ...draftOf(key), ...part });

/** Empties the draft, and fills it again when the message could not be sent. */
export async function sendDraft(
  key: string,
  send: (written: Written) => Promise<void>
) {
  const { sending: _, ...written } = draftOf(key);
  put(key, { ...EMPTY, sending: written });
  try {
    await send(written);
    put(key, { ...draftOf(key), sending: undefined });
  } catch (error) {
    put(key, putBack(draftOf(key)));
    throw error;
  }
}

export const useDraft = (key: string) =>
  useSyncExternalStore(subscribe, () => draftOf(key));

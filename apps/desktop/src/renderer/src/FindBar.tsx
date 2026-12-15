import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { FindResult, FoundIn } from '@agent-kit/protocol';
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import { keysOf } from '../../commands.ts';
import type { Client } from './client.ts';
import { messageField } from './composing.ts';
import { IconButton } from './ui.tsx';

// ⌘F: the places in this thread where words stand, one after the other.

/** What the menu asks of the bar. */
export const FIND = 'agent-kit:find';
export type FindAsk = 'open' | 'next' | 'previous';

/** The place the chat shows, and the words to mark there. */
export interface FindPlace {
  item: string;
  in: FoundIn;
  words: string;
}

const WAIT_MS = 300;
/** Earlier in the thread, and later. */
const EARLIER = -1;
const LATER = 1;

type Found = FindResult & { for: string };

export function FindBar({
  client,
  threadId,
  onOpen,
  onPlace,
}: {
  client: Client;
  threadId: string;
  onOpen: () => void;
  /** The place to show; null while there is none, false when closed. */
  onPlace: (place: FindPlace | null | false) => void;
}) {
  const [open, setOpen] = useState(false);
  const [words, setWords] = useState('');
  const [result, setResult] = useState<Found>();
  const [at, setAt] = useState(0);
  const field = useRef<HTMLInputElement>(null);

  const find = async (text: string): Promise<Found> => ({
    ...(await client.find(threadId, text)),
    for: text,
  });
  const show = (now: Found, index: number) => {
    setResult(now);
    setAt(index);
    const found = now.found[index];
    onPlace(found ? { ...found, words: now.for } : null);
  };

  // Typing searches a moment after the last key.
  useEffect(() => {
    if (!open) return;
    const text = words.trim();
    if (text.length < 2) {
      setResult(undefined);
      onPlace(null);
      return;
    }
    let current = true;
    const timer = setTimeout(() => {
      void find(text).then((now) => {
        // The newest is most often wanted.
        if (current) show(now, now.found.length - 1);
      });
    }, WAIT_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- again for new words
  }, [words, open]);

  /** To a place earlier or later; around at the ends. */
  const move = async (by: number) => {
    const text = words.trim();
    if (!result || text.length < 2) return;
    // What came since is counted too.
    const now = await find(text);
    const count = now.found.length;
    if (!count) return show(now, 0);
    const was = result.found[at]?.item;
    const from = now.found.findIndex((f) => f.item === was);
    show(now, ((from < 0 ? count : from) + by + count) % count);
  };

  const close = () => {
    setOpen(false);
    onPlace(false);
    messageField()?.focus();
  };

  useEffect(() => {
    const onAsk = (e: Event) => {
      const ask = (e as CustomEvent<FindAsk>).detail;
      if (ask === 'open' || !open) {
        if (!open) {
          setOpen(true);
          onOpen();
          onPlace(null);
        }
        setTimeout(() => field.current?.select());
      } else void move(ask === 'next' ? EARLIER : LATER);
    };
    window.addEventListener(FIND, onAsk);
    return () => window.removeEventListener(FIND, onAsk);
  });

  // Another thread closes it.
  useEffect(
    () => () => {
      setOpen(false);
      setWords('');
      setResult(undefined);
      onPlace(false);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only for another thread
    [threadId]
  );

  if (!open) return null;
  const onKeyDown = (e: KeyboardEvent) => {
    const by =
      e.key === 'Enter'
        ? e.shiftKey
          ? LATER
          : EARLIER
        : e.key === 'ArrowUp'
          ? EARLIER
          : e.key === 'ArrowDown'
            ? LATER
            : 0;
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (by) {
      e.preventDefault();
      void move(by);
    }
  };
  const count = result?.found.length ?? 0;
  const notes = [
    result?.helpers &&
      `Also in ${result.helpers} ${result.helpers === 1 ? 'helper' : 'helpers'}`,
    result?.cut && 'Long results are not searched',
  ].filter(Boolean);
  return (
    <div role="search" aria-label="Find in this thread" className="find-bar">
      <div className="flex h-[38px] items-center gap-1">
        <Search size={14} strokeWidth={1.75} className="mx-1 shrink-0" />
        <input
          ref={field}
          aria-label="Find in this thread"
          placeholder="Find in this thread"
          value={words}
          onChange={(e) => setWords(e.target.value)}
          onKeyDown={onKeyDown}
          className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
        />
        <span
          className="shrink-0 px-1 text-xs tabular-nums text-muted-foreground"
          aria-live="polite"
        >
          {/* Counted from the newest, where it begins. */}
          {result && (count ? `${count - at} of ${count}` : 'No results')}
        </span>
        <IconButton
          icon={ChevronUp}
          label="Earlier"
          keys={keysOf('find-next')}
          size={14}
          disabled={!count}
          onClick={() => void move(EARLIER)}
        />
        <IconButton
          icon={ChevronDown}
          label="Later"
          keys={keysOf('find-previous')}
          size={14}
          disabled={!count}
          onClick={() => void move(LATER)}
        />
        <IconButton
          icon={X}
          label="Close"
          keys="Esc"
          size={14}
          onClick={close}
        />
      </div>
      {notes.length > 0 && (
        <p className="-mt-1.5 pb-2 pl-[30px] text-xs text-muted-foreground">
          {notes.join(' · ')}
        </p>
      )}
    </div>
  );
}
